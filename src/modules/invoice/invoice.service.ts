import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomBytes, timingSafeEqual } from 'crypto';
import { ClientSession, isValidObjectId, Model, Types } from 'mongoose';
import {
  ADMIN_LIST_BATCH_SIZE,
  listReference,
} from 'src/common/utils/admin-list.util';
import {
  Invoice,
  InvoiceDocument,
  InvoiceStatus,
  InvoiceType,
  InvoiceUnit,
  PAYABLE_STATUSES,
} from './schemas/invoice.schema';
import { CreateInvoiceDto } from './dto/create-invoice.dto';
import { UpdateInvoiceDto } from './dto/update-invoice.dto';
import { LineItemDto } from './dto/line-item.dto';
import { RecordPaymentDto } from './dto/record-payment.dto';
import {
  Payment,
  PaymentDocument,
  PaymentProvider,
  PaymentStatus,
} from 'src/modules/payment/schemas/payment.schema';
import {
  TimeEntry,
  TimeEntryDocument,
} from 'src/modules/time-entry/schemas/time-entry.schema';
import { ClientProjectService } from 'src/modules/client-project/client-project.service';
import { UsersService } from 'src/modules/users/users.service';
import { NotificationService } from 'src/modules/notification/notification.service';
import { AuditLogService } from 'src/modules/audit-log/audit-log.service';
import { CounterService } from 'src/modules/counter/counter.service';
import { OrganizationService } from 'src/modules/organization/organization.service';
import { InvoiceSettingsService } from 'src/modules/invoice-settings/invoice-settings.service';
import {
  PayLink,
  PaymentMethod,
  paymentOptions,
  tickedMethods,
} from 'src/modules/invoice-settings/payment-methods';
import { buildInvoicePdfModel } from './pdf/invoice-pdf.model';
import { renderInvoicePdf } from './pdf/invoice-pdf.renderer';
import {
  assertProjectAccess,
  idsMatch,
  PortalListOptions,
  ProjectAccessActor,
} from 'src/common/utils/project-access.util';
import { Role } from 'src/common/enum/user.role.enum';
import { OrgRole } from 'src/common/enum/org-role.enum';
import {
  balanceOf,
  hasCurrencyPrecision,
  isInvoiceCurrency,
  moneyScale,
  toMinor,
} from './invoice-money';
import { InvoiceCheckoutService } from './invoice-checkout.service';

/** Reads after the word "due" in emails and notifications. */
const dueLabel = (invoice: Pick<Invoice, 'dueDate' | 'dueOnReceipt'>) =>
  invoice.dueOnReceipt ? 'upon receipt' : invoice.dueDate.toDateString();

/** A recurring invoice only acts as a retainer template once it has been sent to the client. */
const RETAINER_TEMPLATE_STATUSES = [
  InvoiceStatus.SENT,
  InvoiceStatus.OVERDUE,
  InvoiceStatus.PARTIALLY_PAID,
  InvoiceStatus.PAID,
];

@Injectable()
export class InvoiceService {
  private readonly logger = new Logger(InvoiceService.name);

  constructor(
    @InjectModel(Invoice.name) private readonly model: Model<InvoiceDocument>,
    // Registered via InvoiceModule (schema only, not PaymentModule — importing
    // PaymentModule here would be circular, since PaymentService already
    // depends on InvoiceService). Used to write the ledger row for a manual
    // "mark paid"/"record payment" and to read it back for the Σ-payments
    // status derivation in settleFromLedger.
    @InjectModel(Payment.name)
    private readonly paymentModel: Model<PaymentDocument>,
    // Registered via InvoiceModule (schema only, not TimeEntryModule — see
    // that module's comment for the circularity this avoids). Used solely
    // to unlock any time entries billed to an invoice that's voided or
    // deleted — see void()/delete() below.
    @InjectModel(TimeEntry.name)
    private readonly timeEntryModel: Model<TimeEntryDocument>,
    private readonly projects: ClientProjectService,
    private readonly users: UsersService,
    private readonly notifications: NotificationService,
    private readonly auditLog: AuditLogService,
    private readonly counters: CounterService,
    private readonly organizations: OrganizationService,
    private readonly settings: InvoiceSettingsService,
    private readonly checkout: InvoiceCheckoutService,
  ) {}

  private computeTotals(
    lineItems: LineItemDto[],
    { tax = 0, discountPercent = 0, currency = 'USD' } = {},
  ) {
    currency = currency.trim().toUpperCase();
    if (!isInvoiceCurrency(currency))
      throw new BadRequestException('Choose a valid invoice currency');
    const scale = moneyScale(currency);
    const lines = lineItems.map(({ description, detail, qty, unitPrice }) => {
      const rate = toMinor(unitPrice, currency) / scale;
      return {
        description,
        detail,
        qty,
        unitPrice: rate,
        amount: toMinor(qty * rate, currency) / scale,
      };
    });
    const subtotal = lines.reduce(
      (sum, line) => sum + toMinor(line.amount, currency),
      0,
    );
    const discount = toMinor(
      ((subtotal / scale) * discountPercent) / 100,
      currency,
    );
    const taxMinor = toMinor(tax, currency);
    if (!Number.isSafeInteger(subtotal + taxMinor)) {
      throw new BadRequestException('Invoice amount is too large');
    }
    return {
      currency,
      lineItems: lines,
      subtotal: subtotal / scale,
      discountPercent,
      discount: discount / scale,
      tax: taxMinor / scale,
      total: (subtotal - discount + taxMinor) / scale,
    };
  }

  private async assertOrganization(projectId: string, organizationId: string) {
    const project = await this.projects.findAccessSubject(projectId);
    if (!idsMatch(project.organization, organizationId)) {
      throw new BadRequestException(
        'Choose a project that belongs to the invoice organization',
      );
    }
  }

  private async createNumberedInvoice(data: Record<string, unknown>) {
    try {
      return await this.model.create(data);
    } catch (error) {
      if (
        (error as { code?: number; keyPattern?: { number?: number } }).code ===
          11000 &&
        (error as { keyPattern?: { number?: number } }).keyPattern?.number
      ) {
        throw new ConflictException('This invoice number is already in use');
      }
      throw error;
    }
  }

  private static counterKey(code: string) {
    return `invoice-WL-${code}`;
  }

  /**
   * WL-SN-001, WL-SN-002, … — one sequence per client, where SN is the
   * organization's invoiceCode. Atomic via CounterService — see its doc
   * comment for why `Model.countDocuments() + 1` (the original scheme)
   * collided after a draft delete and raced under concurrent creates. The
   * loop steps over a number someone already entered by hand.
   *
   * Invoices made before this scheme keep their INV-2026-00001 numbers.
   */
  private async nextNumber(organizationId: string): Promise<string> {
    const code = await this.organizations.ensureInvoiceCode(organizationId);
    let number: string;
    do {
      const seq = await this.counters.next(InvoiceService.counterKey(code));
      number = `WL-${code}-${String(seq).padStart(3, '0')}`;
    } while (await this.model.exists({ number }));
    return number;
  }

  /**
   * Takes a number typed by an admin. One in the WL-SN-003 form also moves
   * that sequence along, so the next automatic number is WL-SN-004 — which is
   * how a client invoiced outside the system before is picked up here.
   */
  private async claimNumber(
    requested: string,
    organizationId: string,
  ): Promise<string> {
    const number = requested.trim().toUpperCase();
    if (await this.model.exists({ number })) {
      throw new BadRequestException(
        `Invoice number ${number} is already in use`,
      );
    }
    const match = /^WL-([A-Z0-9]{1,6})-(\d{1,6})$/.exec(number);
    if (match) {
      const [, code, seq] = match;
      const assigned = await this.organizations.ensureInvoiceCode(
        organizationId,
        code,
      );
      if (assigned !== code)
        throw new BadRequestException(
          `Use invoice code ${assigned} for this organization`,
        );
      await this.counters.raiseTo(InvoiceService.counterKey(code), Number(seq));
    }
    return number;
  }

  // ================================
  //     AGENCY SIDE (admin CRUD)
  // ================================

  async create(dto: CreateInvoiceDto, userId: string) {
    await this.assertOrganization(dto.project, dto.organization);
    const totals = this.computeTotals(dto.lineItems, dto);
    const number = dto.number
      ? await this.claimNumber(dto.number, dto.organization)
      : await this.nextNumber(dto.organization);

    const defaults = await this.settings.get();

    return this.createNumberedInvoice({
      ...dto,
      number,
      ...totals,
      terms: dto.terms ?? defaults.defaultTerms,
      paymentMethods: dto.paymentMethods ?? defaults.defaultPaymentMethods,
      createdBy: userId,
    });
  }

  findList() {
    return this.model
      .aggregate([
        { $sort: { createdAt: -1 } },
        {
          $project: {
            number: 1,
            billToName: 1,
            status: 1,
            total: 1,
            currency: 1,
            organization: 1,
            project: 1,
          },
        },
        ...listReference('organization'),
        ...listReference('project'),
      ])
      .option({ batchSize: ADMIN_LIST_BATCH_SIZE })
      .exec();
  }

  async findAll() {
    return this.model
      .find()
      .sort({ createdAt: -1 })
      .populate('organization', 'name')
      .populate('project', 'name')
      .lean();
  }

  /**
   * Called from TimeEntryService.generateInvoice — the "generate invoice
   * from unbilled time" billing bridge (Phase 8). One line item per
   * contributor (see the caller for the hours×rate grouping); unlike
   * createFromChangeRequest this takes an explicit due date rather than a
   * fixed NET term, since billing a block of past work doesn't have the
   * same "just approved, quote a standard term" framing a change request
   * does. Always DRAFT, same reasoning as every other auto-generated invoice
   * here — an admin still reviews and sends it.
   */
  async createFromTimeEntries(params: {
    organizationId: string;
    projectId: string;
    lineItems: { description: string; qty: number; unitPrice: number }[];
    currency: string;
    dueDate: string;
    createdBy: string;
  }): Promise<InvoiceDocument> {
    await this.assertOrganization(params.projectId, params.organizationId);
    const totals = this.computeTotals(params.lineItems, {
      currency: params.currency,
    });
    const number = await this.nextNumber(params.organizationId);
    const { defaultTerms, defaultPaymentMethods } = await this.settings.get();

    return this.model.create({
      organization: params.organizationId,
      project: params.projectId,
      number,
      type: InvoiceType.ONE_OFF,
      unit: InvoiceUnit.HOURS,
      ...totals,
      status: InvoiceStatus.DRAFT,
      issueDate: new Date(),
      dueDate: new Date(params.dueDate),
      notes: 'Auto-generated from logged time.',
      terms: defaultTerms,
      paymentMethods: defaultPaymentMethods,
      createdBy: params.createdBy,
    });
  }

  /**
   * Called from ChangeRequestService.approve() the moment a client approves
   * priced scope — the whole point being that "approved" now means an
   * invoice already exists as a draft in /cpadmin/invoices, not that an
   * admin has to remember to hand-raise one that matches. Always a DRAFT:
   * sending is still a deliberate admin act (see InvoiceService.send), same
   * as every other invoice in the system.
   */
  async createFromChangeRequest(params: {
    organizationId: string;
    projectId: string;
    title: string;
    priceAmount: number;
    currency: string;
    createdBy: string;
  }): Promise<InvoiceDocument> {
    const lineItems = [
      { description: params.title, qty: 1, unitPrice: params.priceAmount },
    ];
    await this.assertOrganization(params.projectId, params.organizationId);
    const totals = this.computeTotals(lineItems, { currency: params.currency });
    const number = await this.nextNumber(params.organizationId);
    const { defaultTerms, defaultPaymentMethods } = await this.settings.get();
    const now = new Date();
    const NET_DAYS = 14;

    return this.model.create({
      organization: params.organizationId,
      project: params.projectId,
      number,
      type: InvoiceType.ONE_OFF,
      ...totals,
      status: InvoiceStatus.DRAFT,
      issueDate: now,
      dueDate: new Date(now.getTime() + NET_DAYS * 24 * 60 * 60 * 1000),
      notes: 'Auto-generated from an approved change request.',
      terms: defaultTerms,
      paymentMethods: defaultPaymentMethods,
      createdBy: params.createdBy,
    });
  }

  async findOne(id: string) {
    const invoice = await this.model
      .findById(id)
      .populate('organization', 'name')
      .populate('project', 'name');
    if (!invoice) throw new NotFoundException('Invoice not found');
    return invoice;
  }

  async update(id: string, dto: UpdateInvoiceDto) {
    const invoice = await this.model.findById(id);
    if (!invoice) throw new NotFoundException('Invoice not found');
    if (invoice.status !== InvoiceStatus.DRAFT) {
      throw new BadRequestException(
        'Only a draft invoice can be edited — void it and raise a new one instead',
      );
    }

    // Recomputed unconditionally, not just when dto.lineItems is present — a
    // PATCH carrying only { tax } used to write the new tax and leave `total`
    // at its old value, so the invoice was then sent/PDF'd/paid at a total
    // that didn't match its own line items + tax. subtotal/total are meant
    // to be server-computed on every create/update (see the schema comment
    // on Invoice.subtotal); this is what actually makes that true.
    await this.assertOrganization(
      dto.project ?? String(invoice.project),
      dto.organization ?? String(invoice.organization),
    );
    const update: Record<string, unknown> = { ...dto };
    Object.assign(
      update,
      this.computeTotals(dto.lineItems ?? invoice.lineItems, {
        tax: dto.tax ?? invoice.tax,
        discountPercent: dto.discountPercent ?? invoice.discountPercent,
        currency: dto.currency ?? invoice.currency,
      }),
    );

    const updated = await this.model.findOneAndUpdate(
      { _id: id, status: InvoiceStatus.DRAFT },
      update,
      { new: true },
    );
    if (!updated)
      throw new ConflictException('This invoice has already been issued');
    return updated;
  }

  /**
   * Which ways to pay the invoice offers. Allowed after sending, when nothing
   * else is: it changes how the same amount can be paid, not what is owed, and
   * the alternative would be voiding an invoice to add a PayPal link.
   */
  async setPaymentMethods(
    id: string,
    paymentMethods: PaymentMethod[],
    actorId: string,
  ) {
    const invoice = await this.checkout.withLock(id, async (locked) => {
      if (
        locked.status !== InvoiceStatus.DRAFT &&
        !PAYABLE_STATUSES.includes(locked.status)
      ) {
        throw new BadRequestException(
          'Payment methods can only be changed while an invoice is unpaid',
        );
      }
      if (!paymentMethods.includes(PaymentMethod.CARD))
        await this.checkout.close(locked);
      return this.model.findOneAndUpdate(
        {
          _id: id,
          status: locked.status,
          'billingLock.id': locked.billingLock?.id,
        },
        { paymentMethods },
        { new: true },
      );
    });
    if (!invoice)
      throw new ConflictException('The invoice changed. Please try again.');

    await this.auditLog.record({
      actor: actorId,
      action: 'invoice.payment_methods',
      entityType: 'Invoice',
      entityId: id,
      meta: { paymentMethods },
    });
    return invoice;
  }

  async send(id: string, actorId: string, paymentArrangedSeparately = false) {
    const invoice = await this.model.findById(id);
    if (!invoice) throw new NotFoundException('Invoice not found');
    if (invoice.status !== InvoiceStatus.DRAFT) {
      throw new BadRequestException('Only a draft invoice can be sent');
    }

    await this.assertOrganization(
      String(invoice.project),
      String(invoice.organization),
    );
    const options = await this.getPaymentOptions(
      invoice,
      invoice.total,
      'checkout',
    );
    if (
      invoice.total > 0 &&
      !options.bank &&
      options.links.length === 0 &&
      !paymentArrangedSeparately
    ) {
      throw new BadRequestException(
        'Set up a payment method or confirm that payment was arranged separately',
      );
    }
    const issued = await this.model.findOneAndUpdate(
      {
        _id: id,
        status: InvoiceStatus.DRAFT,
        updatedAt: invoice.get('updatedAt'),
      },
      { status: InvoiceStatus.SENT, paymentArrangedSeparately },
      { new: true },
    );
    if (!issued)
      throw new ConflictException(
        'The draft has changed. Review it before sending.',
      );

    const clientAdmins = await this.users.findClientAdmins(
      invoice.organization.toString(),
    );
    await this.notifications.notifyMany(
      clientAdmins.map((u) => u._id),
      {
        type: 'invoice_sent',
        title: `New invoice ${invoice.number} — ${invoice.total} ${invoice.currency}`,
        link: `/portal/invoices/${id}`,
        email: {
          category: 'invoices',
          subject: `New invoice ${invoice.number} — ${invoice.total} ${invoice.currency}`,
          template: 'invoice-sent',
          context: {
            invoiceNumber: invoice.number,
            amount: invoice.total,
            currency: invoice.currency,
            dueDate: dueLabel(invoice),
          },
        },
      },
    );

    await this.auditLog.record({
      actor: actorId,
      action: 'invoice.sent',
      entityType: 'Invoice',
      entityId: id,
    });

    return issued;
  }

  /**
   * Records a manual settlement (bank transfer, check, cash) an admin enters
   * by hand, as an amount rather than an all-or-nothing flip — the ledger
   * row this creates is what makes `PaymentStatus.PARTIALLY_PAID` reachable:
   * status is derived from Σ succeeded payments vs `total`, not from a
   * single boolean. Previously `markPaid()` set status=PAID directly with
   * no Payment document at all, so PaymentProvider.MANUAL was defined and
   * never used, and there was no ledger to answer "what has this client
   * actually paid us".
   */
  async recordPayment(
    id: string,
    dto: RecordPaymentDto,
    actorId: string,
  ): Promise<InvoiceDocument> {
    return this.recordManualPayment(id, actorId, dto.amount);
  }

  /** Convenience for the common case — an admin clicking "mark paid" in /cpadmin settles whatever balance remains in one action. */
  async markPaid(id: string, actorId: string): Promise<InvoiceDocument> {
    return this.recordManualPayment(id, actorId);
  }

  private async recordManualPayment(
    id: string,
    actorId: string,
    requestedAmount?: number,
  ) {
    const result = await this.checkout.withLock(id, async (locked) => {
      if (!PAYABLE_STATUSES.includes(locked.status)) {
        throw new BadRequestException(
          'Only a sent, overdue, or partially paid invoice can receive a payment',
        );
      }
      await this.assertOrganization(
        String(locked.project),
        String(locked.organization),
      );
      await this.checkout.close(locked);
      return this.paymentModel.db.transaction(async (session) => {
        const invoice = await this.model
          .findById(id)
          .where({ 'billingLock.id': locked.billingLock?.id })
          .session(session);
        if (!invoice || !PAYABLE_STATUSES.includes(invoice.status)) {
          throw new ConflictException(
            'The invoice balance changed. Refresh before recording a payment.',
          );
        }
        const paid = await this.sumSucceededPayments(id, session);
        const remaining = balanceOf(invoice.total, paid, invoice.currency);
        const amount = requestedAmount ?? remaining;
        const rounded =
          toMinor(amount, invoice.currency) / moneyScale(invoice.currency);
        if (
          amount > remaining ||
          (requestedAmount !== undefined &&
            (!(amount > 0) || Math.abs(rounded - amount) > 1e-8))
        ) {
          throw new BadRequestException(
            'Enter an amount within the outstanding balance and currency precision',
          );
        }
        const [payment] = await this.paymentModel.create(
          [
            {
              invoice: invoice._id,
              amount,
              currency: invoice.currency,
              provider: PaymentProvider.MANUAL,
              status: PaymentStatus.SUCCEEDED,
              settledAt: new Date(),
            },
          ],
          { session },
        );
        const paidToDate = await this.applyPayment(
          invoice,
          paid,
          payment.amount,
          session,
        );
        return { invoice, amount: payment.amount, paidToDate };
      });
    });
    await this.notifySettlement(
      id,
      result.invoice,
      result.amount,
      result.paidToDate,
      actorId,
      'manual',
    );
    return result.invoice;
  }

  async settleStripePayment(
    id: string,
    providerRef: string,
    amount: number,
    currency: string,
  ) {
    const result = await this.paymentModel.db.transaction(async (session) => {
      const existing = await this.paymentModel
        .findOne({ providerRef })
        .session(session);
      if (existing?.settledAt) return;
      if (existing?.status === PaymentStatus.SUCCEEDED) {
        this.logger.warn(
          `Legacy checkout ${providerRef} requires settlement reconciliation`,
        );
        return;
      }
      const invoice = await this.model.findById(id).session(session);
      if (!invoice) throw new NotFoundException('Invoice not found');
      if (
        existing &&
        !idsMatch(existing.invoice, invoice._id as Types.ObjectId)
      ) {
        throw new ConflictException(
          'Stripe session refers to a different invoice',
        );
      }
      const paid = await this.sumSucceededPayments(
        id,
        session,
        existing?._id as Types.ObjectId | undefined,
      );
      const balance = balanceOf(invoice.total, paid, invoice.currency);
      let reason: 'duplicate' | 'void' | 'amount_mismatch' | undefined;
      if (invoice.status === InvoiceStatus.VOID) reason = 'void';
      else if (!PAYABLE_STATUSES.includes(invoice.status)) reason = 'duplicate';
      else if (
        currency !== invoice.currency.toUpperCase() ||
        amount <= 0 ||
        amount > balance ||
        (existing &&
          (existing.currency.toUpperCase() !== currency ||
            existing.amount !== amount))
      )
        reason = 'amount_mismatch';

      const payment = await this.paymentModel.findOneAndUpdate(
        { providerRef },
        {
          $set: {
            invoice: invoice._id,
            amount,
            currency,
            provider: PaymentProvider.STRIPE,
            status: PaymentStatus.SUCCEEDED,
            needsRefund: Boolean(reason),
            settledAt: new Date(),
          },
        },
        { new: true, upsert: true, session },
      );
      if (reason) return { invoice, payment, reason };
      const paidToDate = await this.applyPayment(
        invoice,
        paid,
        amount,
        session,
      );
      return { invoice, payment, paidToDate };
    });
    if (result?.paidToDate !== undefined) {
      await this.notifySettlement(
        id,
        result.invoice,
        amount,
        result.paidToDate,
        String(result.invoice.createdBy),
        'stripe_webhook',
      );
    }
    return result;
  }

  /** What's still owed — total minus every succeeded payment, never negative. Drives the Stripe checkout amount. */
  async getBalanceDue(id: string): Promise<number> {
    const invoice = await this.model.findById(id).select('total currency');
    if (!invoice) throw new NotFoundException('Invoice not found');
    const paid = await this.sumSucceededPayments(id);
    return balanceOf(invoice.total, paid, invoice.currency);
  }

  private async applyPayment(
    invoice: InvoiceDocument,
    previouslyPaid: number,
    paymentAmount: number,
    session: ClientSession,
  ): Promise<number> {
    const paidToDate = previouslyPaid + paymentAmount;
    const isFullyPaid =
      toMinor(paidToDate, invoice.currency) >=
      toMinor(invoice.total, invoice.currency);

    invoice.status = isFullyPaid
      ? InvoiceStatus.PAID
      : InvoiceStatus.PARTIALLY_PAID;
    if (isFullyPaid) invoice.paidAt = new Date();
    await invoice.save({ session });

    await this.projects.increaseBudgetSpent(
      invoice.project.toString(),
      paymentAmount,
      session,
    );
    return paidToDate;
  }

  private async notifySettlement(
    invoiceId: string,
    invoice: InvoiceDocument,
    paymentAmount: number,
    paidToDate: number,
    actorId: string,
    source: 'manual' | 'stripe_webhook',
  ) {
    const isFullyPaid = invoice.status === InvoiceStatus.PAID;
    const clientAdmins = await this.users.findClientAdmins(
      invoice.organization.toString(),
    );
    await this.notifications.notifyMany(
      clientAdmins.map((u) => u._id),
      isFullyPaid
        ? {
            type: 'invoice_paid',
            title: `Invoice ${invoice.number} marked paid`,
            link: `/portal/invoices/${invoiceId}`,
          }
        : {
            type: 'invoice_partially_paid',
            title: `Payment received on invoice ${invoice.number} — ${paidToDate.toFixed(2)}/${invoice.total.toFixed(2)} ${invoice.currency}`,
            link: `/portal/invoices/${invoiceId}`,
          },
    );

    await this.auditLog.record({
      actor: actorId,
      action: isFullyPaid ? 'invoice.paid' : 'invoice.partial_payment',
      entityType: 'Invoice',
      entityId: invoiceId,
      meta: {
        amount: paymentAmount,
        paidToDate,
        total: invoice.total,
        currency: invoice.currency,
        source,
      },
    });
  }

  private async sumSucceededPayments(
    invoiceId: string,
    session?: ClientSession,
    exclude?: Types.ObjectId,
  ): Promise<number> {
    const query = this.paymentModel.aggregate<{ total: number }>([
      {
        $match: {
          invoice: new Types.ObjectId(invoiceId),
          status: PaymentStatus.SUCCEEDED,
          needsRefund: { $ne: true },
          ...(exclude ? { _id: { $ne: exclude } } : {}),
        },
      },
      { $group: { _id: null, total: { $sum: '$amount' } } },
    ]);
    if (session) query.session(session);
    const result = await query;
    return result[0]?.total ?? 0;
  }

  /** Payment history for an invoice — Stripe and manual settlements alike. Admin-only; see InvoiceController. */
  async findPayments(id: string) {
    return this.paymentModel
      .find({ invoice: id })
      .sort({ createdAt: -1 })
      .lean();
  }

  async void(id: string, actorId: string) {
    const invoice = await this.model.findById(id);
    if (!invoice) throw new NotFoundException('Invoice not found');
    const voided = await this.checkout.withLock(id, async (locked) => {
      if (locked.status === InvoiceStatus.PAID)
        throw new BadRequestException('A paid invoice cannot be voided');
      await this.checkout.close(locked);
      return this.model.findOneAndUpdate(
        {
          _id: id,
          status: locked.status,
          'billingLock.id': locked.billingLock?.id,
        },
        {
          status: InvoiceStatus.VOID,
          recurring: false,
          ...(locked.status === InvoiceStatus.DRAFT
            ? { voidedBeforeIssue: true }
            : {}),
        },
        { new: true },
      );
    });
    if (!voided)
      throw new ConflictException(
        'The invoice status changed. Refresh it before voiding.',
      );

    // Any time entries billed to this invoice (see TimeEntryService.
    // generateInvoice) go back to unbilled — a voided invoice no longer
    // exists to bill against, so the hours it locked shouldn't stay stuck.
    // Deliberately after the status write above, not before: if this call
    // fails, the worst case is some entries stay locked (annoying, fixable),
    // rather than entries becoming unlocked while the invoice they were
    // billed on is still live — which would risk double-invoicing them.
    await this.timeEntryModel.updateMany(
      { invoiceId: id },
      { invoiced: false, $unset: { invoiceId: 1 } },
    );

    await this.auditLog.record({
      actor: actorId,
      action: 'invoice.voided',
      entityType: 'Invoice',
      entityId: id,
    });

    return voided;
  }

  async delete(id: string) {
    const invoice = await this.model.findById(id);
    if (!invoice) throw new NotFoundException('Invoice not found');
    if (invoice.status !== InvoiceStatus.DRAFT) {
      throw new BadRequestException(
        'Only a draft invoice can be deleted — void it instead',
      );
    }
    await invoice.deleteOne();

    // Same unlock as void() above — a deleted draft no longer exists to
    // bill against either, and generateInvoice already locked its source
    // entries at creation time (invoices from time entries are always
    // created as drafts — see InvoiceService.createFromTimeEntries).
    await this.timeEntryModel.updateMany(
      { invoiceId: id },
      { invoiced: false, $unset: { invoiceId: 1 } },
    );

    return { deleted: true };
  }

  // ================================
  //     PORTAL SIDE (membership-scoped)
  // ================================

  /**
   * Every invoice has a required `project`, so — unlike Contract, which is
   * org-level with an optional project — access here is a single uniform
   * check: assertProjectAccess against the invoice's project covers admin,
   * assigned staff, and the project's client org in one call.
   *
   * Takes a raw project-id STRING, not the invoice document — that's
   * deliberate. Every call site here fetches once already-populated (for the
   * response) and once raw (for this check); passing the whole document
   * invited exactly the bug this used to have: `invoice.project.toString()`
   * on a *populated* project silently returns "[object Object]", not a real
   * id, and findAccessSubject() then either 404s or CastErrors on it. Taking
   * a string makes it impossible to accidentally pass a populated document.
   */
  private async assertAccess(
    invoice: InvoiceDocument,
    actor: ProjectAccessActor,
  ) {
    if (actor.role === Role.ADMIN) return;
    const subject = await this.projects.findAccessSubject(
      String(invoice.project),
    );
    assertProjectAccess(subject, actor);
    if (
      !idsMatch(subject.organization, invoice.organization) ||
      (actor.role === Role.USER &&
        (invoice.status === InvoiceStatus.DRAFT || invoice.voidedBeforeIssue))
    ) {
      throw new NotFoundException('Invoice not found');
    }
  }

  /**
   * Merges `amountPaid` onto every PARTIALLY_PAID invoice in the list —
   * the only status where "what's actually still owed" isn't derivable
   * from `total` alone (SENT/OVERDUE have zero payments by construction;
   * settleFromLedger flips them away from those the instant any payment
   * lands). Portal responses otherwise carry no ledger data, so summing
   * `total` for a partially-paid invoice would overstate the real balance
   * — see the portal billing page (GET /portal/invoices) this feeds.
   * Batched (one query for every partially-paid id in the list), not
   * per-invoice, and merged in application code rather than folding the
   * existing `.populate().lean()` reads into a full aggregation.
   */
  private async withAmountPaid<
    T extends { _id: unknown; status: InvoiceStatus },
  >(invoices: T[]): Promise<(T & { amountPaid?: number })[]> {
    const partialIds = invoices
      .filter((inv) => inv.status === InvoiceStatus.PARTIALLY_PAID)
      .map((inv) => inv._id);
    if (partialIds.length === 0) return invoices;

    const sums = await this.paymentModel.aggregate<{
      _id: Types.ObjectId;
      paid: number;
    }>([
      {
        $match: {
          invoice: { $in: partialIds },
          status: PaymentStatus.SUCCEEDED,
          needsRefund: { $ne: true },
        },
      },
      { $group: { _id: '$invoice', paid: { $sum: '$amount' } } },
    ]);
    const paidById = new Map(sums.map((s) => [s._id.toString(), s.paid]));

    return invoices.map((inv) =>
      inv.status === InvoiceStatus.PARTIALLY_PAID
        ? { ...inv, amountPaid: paidById.get(String(inv._id)) ?? 0 }
        : inv,
    );
  }

  async findForPortalUser(
    actor: ProjectAccessActor,
    opts: PortalListOptions<InvoiceStatus> = {},
  ) {
    let query: Record<string, unknown> = {};

    if (actor.role === Role.USER) {
      if (!actor.organization) return [];
      const ids =
        opts.visibleProjectIds ??
        (await this.projects.findVisibleProjectIds(actor)) ??
        [];
      query = {
        organization: actor.organization,
        project: { $in: ids },
        voidedBeforeIssue: { $ne: true },
      };
    } else if (actor.role !== Role.ADMIN) {
      // Staff — and any other non-admin role, e.g. EDITOR — only see their
      // own projects; never fall through to the unfiltered admin query.
      const ids =
        opts.visibleProjectIds ??
        (await this.projects.findVisibleProjectIds(actor)) ??
        [];
      query = { project: { $in: ids } };
    }
    // ADMIN: no filter.
    if (opts.statuses?.length) {
      query.status = {
        $in: opts.statuses.filter(
          (status) =>
            actor.role !== Role.USER || status !== InvoiceStatus.DRAFT,
        ),
      };
    } else if (actor.role === Role.USER) {
      query.status = { $ne: InvoiceStatus.DRAFT };
    }

    const rows = this.model.find(query).sort({ createdAt: -1 });
    if (opts.attentionOnly) {
      rows.select(
        'number type status project total currency dueDate dueOnReceipt createdAt sentAt',
      );
    } else {
      rows.populate('organization', 'name');
    }
    const invoices = await rows.populate('project', 'name').lean();
    return this.withAmountPaid(invoices);
  }

  async findForProject(projectId: string, actor: ProjectAccessActor) {
    const subject = await this.projects.findAccessSubject(projectId);
    assertProjectAccess(subject, actor);
    const invoices = await this.model
      .find({
        project: projectId,
        organization: subject.organization,
        ...(actor.role === Role.USER
          ? {
              status: { $ne: InvoiceStatus.DRAFT },
              voidedBeforeIssue: { $ne: true },
            }
          : {}),
      })
      .sort({ createdAt: -1 })
      .lean();
    return this.withAmountPaid(invoices);
  }

  async findOneForPortalUser(id: string, actor: ProjectAccessActor) {
    const invoice = await this.findAccessibleRaw(id, actor);
    return invoice.populate([
      { path: 'organization', select: 'name' },
      { path: 'project', select: 'name' },
    ]);
  }

  /** Raw (unpopulated) fetch + access check — for PaymentService, which needs the bare document to build a Checkout Session. */
  async findAccessibleRaw(
    id: string,
    actor: ProjectAccessActor,
  ): Promise<InvoiceDocument> {
    const invoice = await this.model.findById(id);
    if (!invoice) throw new NotFoundException('Invoice not found');
    await this.assertAccess(invoice, actor);
    return invoice;
  }

  async findPayableRaw(id: string, actor: ProjectAccessActor) {
    const invoice = await this.findAccessibleRaw(id, actor);
    if (actor.role === Role.ADMIN)
      await this.assertOrganization(
        String(invoice.project),
        String(invoice.organization),
      );
    return invoice;
  }

  /**
   * Adds the buttons a client sees in the portal to each invoice they can pay
   * now. The card one has no link: there it goes through the signed-in
   * checkout (PaymentController), which checks who is paying.
   */
  async withPayLinks<
    T extends {
      number: string;
      currency: string;
      status: InvoiceStatus;
      total: number;
      amountPaid?: number;
      paymentMethods?: PaymentMethod[];
    },
  >(
    invoices: T[],
    actor?: ProjectAccessActor,
  ): Promise<(T & { payLinks: PayLink[]; bankTransferAvailable: boolean })[]> {
    if (
      actor &&
      actor.role !== Role.ADMIN &&
      !(actor.role === Role.USER && actor.orgRole === OrgRole.CLIENT_ADMIN)
    ) {
      return invoices.map((invoice) => ({
        ...invoice,
        payLinks: [],
        bankTransferAvailable: false,
      }));
    }
    const settings = await this.settings.get();
    const cardReady = this.settings.isCardReady();
    return invoices.map((invoice) => {
      const balance = PAYABLE_STATUSES.includes(invoice.status)
        ? balanceOf(invoice.total, invoice.amountPaid ?? 0, invoice.currency)
        : 0;
      const options = paymentOptions({
        invoice,
        settings,
        balance,
        cardUrl: cardReady ? 'checkout' : undefined,
      });
      return {
        ...invoice,
        bankTransferAvailable: options.bank,
        payLinks: options.links.map((link) =>
          link.method === PaymentMethod.CARD ? { ...link, url: '' } : link,
        ),
      };
    });
  }

  async getPaymentOptions(
    invoice: Pick<Invoice, 'number' | 'currency' | 'total' | 'paymentMethods'>,
    balance: number,
    cardUrl?: string,
  ) {
    return paymentOptions({
      invoice,
      settings: await this.settings.get(),
      balance,
      cardUrl: this.settings.isCardReady() ? cardUrl : undefined,
    });
  }

  /** Whether the invoice offers card payment — ticked, and Stripe is set up. */
  async acceptsCard(
    invoice: Pick<Invoice, 'paymentMethods' | 'currency'>,
  ): Promise<boolean> {
    return (
      this.settings.isCardReady() &&
      tickedMethods(invoice, await this.settings.get()).includes(
        PaymentMethod.CARD,
      )
    );
  }

  /** The secret in an invoice's public payment link, made the first time it is needed. */
  private async ensurePayToken(id: string): Promise<string> {
    const read = async () =>
      (await this.model.findById(id).select('+payToken'))?.payToken;
    const existing = await read();
    if (existing) return existing;

    // Only written if still missing, then read back: two downloads at the
    // same moment must end up with the same link.
    await this.model.updateOne(
      { _id: id, payToken: { $exists: false } },
      { payToken: randomBytes(32).toString('base64url') },
    );
    const token = await read();
    if (!token) throw new NotFoundException('Invoice not found');
    return token;
  }

  async paymentPageUrl(id: string): Promise<string | undefined> {
    return this.settings.payPageUrl(id, await this.ensurePayToken(id));
  }

  async rotatePayToken(id: string, actorId: string) {
    const token = await this.checkout.withLock(id, async (invoice) => {
      if (
        !PAYABLE_STATUSES.includes(invoice.status) ||
        (await this.getBalanceDue(id)) <= 0
      ) {
        throw new BadRequestException(
          'Only an issued invoice with a balance can have its link replaced',
        );
      }
      await this.assertOrganization(
        String(invoice.project),
        String(invoice.organization),
      );
      await this.checkout.close(invoice);
      const next = randomBytes(32).toString('base64url');
      const updated = await this.model.updateOne(
        { _id: id, 'billingLock.id': invoice.billingLock?.id },
        { payToken: next },
      );
      if (!updated.matchedCount)
        throw new ConflictException(
          'The payment link changed. Please try again.',
        );
      return next;
    });
    await this.auditLog.record({
      actor: actorId,
      action: 'invoice.payment_link_replaced',
      entityType: 'Invoice',
      entityId: id,
    });
    return { url: this.settings.payPageUrl(id, token) };
  }

  /**
   * The invoice behind a public payment link. Every way of being wrong gives
   * the same answer, and so does a draft: until it is sent, the client has not
   * been billed.
   */
  async findByPayToken(id: string, token: string): Promise<InvoiceDocument> {
    const invoice = isValidObjectId(id)
      ? await this.model.findById(id).select('+payToken')
      : null;
    const expected = Buffer.from(invoice?.payToken ?? '');
    const given = Buffer.from(token);
    if (
      !invoice ||
      expected.length === 0 ||
      expected.length !== given.length ||
      !timingSafeEqual(expected, given) ||
      invoice.status === InvoiceStatus.DRAFT ||
      invoice.voidedBeforeIssue
    ) {
      throw new NotFoundException('This payment link is not valid');
    }
    try {
      await this.assertOrganization(
        String(invoice.project),
        String(invoice.organization),
      );
    } catch (error) {
      if (!(
        error instanceof BadRequestException ||
        error instanceof NotFoundException
      ))
        throw error;
      throw new NotFoundException('This payment link is not valid');
    }
    return invoice;
  }

  async renderPdf(
    id: string,
    actor: ProjectAccessActor,
  ): Promise<{ filename: string; stream: NodeJS.ReadableStream }> {
    const raw = await this.findAccessibleRaw(id, actor);
    const mayPay =
      actor.role === Role.ADMIN ||
      (actor.role === Role.USER && actor.orgRole === OrgRole.CLIENT_ADMIN);
    if (mayPay && PAYABLE_STATUSES.includes(raw.status)) {
      await this.assertOrganization(
        String(raw.project),
        String(raw.organization),
      );
    }
    const [invoice, settings, amountPaid] = await Promise.all([
      raw.populate([
        { path: 'organization', select: 'name address' },
        { path: 'project', select: 'name' },
      ]),
      this.settings.get(),
      this.sumSucceededPayments(id),
    ]);
    if (!invoice) throw new NotFoundException('Invoice not found');

    const balance =
      mayPay && PAYABLE_STATUSES.includes(invoice.status)
        ? balanceOf(invoice.total, amountPaid, invoice.currency)
        : 0;
    const options = paymentOptions({
      invoice,
      settings,
      balance,
      cardUrl: this.settings.isCardReady() ? 'checkout' : undefined,
    });
    const payUrl = options.links.length
      ? await this.paymentPageUrl(id)
      : undefined;

    const model = buildInvoicePdfModel({
      invoice,
      organization: invoice.organization as unknown as {
        name: string;
        address: string;
      } | null,
      project: invoice.project as unknown as { name: string } | null,
      settings,
      amountPaid,
      options: {
        bank: options.bank,
        links: payUrl
          ? options.links.map((link) => ({ ...link, url: payUrl }))
          : [],
      },
    });
    return { filename: model.filename, stream: renderInvoicePdf(model) };
  }

  // ================================
  //     SCHEDULED JOBS (see InvoiceSchedulerService)
  // ================================

  /** Reminders stop after this many runs — an invoice overdue for months shouldn't re-notify its client daily forever. */
  private static readonly MAX_OVERDUE_REMINDERS = 10;

  /**
   * Flips any sent-but-past-due invoice to `overdue`, then reminds the
   * client admins of every still-reminding overdue invoice (including ones
   * that became overdue on an earlier run) — one notification per invoice
   * per call, so the reminder repeats each day this job runs, bounded by
   * MAX_OVERDUE_REMINDERS.
   *
   * Bounded two ways versus the original version: the reminder count cap
   * above (so an old, forgotten invoice doesn't notify forever and this
   * job's cost doesn't grow without bound as the overdue backlog grows),
   * and a single batched org→client-admins lookup instead of one
   * findClientAdmins() query per invoice — most invoices in a run share a
   * handful of organizations.
   */
  async sendOverdueReminders(): Promise<number> {
    const now = new Date();

    await this.model.updateMany(
      { status: InvoiceStatus.SENT, dueDate: { $lt: now } },
      { status: InvoiceStatus.OVERDUE },
    );

    const overdue = await this.model.find({
      status: InvoiceStatus.OVERDUE,
      reminderCount: { $lt: InvoiceService.MAX_OVERDUE_REMINDERS },
    });

    if (overdue.length === 0) return 0;

    const orgIds = [
      ...new Set(overdue.map((invoice) => invoice.organization.toString())),
    ];
    const adminsByOrg = await this.users.findClientAdminsForOrgs(orgIds);

    const reminded: unknown[] = [];
    for (const invoice of overdue) {
      try {
        await this.assertOrganization(
          String(invoice.project),
          String(invoice.organization),
        );
      } catch (error) {
        if (!(
          error instanceof BadRequestException ||
          error instanceof NotFoundException
        ))
          throw error;
        this.logger.warn(
          `Invoice ${invoice.number} requires an organization/project review`,
        );
        continue;
      }
      const clientAdmins =
        adminsByOrg.get(invoice.organization.toString()) ?? [];
      const daysOverdue = Math.floor(
        (now.getTime() - invoice.dueDate.getTime()) / (24 * 60 * 60 * 1000),
      );
      await this.notifications.notifyMany(
        clientAdmins.map((u) => u._id),
        {
          type: 'invoice_overdue',
          title: `Invoice ${invoice.number} is ${daysOverdue}d overdue`,
          body: `${invoice.total} ${invoice.currency} — due ${dueLabel(invoice)}.`,
          link: `/portal/invoices/${invoice._id}`,
          email: {
            category: 'invoices',
            subject: `Invoice ${invoice.number} is ${daysOverdue}d overdue`,
            template: 'invoice-overdue',
            context: {
              invoiceNumber: invoice.number,
              amount: invoice.total,
              currency: invoice.currency,
              daysOverdue,
            },
          },
        },
      );
      reminded.push(invoice._id);
    }

    if (reminded.length) {
      await this.model.updateMany(
        { _id: { $in: reminded } },
        { $inc: { reminderCount: 1 }, lastReminderAt: now },
      );
    }

    return reminded.length;
  }

  /**
   * A retainer "template" is any invoice with `recurring: true` and no
   * `recurringSourceId` of its own — i.e. not itself a previously generated
   * clone. That distinction is what stops this from cascading (cloning a
   * clone, which would double-bill every cycle).
   */
  async generateDueRetainers(): Promise<number> {
    // Only templates that were actually issued to the client. A DRAFT
    // (never reviewed or sent) or VOID (cancelled) recurring invoice used to
    // qualify too, and every clone of it is auto-SENT — billing a client for
    // a retainer nobody approved, or one that was cancelled.
    const templates = await this.model.find({
      recurring: true,
      recurringSourceId: { $exists: false },
      status: { $in: RETAINER_TEMPLATE_STATUSES },
    });

    let generated = 0;
    const DUE_TERM_DAYS = 15; // NET15 on every generated retainer invoice.

    for (const template of templates) {
      if (!template.recurrenceIntervalDays) continue;

      const lastAnchor = template.lastGeneratedAt ?? template.issueDate;
      const nextDue = new Date(
        lastAnchor.getTime() +
          template.recurrenceIntervalDays * 24 * 60 * 60 * 1000,
      );
      if (nextDue.getTime() > Date.now()) continue;

      try {
        await this.assertOrganization(
          String(template.project),
          String(template.organization),
        );
      } catch (error) {
        if (!(
          error instanceof BadRequestException ||
          error instanceof NotFoundException
        ))
          throw error;
        this.logger.warn(
          `Retainer ${template.number} requires an organization/project review`,
        );
        continue;
      }

      const options = await this.getPaymentOptions(
        template,
        template.total,
        'checkout',
      );
      if (
        template.total > 0 &&
        (!hasCurrencyPrecision(template.total, template.currency) ||
          (template.paymentMethods !== undefined &&
            !template.paymentArrangedSeparately &&
            !options.bank &&
            !options.links.length))
      ) {
        this.logger.warn(
          `Retainer ${template.number} requires an available payment method or staff review`,
        );
        continue;
      }

      const now = new Date();
      const number = await this.nextNumber(template.organization.toString());
      const dueDate = new Date(
        now.getTime() + DUE_TERM_DAYS * 24 * 60 * 60 * 1000,
      );

      const generatedInvoice = await this.model.create({
        organization: template.organization,
        project: template.project,
        number,
        type: template.type,
        subject: template.subject,
        reference: template.reference,
        billToName: template.billToName,
        unit: template.unit,
        lineItems: template.lineItems,
        subtotal: template.subtotal,
        // Part of `total` below — without these the clone's own lines would
        // not add up to what it bills.
        discountPercent: template.discountPercent,
        discount: template.discount,
        tax: template.tax,
        total: template.total,
        currency: template.currency,
        status: InvoiceStatus.SENT, // Retainers auto-send — that's the point of automating them.
        issueDate: now,
        dueDate,
        dueOnReceipt: template.dueOnReceipt,
        notes: template.notes,
        terms: template.terms,
        paymentMethods: template.paymentMethods,
        paymentArrangedSeparately: template.paymentArrangedSeparately,
        recurringSourceId: template._id,
        createdBy: template.createdBy,
      });

      template.lastGeneratedAt = now;
      await template.save();
      generated++;

      const clientAdmins = await this.users.findClientAdmins(
        template.organization.toString(),
      );
      await this.notifications.notifyMany(
        clientAdmins.map((u) => u._id),
        {
          type: 'invoice_sent',
          title: `New retainer invoice ${number} — ${template.total} ${template.currency}`,
          link: `/portal/invoices/${generatedInvoice._id}`,
          email: {
            category: 'invoices',
            subject: `New retainer invoice ${number} — ${template.total} ${template.currency}`,
            template: 'invoice-sent',
            context: {
              invoiceNumber: number,
              amount: template.total,
              currency: template.currency,
              dueDate: dueLabel({
                dueDate,
                dueOnReceipt: template.dueOnReceipt,
              }),
            },
          },
        },
      );
    }

    return generated;
  }
}
