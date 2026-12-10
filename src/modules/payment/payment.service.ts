import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';
import {
  Payment,
  PaymentDocument,
  PaymentStatus,
} from './schemas/payment.schema';
import { InvoiceService } from 'src/modules/invoice/invoice.service';
import {
  InvoiceDocument,
  InvoiceStatus,
  PAYABLE_STATUSES,
} from 'src/modules/invoice/schemas/invoice.schema';
import { ProjectAccessActor } from 'src/common/utils/project-access.util';
import { Role } from 'src/common/enum/user.role.enum';
import { OrgRole } from 'src/common/enum/org-role.enum';
import { AuditLogService } from 'src/modules/audit-log/audit-log.service';
import { DashboardNotifierService } from 'src/modules/mail/dashboard-notifier.service';
import { InvoiceCheckoutService } from '../invoice/invoice-checkout.service';
import {
  hasCurrencyPrecision,
  stripeMinorAmount,
  stripeScale,
} from '../invoice/invoice-money';

/** Webhook events that mean "this session's money has actually arrived". */
const PAID_EVENTS = new Set([
  'checkout.session.completed',
  // Delayed methods (ACH, SEPA, …) complete the session with
  // payment_status 'unpaid' first and only confirm funds later, here.
  'checkout.session.async_payment_succeeded',
]);

/** Webhook events that mean a pending checkout will never pay. */
const DEAD_SESSION_EVENTS = new Set([
  'checkout.session.expired',
  'checkout.session.async_payment_failed',
]);

/**
 * Stripe wiring is entirely optional. Every environment — including a bare
 * `pnpm seed:portal-demo` checkout with no .env changes — can exercise
 * contracts, change requests, approvals, and invoices end to end with no
 * Stripe account at all. Only the "Pay now" button needs real keys, and it
 * fails with a clear, actionable message instead of a 500 until they're set.
 * Mirrors the planned TrustpilotService no-op pattern.
 */
@Injectable()
export class PaymentService {
  private readonly logger = new Logger(PaymentService.name);
  private readonly stripe: Stripe | null;
  private readonly webhookSecret?: string;

  constructor(
    @InjectModel(Payment.name) private readonly model: Model<PaymentDocument>,
    private readonly invoices: InvoiceService,
    private readonly config: ConfigService,
    private readonly auditLog: AuditLogService,
    private readonly dashboardNotifier: DashboardNotifierService,
    private readonly checkout: InvoiceCheckoutService,
  ) {
    const secretKey = this.config.get<string>('stripe.secretKey');
    this.webhookSecret = this.config.get<string>('stripe.webhookSecret');

    this.stripe = secretKey ? new Stripe(secretKey) : null;
    if (!this.stripe) {
      this.logger.warn(
        'STRIPE_SECRET_KEY is not set — online payments are disabled. Invoices, contracts, and approvals all still work; only the "Pay now" button is affected.',
      );
    }
  }

  isConfigured(): boolean {
    return !!this.stripe && !!this.webhookSecret;
  }

  async createCheckoutSession(
    invoiceId: string,
    actor: ProjectAccessActor,
  ): Promise<{ url: string }> {
    if (
      actor.role !== Role.ADMIN &&
      !(actor.role === Role.USER && actor.orgRole === OrgRole.CLIENT_ADMIN)
    ) {
      throw new ForbiddenException('Only a client admin can pay an invoice');
    }

    return this.openCheckout(invoiceId, () =>
      this.invoices.findPayableRaw(invoiceId, actor),
    );
  }

  /** What the public payment page may say about an invoice: enough to recognise and pay it, nothing more. */
  async findPublicInvoice(id: string, token: string) {
    const invoice = await this.invoices.findByPayToken(id, token);
    const amountDue = PAYABLE_STATUSES.includes(invoice.status)
      ? await this.invoices.getBalanceDue(id)
      : 0;
    const options = await this.invoices.getPaymentOptions(
      invoice,
      amountDue,
      'checkout',
    );
    const cardAvailable = options.links.some((link) => link.method === 'card');
    const checkout =
      amountDue > 0 && this.isConfigured()
        ? await this.checkout.status(id)
        : undefined;
    return {
      number: invoice.number,
      currency: invoice.currency,
      amountDue,
      cardAvailable,
      checkout,
      links:
        checkout === 'pending' || checkout === 'review'
          ? []
          : options.links.filter((link) => link.method !== 'card'),
      state:
        invoice.status === InvoiceStatus.PAID ||
        (PAYABLE_STATUSES.includes(invoice.status) && amountDue <= 0)
          ? ('paid' as const)
          : options.links.length > 0
            ? ('open' as const)
            : ('closed' as const),
    };
  }

  /** The same checkout, for whoever holds the link on the PDF — see PublicPaymentController. */
  async createPublicCheckoutSession(
    id: string,
    token: string,
  ): Promise<{ url: string }> {
    return this.openCheckout(id, () => this.invoices.findByPayToken(id, token));
  }

  /** Every checkout goes through here, so both ways in charge the same amount under the same rules. */
  private async openCheckout(
    invoiceId: string,
    authorize: () => Promise<InvoiceDocument>,
  ): Promise<{ url: string }> {
    if (!this.isConfigured()) {
      throw new BadRequestException(
        'Online payments are not configured yet — contact WebLaud to arrange payment directly.',
      );
    }
    await authorize();
    return this.checkout.withLock(invoiceId, async (locked) => {
      const invoice = await authorize();
      if (!PAYABLE_STATUSES.includes(invoice.status)) {
        throw new BadRequestException(
          'Only a sent, overdue, or partially paid invoice can be paid',
        );
      }
      const balance = await this.invoices.getBalanceDue(invoiceId);
      const amount = stripeMinorAmount(balance, invoice.currency);
      if (
        !amount ||
        !hasCurrencyPrecision(invoice.total, invoice.currency) ||
        !(await this.invoices.acceptsCard(invoice))
      ) {
        throw new BadRequestException(
          'Card payment is unavailable for this balance. Check the invoice for other ways to pay.',
        );
      }
      const returnUrl = await this.invoices.paymentPageUrl(invoiceId);
      if (!returnUrl)
        throw new BadRequestException('The payment return URL is unavailable');
      return this.checkout.open(locked, {
        amount,
        currency: invoice.currency.toUpperCase(),
        returnUrl,
        description: `Invoice ${invoice.number}${balance < invoice.total ? ' — remaining balance' : ''}`,
      });
    });
  }

  /**
   * `rawBody` must be the exact, unparsed request bytes — see main.ts's
   * `rawBody: true` option. A re-serialized JSON body will not byte-match
   * what Stripe signed and constructEvent() will reject every event.
   */
  verifyAndParseEvent(rawBody: Buffer, signature: string): Stripe.Event {
    if (!this.stripe || !this.webhookSecret) {
      throw new BadRequestException('Stripe webhooks are not configured');
    }
    return this.stripe.webhooks.constructEvent(
      rawBody,
      signature,
      this.webhookSecret,
    );
  }

  async handleEvent(event: Stripe.Event): Promise<void> {
    if (DEAD_SESSION_EVENTS.has(event.type)) {
      const session = event.data.object as Stripe.Checkout.Session;
      await this.model.updateOne(
        { providerRef: session.id, status: PaymentStatus.PENDING },
        { status: PaymentStatus.FAILED },
      );
      return;
    }

    if (!PAID_EVENTS.has(event.type)) {
      return; // Not an event we act on — 200 with no side effect, standard webhook practice.
    }

    const session = event.data.object as Stripe.Checkout.Session;
    // A delayed payment method completes the session before the money
    // arrives; that 'unpaid' completion must not mark the invoice paid.
    // The later async_payment_succeeded event carries payment_status 'paid'.
    if (session.payment_status !== 'paid') {
      return;
    }

    const invoiceId = session.metadata?.invoiceId;
    if (!invoiceId) {
      this.logger.error(
        `${event.type} for session ${session.id} carried no invoiceId metadata`,
      );
      return;
    }

    if (!session.currency || session.amount_total == null) {
      this.logger.error(
        `Paid checkout ${session.id} is missing currency or amount`,
      );
      return;
    }
    const currency = session.currency.toUpperCase();
    const amount = session.amount_total / stripeScale(currency);
    const result = await this.invoices.settleStripePayment(
      invoiceId,
      session.id,
      amount,
      currency,
    );
    if (result?.reason)
      await this.flagForRefund(
        result.payment,
        invoiceId,
        result.reason,
        session,
      );
  }

  /**
   * Money arrived for an invoice that was already paid or has been voided.
   * Deliberately not auto-refunded — moving money back is a human decision —
   * but it must never be silent: the payment is flagged, audited, and the
   * admin inbox is told exactly what to refund.
   */
  private async flagForRefund(
    payment: PaymentDocument,
    invoiceId: string,
    reason: 'duplicate' | 'void' | 'amount_mismatch',
    session: Stripe.Checkout.Session,
  ): Promise<void> {
    const invoice = await this.invoices.findOne(invoiceId);
    const why =
      reason === 'void'
        ? 'the invoice had been voided'
        : reason === 'duplicate'
          ? 'the invoice was already paid or closed'
          : 'the payment amount or currency did not match the invoice';

    this.logger.error(
      `Stripe payment ${session.id} (${payment.amount} ${payment.currency}) on invoice ${invoice.number} needs a refund: ${why}`,
    );

    await this.auditLog.record({
      actor: invoice.createdBy.toString(),
      action: 'payment.needs_refund',
      entityType: 'Invoice',
      entityId: invoiceId,
      meta: {
        reason,
        sessionId: session.id,
        paymentIntent:
          typeof session.payment_intent === 'string'
            ? session.payment_intent
            : session.payment_intent?.id,
        amount: payment.amount,
        currency: payment.currency,
      },
    });

    await this.dashboardNotifier.notifyNew({
      kind: 'payment that needs a refund',
      heading: `Refund needed — invoice ${invoice.number}`,
      intro: `A Stripe payment needs a refund because ${why}. Refund it from the Stripe dashboard.`,
      rows: [
        { label: 'Invoice', value: invoice.number },
        {
          label: 'Amount',
          value: `${payment.amount.toFixed(2)} ${payment.currency}`,
        },
        { label: 'Checkout session', value: session.id },
        {
          label: 'Payment intent',
          value:
            typeof session.payment_intent === 'string'
              ? session.payment_intent
              : session.payment_intent?.id,
        },
      ],
      dashboardPath: `/invoices/${invoiceId}`,
      recordId: payment.id as string,
    });
  }
}
