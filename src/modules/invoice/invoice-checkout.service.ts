import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { randomUUID } from 'node:crypto';
import { Model } from 'mongoose';
import Stripe from 'stripe';
import {
  Payment,
  PaymentDocument,
  PaymentProvider,
  PaymentStatus,
} from '../payment/schemas/payment.schema';
import {
  Invoice,
  InvoiceCheckoutAttempt,
  InvoiceDocument,
} from './schemas/invoice.schema';
import { stripeScale } from './invoice-money';

@Injectable()
export class InvoiceCheckoutService {
  private readonly stripe?: Stripe;

  constructor(
    @InjectModel(Invoice.name)
    private readonly invoices: Model<InvoiceDocument>,
    @InjectModel(Payment.name)
    private readonly payments: Model<PaymentDocument>,
    config: ConfigService,
  ) {
    const key = config.get<string>('stripe.secretKey');
    if (key)
      this.stripe = new Stripe(key, { timeout: 12_000, maxNetworkRetries: 0 });
  }

  async withLock<T>(
    invoiceId: string,
    operation: (invoice: InvoiceDocument) => Promise<T>,
  ): Promise<T> {
    const id = randomUUID();
    const now = new Date();
    const invoice = await this.invoices
      .findOneAndUpdate(
        {
          _id: invoiceId,
          $or: [
            { billingLock: { $exists: false } },
            { 'billingLock.expiresAt': { $lte: now } },
          ],
        },
        { $set: { billingLock: { id, expiresAt: new Date(+now + 120_000) } } },
        { new: true, timestamps: false },
      )
      .select('+billingLock +checkoutAttempt');
    if (!invoice)
      throw new ConflictException(
        'This invoice is being updated. Please try again.',
      );
    try {
      return await operation(invoice);
    } finally {
      await this.invoices.updateOne(
        { _id: invoiceId, 'billingLock.id': id },
        { $unset: { billingLock: 1 } },
        { timestamps: false },
      );
    }
  }

  private async saveAttempt(
    invoice: InvoiceDocument,
    attempt?: InvoiceCheckoutAttempt,
  ) {
    const update = attempt
      ? { $set: { checkoutAttempt: attempt } }
      : { $unset: { checkoutAttempt: 1 } };
    const result = await this.invoices.updateOne(
      { _id: invoice._id, 'billingLock.id': invoice.billingLock?.id },
      update,
      { timestamps: false },
    );
    if (!result.matchedCount)
      throw new ConflictException('This checkout changed. Please try again.');
    invoice.checkoutAttempt = attempt;
  }

  private async resolve(
    invoice: InvoiceDocument,
    attempt: InvoiceCheckoutAttempt,
  ) {
    const stripe = this.requireStripe();
    if (attempt.providerRef)
      return stripe.checkout.sessions.retrieve(attempt.providerRef);
    // Stripe can prune the key after 24 hours. An unresolved reservation
    // outside that window needs reconciliation before another charge starts.
    if (Date.now() - +attempt.createdAt > 23 * 60 * 60 * 1000) {
      throw new ConflictException(
        'A previous checkout needs review. Contact Weblaud for help.',
      );
    }
    const params: Stripe.Checkout.SessionCreateParams = {
      mode: 'payment',
      line_items: [
        {
          price_data: {
            currency: attempt.currency.toLowerCase(),
            product_data: { name: attempt.description },
            unit_amount: attempt.amount,
          },
          quantity: 1,
        },
      ],
      metadata: { invoiceId: String(invoice._id) },
      success_url: attempt.returnUrl,
      cancel_url: attempt.returnUrl,
    };
    let session: Stripe.Checkout.Session;
    try {
      session = await stripe.checkout.sessions.create(params, {
        idempotencyKey: attempt.id,
      });
    } catch (error) {
      if (
        error instanceof Stripe.errors.StripeInvalidRequestError &&
        error.statusCode === 400
      ) {
        await this.saveAttempt(invoice);
        throw new BadRequestException(
          'Stripe cannot accept this amount or currency. Use another payment method.',
        );
      }
      throw error;
    }
    await this.payments.updateOne(
      { providerRef: session.id },
      {
        $setOnInsert: {
          invoice: invoice._id,
          amount: attempt.amount / stripeScale(attempt.currency),
          currency: attempt.currency,
          provider: PaymentProvider.STRIPE,
          status: PaymentStatus.PENDING,
        },
      },
      { upsert: true },
    );
    await this.saveAttempt(invoice, { ...attempt, providerRef: session.id });
    return session;
  }

  private requireStripe() {
    if (!this.stripe)
      throw new BadRequestException(
        'Online payments are unavailable. Contact Weblaud to arrange payment.',
      );
    return this.stripe;
  }

  private processing() {
    return new ConflictException(
      'A payment is being confirmed. Refresh the invoice to check its status.',
    );
  }

  private async closeSession(session: Stripe.Checkout.Session) {
    if (session.status === 'complete') throw this.processing();
    if (session.status === 'open')
      await this.requireStripe().checkout.sessions.expire(session.id);
    await this.payments.updateOne(
      { providerRef: session.id, status: PaymentStatus.PENDING },
      { $set: { status: PaymentStatus.FAILED } },
    );
  }

  async close(invoice: InvoiceDocument) {
    const attempt = invoice.checkoutAttempt;
    if (attempt && !attempt.providerRef) {
      await this.closeSession(await this.resolve(invoice, attempt));
    }
    // Include pending sessions opened by deployments before reservations existed.
    const pending = await this.payments.find({
      invoice: invoice._id,
      provider: PaymentProvider.STRIPE,
      status: PaymentStatus.PENDING,
    });
    for (const { providerRef } of pending) {
      if (providerRef)
        await this.closeSession(
          await this.requireStripe().checkout.sessions.retrieve(providerRef),
        );
    }
    if (invoice.checkoutAttempt) await this.saveAttempt(invoice);
  }

  async open(
    invoice: InvoiceDocument,
    charge: Omit<InvoiceCheckoutAttempt, 'id' | 'createdAt' | 'providerRef'>,
  ) {
    const attempt = invoice.checkoutAttempt;
    if (attempt) {
      const session = await this.resolve(invoice, attempt);
      const payment = await this.payments.findOne({ providerRef: session.id });
      if (payment?.needsRefund) {
        throw new ConflictException(
          'A previous payment needs review. Contact Weblaud before paying again.',
        );
      }
      if (
        session.status === 'open' &&
        attempt.amount === charge.amount &&
        attempt.currency === charge.currency &&
        session.url
      ) {
        return { url: session.url };
      }
      if (
        session.status === 'complete' &&
        payment?.status !== PaymentStatus.FAILED &&
        !payment?.settledAt
      )
        throw this.processing();
    }
    await this.close(invoice);
    const next = { ...charge, id: randomUUID(), createdAt: new Date() };
    await this.saveAttempt(invoice, next);
    const session = await this.resolve(invoice, next);
    if (!session.url || session.status !== 'open') throw this.processing();
    return { url: session.url };
  }

  async status(
    invoiceId: string,
  ): Promise<'active' | 'pending' | 'failed' | 'review' | undefined> {
    const invoice = await this.invoices
      .findById(invoiceId)
      .select('+checkoutAttempt');
    const attempt = invoice?.checkoutAttempt;
    if (attempt && !attempt.providerRef) return 'active';
    const payment = await this.payments.findOne(
      attempt?.providerRef
        ? { providerRef: attempt.providerRef }
        : {
            invoice: invoiceId,
            provider: PaymentProvider.STRIPE,
            status: PaymentStatus.PENDING,
          },
    );
    if (payment?.needsRefund) return 'review';
    if (payment?.status === PaymentStatus.FAILED) return 'failed';
    if (payment?.providerRef && payment.status === PaymentStatus.PENDING) {
      const session = await this.requireStripe().checkout.sessions.retrieve(
        payment.providerRef,
      );
      if (session.status === 'complete') return 'pending';
      if (session.status === 'expired') return 'failed';
      if (session.status === 'open') return 'active';
    }
    return undefined;
  }
}
