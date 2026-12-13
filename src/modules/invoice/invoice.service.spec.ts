import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { BadRequestException } from '@nestjs/common';

// Replaced with dummy classes before InvoiceService (and therefore these
// modules) ever loads for real. ClientProjectService's module transitively
// imports UsersService, which imports the real User schema — and
// SchemaFactory.createForClass(User) throws under ts-jest's isolated,
// per-file compilation (it needs cross-file type info this test runner
// doesn't have; the real app builds fine via a full tsc program). Nothing
// under test here touches either service's actual implementation — both are
// fully replaced by the `useValue` mocks below — so there's no reason to
// pay for loading them at all.
jest.mock('src/modules/users/users.service', () => ({
  UsersService: class UsersService {},
}));
jest.mock('src/modules/client-project/client-project.service', () => ({
  ClientProjectService: class ClientProjectService {},
}));

import { InvoiceService } from './invoice.service';
import { InvoiceCheckoutService } from './invoice-checkout.service';
import { Role } from 'src/common/enum/user.role.enum';
import { OrgRole } from 'src/common/enum/org-role.enum';
import { Invoice, InvoiceStatus, InvoiceUnit } from './schemas/invoice.schema';
import {
  Payment,
  PaymentProvider,
  PaymentStatus,
} from 'src/modules/payment/schemas/payment.schema';
import { ClientProjectService } from 'src/modules/client-project/client-project.service';
import { UsersService } from 'src/modules/users/users.service';
import { NotificationService } from 'src/modules/notification/notification.service';
import { AuditLogService } from 'src/modules/audit-log/audit-log.service';
import { CounterService } from 'src/modules/counter/counter.service';
import { OrganizationService } from 'src/modules/organization/organization.service';
import { InvoiceSettingsService } from 'src/modules/invoice-settings/invoice-settings.service';
import { PaymentMethod } from 'src/modules/invoice-settings/payment-methods';
import { TimeEntry } from 'src/modules/time-entry/schemas/time-entry.schema';

/** sumSucceededPayments does `new Types.ObjectId(invoiceId)` — every id used as a method argument below has to be valid-hex-shaped, not just a placeholder string. */
const INVOICE_ID = '507f1f77bcf86cd799439011';

/**
 * A minimal stand-in for a Mongoose InvoiceDocument: mutable fields plus a
 * `save()` that resolves to the same object, which is all InvoiceService's
 * settlement paths (recordPayment/markPaid/confirmPaymentFromWebhook →
 * settleFromLedger) touch on the document itself.
 */
function makeInvoiceDoc(overrides: Record<string, unknown> = {}) {
  const doc: Record<string, unknown> = {
    _id: INVOICE_ID,
    organization: 'org1',
    project: 'proj1',
    number: 'INV-2026-00001',
    status: InvoiceStatus.SENT,
    lineItems: [{ description: 'Work', qty: 1, unitPrice: 1000 }],
    subtotal: 1000,
    tax: 0,
    total: 1000,
    currency: 'USD',
    createdBy: 'user1',
    ...overrides,
  };
  doc.save = jest.fn().mockImplementation(() => Promise.resolve(doc));
  doc.get = (field: string) => doc[field];
  return doc;
}

describe('InvoiceService — payment ledger (Findings 1.1, 1.3, 1.5, 1.6, 1.8)', () => {
  let service: InvoiceService;
  let model: {
    create: jest.Mock;
    findById: jest.Mock;
    findOneAndUpdate: jest.Mock;
    updateMany: jest.Mock;
    find: jest.Mock;
    exists: jest.Mock;
  };
  let paymentModel: {
    create: jest.Mock;
    aggregate: jest.Mock;
    find: jest.Mock;
    findOne: jest.Mock;
    findOneAndUpdate: jest.Mock;
    db: { transaction: jest.Mock };
  };
  const transaction = { id: 'session' };
  let projects: {
    increaseBudgetSpent: jest.Mock;
    findAccessSubject: jest.Mock;
    findVisibleProjectIds: jest.Mock;
  };
  let users: {
    findClientAdmins: jest.Mock;
    findClientAdminsForOrgs: jest.Mock;
  };
  let notifications: { notifyMany: jest.Mock };
  let auditLog: { record: jest.Mock };
  let counters: { next: jest.Mock; raiseTo: jest.Mock };
  let organizations: { ensureInvoiceCode: jest.Mock };
  let settings: { get: jest.Mock; isCardReady: jest.Mock };
  let timeEntryModel: { updateMany: jest.Mock };

  /** succeeded-payment amounts recorded so far, driving the aggregate() mock — stands in for the real Payment collection. */
  let ledger: number[];

  const sortLimitLean = () => ({
    sort: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    lean: jest.fn().mockResolvedValue([]),
  });

  function mockInvoice(value: unknown) {
    const result = Promise.resolve(value);
    const query = Object.assign(result, {
      session: () => result,
      where: () => query,
    });
    model.findById.mockReturnValue(query);
  }

  beforeEach(async () => {
    ledger = [];

    model = {
      create: jest
        .fn()
        .mockImplementation((doc) =>
          Promise.resolve({ _id: INVOICE_ID, ...doc }),
        ),
      findById: jest.fn(),
      findOneAndUpdate: jest
        .fn()
        .mockImplementation(async ({ _id }, update) => {
          const doc = await model.findById(_id);
          return Object.assign(doc, update);
        }),
      updateMany: jest.fn().mockResolvedValue({}),
      find: jest.fn().mockReturnValue(sortLimitLean()),
      exists: jest.fn().mockResolvedValue(null),
    };

    paymentModel = {
      create: jest.fn().mockImplementation(([doc]) => {
        if (doc.status === PaymentStatus.SUCCEEDED) ledger.push(doc.amount);
        return Promise.resolve([{ _id: `pay${ledger.length}`, ...doc }]);
      }),
      db: {
        transaction: jest.fn().mockImplementation((work) => work(transaction)),
      },
      findOne: jest
        .fn()
        .mockReturnValue({ session: jest.fn().mockResolvedValue(null) }),
      findOneAndUpdate: jest
        .fn()
        .mockImplementation(async (_filter, { $set }) => ({ ...$set })),
      aggregate: jest
        .fn()
        .mockImplementation(() =>
          Object.assign(
            Promise.resolve([
              { total: ledger.reduce((sum, amount) => sum + amount, 0) },
            ]),
            { session: jest.fn() },
          ),
        ),
      find: jest.fn().mockReturnValue({
        sort: jest
          .fn()
          .mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
      }),
    };

    projects = {
      increaseBudgetSpent: jest.fn().mockResolvedValue(undefined),
      findAccessSubject: jest.fn().mockResolvedValue({ organization: 'org1' }),
      findVisibleProjectIds: jest.fn().mockResolvedValue(['proj1']),
    };
    users = {
      findClientAdmins: jest.fn().mockResolvedValue([{ _id: 'admin1' }]),
      findClientAdminsForOrgs: jest.fn().mockResolvedValue(new Map()),
    };
    notifications = { notifyMany: jest.fn().mockResolvedValue(undefined) };
    auditLog = { record: jest.fn().mockResolvedValue(undefined) };
    counters = {
      next: jest.fn().mockResolvedValue(7),
      raiseTo: jest.fn().mockResolvedValue(undefined),
    };
    organizations = { ensureInvoiceCode: jest.fn().mockResolvedValue('SN') };
    settings = {
      get: jest.fn().mockResolvedValue({
        defaultTerms: ['Default term'],
        defaultPaymentMethods: [PaymentMethod.BANK, PaymentMethod.WISE],
        paymentCurrency: 'USD',
        wiseLink: 'https://wise.com/pay/business/example',
        paypalLink: 'https://paypal.me/example',
      }),
      isCardReady: jest.fn().mockReturnValue(true),
    };
    timeEntryModel = { updateMany: jest.fn().mockResolvedValue({}) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        InvoiceService,
        { provide: getModelToken(Invoice.name), useValue: model },
        { provide: getModelToken(Payment.name), useValue: paymentModel },
        { provide: getModelToken(TimeEntry.name), useValue: timeEntryModel },
        { provide: ClientProjectService, useValue: projects },
        { provide: UsersService, useValue: users },
        { provide: NotificationService, useValue: notifications },
        { provide: AuditLogService, useValue: auditLog },
        { provide: CounterService, useValue: counters },
        { provide: OrganizationService, useValue: organizations },
        { provide: InvoiceSettingsService, useValue: settings },
        {
          provide: InvoiceCheckoutService,
          useValue: {
            withLock: async (
              id: string,
              work: (invoice: unknown) => Promise<unknown>,
            ) => work(await model.findById(id)),
            close: jest.fn(),
          },
        },
      ],
    }).compile();

    service = module.get(InvoiceService);
  });

  const newInvoice = (overrides: Record<string, unknown> = {}) =>
    ({
      organization: 'org1',
      project: 'proj1',
      lineItems: [{ description: 'A', qty: 1, unitPrice: 1000 }],
      issueDate: '2026-01-01',
      dueDate: '2026-01-15',
      ...overrides,
    }) as never;

  describe('numbering (Finding 1.1 — no more countDocuments()+1 collisions)', () => {
    it("numbers a new invoice from the client's own atomic counter, not a document count", async () => {
      await service.create(newInvoice(), 'user1');

      expect(organizations.ensureInvoiceCode).toHaveBeenCalledWith('org1');
      expect(counters.next).toHaveBeenCalledWith('invoice-WL-SN');
      expect(model.create).toHaveBeenCalledWith(
        expect.objectContaining({ number: 'WL-SN-007' }),
      );
    });

    it('steps over a number that was already entered by hand', async () => {
      counters.next.mockResolvedValueOnce(7).mockResolvedValueOnce(8);
      model.exists.mockImplementation(({ number }) =>
        Promise.resolve(number === 'WL-SN-007' ? { _id: 'x' } : null),
      );

      await service.create(newInvoice(), 'user1');

      expect(model.create).toHaveBeenCalledWith(
        expect.objectContaining({ number: 'WL-SN-008' }),
      );
    });

    it('takes a typed number and continues the sequence after it', async () => {
      await service.create(newInvoice({ number: 'wl-sn-003' }), 'user1');

      expect(model.create).toHaveBeenCalledWith(
        expect.objectContaining({ number: 'WL-SN-003' }),
      );
      expect(organizations.ensureInvoiceCode).toHaveBeenCalledWith(
        'org1',
        'SN',
      );
      expect(counters.raiseTo).toHaveBeenCalledWith('invoice-WL-SN', 3);
      expect(counters.next).not.toHaveBeenCalled();
    });

    it('leaves the sequence alone for a typed number in another format', async () => {
      await service.create(newInvoice({ number: 'CUSTOM-9' }), 'user1');

      expect(model.create).toHaveBeenCalledWith(
        expect.objectContaining({ number: 'CUSTOM-9' }),
      );
      expect(counters.raiseTo).not.toHaveBeenCalled();
    });

    it('refuses a typed number that is already in use, without touching the sequence', async () => {
      model.exists.mockResolvedValue({ _id: 'x' });

      await expect(
        service.create(newInvoice({ number: 'WL-SN-003' }), 'user1'),
      ).rejects.toThrow('WL-SN-003 is already in use');
      expect(counters.raiseTo).not.toHaveBeenCalled();
      expect(model.create).not.toHaveBeenCalled();
    });
  });

  describe('discount and terms', () => {
    it('takes the discount off the subtotal, then adds tax', async () => {
      await service.create(
        newInvoice({
          lineItems: [
            { description: 'Phase 1', qty: 36, unitPrice: 20 },
            { description: 'Phase 2', qty: 72, unitPrice: 20 },
          ],
          discountPercent: 10,
          tax: 50,
        }),
        'user1',
      );

      expect(model.create).toHaveBeenCalledWith(
        expect.objectContaining({
          subtotal: 2160,
          discountPercent: 10,
          discount: 216,
          tax: 50,
          total: 1994,
        }),
      );
    });

    it('rounds the discount to whole cents', async () => {
      await service.create(
        newInvoice({
          lineItems: [{ description: 'A', qty: 1, unitPrice: 99.99 }],
          discountPercent: 12.5,
        }),
        'user1',
      );

      expect(model.create).toHaveBeenCalledWith(
        expect.objectContaining({ discount: 12.5, total: 87.49 }),
      );
    });

    it('keeps the stored discount when an edit only changes the tax', async () => {
      mockInvoice(
        makeInvoiceDoc({
          status: InvoiceStatus.DRAFT,
          discountPercent: 10,
          discount: 100,
          total: 900,
        }),
      );

      await service.update(INVOICE_ID, { tax: 20 });

      expect(model.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: INVOICE_ID, status: InvoiceStatus.DRAFT },
        expect.objectContaining({ discount: 100, tax: 20, total: 920 }),
        { new: true },
      );
    });

    it('uses the default terms only when none were sent — an empty list means none', async () => {
      await service.create(newInvoice(), 'user1');
      await service.create(newInvoice({ terms: [] }), 'user1');

      expect(model.create.mock.calls[0][0].terms).toEqual(['Default term']);
      expect(model.create.mock.calls[1][0].terms).toEqual([]);
    });
  });

  describe('update (Finding 1.3 — tax-only edit no longer leaves total stale)', () => {
    it("recomputes total when only tax changes, using the invoice's existing line items", async () => {
      const existing = makeInvoiceDoc({
        status: InvoiceStatus.DRAFT,
        lineItems: [{ description: 'A', qty: 2, unitPrice: 500 }], // subtotal 1000
        tax: 0,
        total: 1000,
      });
      mockInvoice(existing);

      await service.update(INVOICE_ID, { tax: 100 } as never);

      expect(model.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: INVOICE_ID, status: InvoiceStatus.DRAFT },
        expect.objectContaining({ tax: 100, subtotal: 1000, total: 1100 }),
        { new: true },
      );
    });

    it('still recomputes when lineItems change, same as before', async () => {
      const existing = makeInvoiceDoc({
        status: InvoiceStatus.DRAFT,
        lineItems: [{ description: 'A', qty: 1, unitPrice: 1000 }],
        tax: 50,
        total: 1050,
      });
      mockInvoice(existing);

      await service.update(INVOICE_ID, {
        lineItems: [{ description: 'B', qty: 2, unitPrice: 300 }],
      } as never);

      expect(model.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: INVOICE_ID, status: InvoiceStatus.DRAFT },
        expect.objectContaining({ subtotal: 600, tax: 50, total: 650 }),
        { new: true },
      );
    });
  });

  describe('recordPayment (Finding 1.5 — manual settlements now write a ledger row)', () => {
    it('rejects a draft invoice', async () => {
      mockInvoice(makeInvoiceDoc({ status: InvoiceStatus.DRAFT }));
      await expect(
        service.recordPayment(INVOICE_ID, { amount: 100 }, 'admin1'),
      ).rejects.toThrow(BadRequestException);
      expect(paymentModel.create).not.toHaveBeenCalled();
    });

    it('records a manual payment for less than the total and leaves the invoice PARTIALLY_PAID', async () => {
      const invoice = makeInvoiceDoc({
        status: InvoiceStatus.SENT,
        total: 1000,
      });
      mockInvoice(invoice);

      const result = await service.recordPayment(
        INVOICE_ID,
        { amount: 400 },
        'admin1',
      );

      expect(paymentModel.create).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            invoice: INVOICE_ID,
            amount: 400,
            provider: PaymentProvider.MANUAL,
            status: PaymentStatus.SUCCEEDED,
          }),
        ],
        { session: transaction },
      );
      expect(result.status).toBe(InvoiceStatus.PARTIALLY_PAID);
      expect(result.paidAt).toBeUndefined();
      // Only this payment's amount is added to budget.spent, not the running total.
      expect(projects.increaseBudgetSpent).toHaveBeenCalledWith(
        'proj1',
        400,
        transaction,
      );
      expect(notifications.notifyMany).toHaveBeenCalledWith(
        ['admin1'],
        expect.objectContaining({ type: 'invoice_partially_paid' }),
      );
      expect(auditLog.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'invoice.partial_payment' }),
      );
    });

    it('flips to PAID once accumulated payments reach the total', async () => {
      const invoice = makeInvoiceDoc({
        status: InvoiceStatus.SENT,
        total: 1000,
      });
      mockInvoice(invoice);

      await service.recordPayment(INVOICE_ID, { amount: 400 }, 'admin1'); // partial
      const result = await service.recordPayment(
        INVOICE_ID,
        { amount: 600 },
        'admin1',
      ); // completes it

      expect(result.status).toBe(InvoiceStatus.PAID);
      expect(result.paidAt).toBeInstanceOf(Date);
      expect(projects.increaseBudgetSpent).toHaveBeenLastCalledWith(
        'proj1',
        600,
        transaction,
      );
      expect(notifications.notifyMany).toHaveBeenLastCalledWith(
        ['admin1'],
        expect.objectContaining({ type: 'invoice_paid' }),
      );
      expect(auditLog.record).toHaveBeenLastCalledWith(
        expect.objectContaining({ action: 'invoice.paid' }),
      );
    });

    it('accepts a payment against an already-partially-paid invoice', async () => {
      mockInvoice(
        makeInvoiceDoc({ status: InvoiceStatus.PARTIALLY_PAID, total: 1000 }),
      );
      await expect(
        service.recordPayment(INVOICE_ID, { amount: 100 }, 'admin1'),
      ).resolves.toBeDefined();
    });
  });

  describe('markPaid (settles whatever balance remains in one action)', () => {
    it('rejects an already-paid invoice', async () => {
      mockInvoice(makeInvoiceDoc({ status: InvoiceStatus.PAID }));
      await expect(service.markPaid(INVOICE_ID, 'admin1')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('rejects a voided invoice', async () => {
      mockInvoice(makeInvoiceDoc({ status: InvoiceStatus.VOID }));
      await expect(service.markPaid(INVOICE_ID, 'admin1')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('settles the full remaining balance — not just the original total — for a partially paid invoice', async () => {
      ledger.push(400); // 400 already paid manually
      mockInvoice(
        makeInvoiceDoc({ status: InvoiceStatus.PARTIALLY_PAID, total: 1000 }),
      );

      const result = await service.markPaid(INVOICE_ID, 'admin1');

      expect(paymentModel.create).toHaveBeenCalledWith(
        [expect.objectContaining({ amount: 600 })],
        { session: transaction },
      );
      expect(result.status).toBe(InvoiceStatus.PAID);
    });
  });

  describe('createFromChangeRequest (Phase 4.5 — approval auto-generates a draft invoice)', () => {
    it('creates a DRAFT one_off invoice priced from the change request, numbered from the same atomic counter', async () => {
      const invoice = await service.createFromChangeRequest({
        organizationId: 'org1',
        projectId: 'proj1',
        title: 'Change request: Add live chat widget',
        priceAmount: 1500,
        currency: 'USD',
        createdBy: 'pm1',
      });

      expect(model.create).toHaveBeenCalledWith(
        expect.objectContaining({
          organization: 'org1',
          project: 'proj1',
          number: 'WL-SN-007',
          type: 'one_off',
          lineItems: [
            expect.objectContaining({
              description: 'Change request: Add live chat widget',
              qty: 1,
              unitPrice: 1500,
              amount: 1500,
            }),
          ],
          subtotal: 1500,
          total: 1500,
          currency: 'USD',
          status: InvoiceStatus.DRAFT,
          createdBy: 'pm1',
        }),
      );
      expect(invoice.status).toBe(InvoiceStatus.DRAFT);
      // Never auto-sent — sending stays a deliberate admin action, same as
      // every other invoice (see InvoiceService.send).
      expect(model.create).not.toHaveBeenCalledWith(
        expect.objectContaining({ status: InvoiceStatus.SENT }),
      );
    });
  });

  describe('sendOverdueReminders (Finding 1.8 — bounded + batched)', () => {
    it('does no work when nothing is overdue', async () => {
      // find({ status: OVERDUE, reminderCount: { $lt: N } }) is awaited
      // directly in the service (no .lean()/.sort() chaining), so the mock
      // resolves straight to an array.
      model.find.mockResolvedValueOnce([]);

      const count = await service.sendOverdueReminders();

      expect(count).toBe(0);
      expect(users.findClientAdminsForOrgs).not.toHaveBeenCalled();
    });

    it('batches the org→admins lookup into a single call instead of one per invoice', async () => {
      const overdueInvoices = [
        {
          _id: 'i1',
          project: 'proj1',
          organization: { toString: () => 'org1' },
          number: 'INV-1',
          total: 100,
          currency: 'USD',
          dueDate: new Date(0),
        },
        {
          _id: 'i2',
          project: 'proj1',
          organization: { toString: () => 'org1' },
          number: 'INV-2',
          total: 200,
          currency: 'USD',
          dueDate: new Date(0),
        },
        {
          _id: 'i3',
          project: 'proj2',
          organization: { toString: () => 'org2' },
          number: 'INV-3',
          total: 300,
          currency: 'USD',
          dueDate: new Date(0),
        },
      ];
      model.find.mockResolvedValueOnce(overdueInvoices);
      projects.findAccessSubject.mockImplementation(async (project) => ({
        organization: project === 'proj2' ? 'org2' : 'org1',
      }));
      users.findClientAdminsForOrgs.mockResolvedValue(
        new Map([
          ['org1', [{ _id: 'admin1' }]],
          ['org2', [{ _id: 'admin2' }]],
        ]),
      );

      const count = await service.sendOverdueReminders();

      expect(count).toBe(3);
      // One batched call, not three individual findClientAdmins() calls.
      expect(users.findClientAdminsForOrgs).toHaveBeenCalledTimes(1);
      expect(users.findClientAdminsForOrgs).toHaveBeenCalledWith([
        'org1',
        'org2',
      ]);
      expect(notifications.notifyMany).toHaveBeenCalledTimes(3);
      // Reminder counters bumped so a future run eventually stops re-notifying.
      expect(model.updateMany).toHaveBeenCalledWith(
        { _id: { $in: ['i1', 'i2', 'i3'] } },
        expect.objectContaining({ $inc: { reminderCount: 1 } }),
      );
    });
  });

  describe('payment methods', () => {
    it('starts a new invoice with the default methods unless some were chosen', async () => {
      await service.create(newInvoice(), 'user1');
      await service.create(newInvoice({ paymentMethods: [] }), 'user1');

      expect(model.create.mock.calls[0][0].paymentMethods).toEqual([
        'bank',
        'wise',
      ]);
      expect(model.create.mock.calls[1][0].paymentMethods).toEqual([]);
    });

    it.each([
      InvoiceStatus.DRAFT,
      InvoiceStatus.SENT,
      InvoiceStatus.OVERDUE,
      InvoiceStatus.PARTIALLY_PAID,
    ])(
      'can be changed on a %s invoice, with an audit entry',
      async (status) => {
        const invoice = makeInvoiceDoc({ status });
        mockInvoice(invoice);

        await service.setPaymentMethods(
          INVOICE_ID,
          [PaymentMethod.PAYPAL],
          'admin1',
        );

        expect(invoice.paymentMethods).toEqual(['paypal']);
        expect(model.findOneAndUpdate).toHaveBeenCalled();
        expect(auditLog.record).toHaveBeenCalledWith(
          expect.objectContaining({ action: 'invoice.payment_methods' }),
        );
      },
    );

    it.each([InvoiceStatus.PAID, InvoiceStatus.VOID])(
      'cannot be changed on a %s invoice',
      async (status) => {
        const invoice = makeInvoiceDoc({ status });
        mockInvoice(invoice);
        await expect(
          service.setPaymentMethods(INVOICE_ID, [], 'admin1'),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(invoice.save).not.toHaveBeenCalled();
      },
    );

    it('gives the portal a button per ticked method, only while the invoice can be paid', async () => {
      const base = {
        number: 'WL-SN-003',
        currency: 'USD',
        total: 1000,
        paymentMethods: [PaymentMethod.CARD, PaymentMethod.PAYPAL],
      };
      const [sent, part, paid, draft] = await service.withPayLinks([
        { ...base, status: InvoiceStatus.SENT },
        { ...base, status: InvoiceStatus.PARTIALLY_PAID, amountPaid: 400 },
        { ...base, status: InvoiceStatus.PAID },
        { ...base, status: InvoiceStatus.DRAFT },
      ]);

      // The card button goes through the signed-in checkout, not a link.
      expect(sent.payLinks).toEqual([
        { method: 'card', label: 'Pay by card', url: '' },
        {
          method: 'paypal',
          label: 'Pay with PayPal',
          url: 'https://paypal.me/example/1000USD',
        },
      ]);
      expect(part.payLinks[1].url).toBe('https://paypal.me/example/600USD');
      expect(paid.payLinks).toEqual([]);
      expect(draft.payLinks).toEqual([]);
    });

    it('hides the card button until Stripe is set up', async () => {
      settings.isCardReady.mockReturnValue(false);
      const [invoice] = await service.withPayLinks([
        {
          number: 'WL-SN-003',
          currency: 'USD',
          total: 1000,
          status: InvoiceStatus.SENT,
          paymentMethods: [PaymentMethod.CARD],
        },
      ]);
      expect(invoice.payLinks).toEqual([]);
    });
  });

  describe('findByPayToken — the public payment link', () => {
    const TOKEN = 'a'.repeat(43);
    const found = (overrides: Record<string, unknown> = {}) =>
      model.findById.mockReturnValue({
        select: () =>
          Promise.resolve(makeInvoiceDoc({ payToken: TOKEN, ...overrides })),
      });

    it('finds the invoice with the right token', async () => {
      found();
      await expect(
        service.findByPayToken(INVOICE_ID, TOKEN),
      ).resolves.toMatchObject({ number: 'INV-2026-00001' });
    });

    it.each([
      ['a wrong token', 'b'.repeat(43), {}],
      ['a shorter token', 'a', {}],
      ['an empty token', '', {}],
      [
        'an empty token on an invoice that never had a link',
        '',
        { payToken: undefined },
      ],
      ['a draft', TOKEN, { status: InvoiceStatus.DRAFT }],
    ])('refuses %s', async (_, token, overrides) => {
      found(overrides);
      await expect(service.findByPayToken(INVOICE_ID, token)).rejects.toThrow(
        'This payment link is not valid',
      );
    });

    it('answers the same for an id that is not one', async () => {
      await expect(service.findByPayToken('nope', TOKEN)).rejects.toThrow(
        'This payment link is not valid',
      );
      expect(model.findById).not.toHaveBeenCalled();
    });
  });

  describe('generateDueRetainers — only issued templates bill', () => {
    it('copies everything the PDF prints, so the lines still add up to the total', async () => {
      const template = makeInvoiceDoc({
        status: InvoiceStatus.PAID,
        recurring: true,
        recurrenceIntervalDays: 30,
        issueDate: new Date('2026-01-01'),
        dueOnReceipt: true,
        subject: 'Monthly care plan',
        reference: 'Agreement, 1 Jan 2026',
        billToName: 'Cole Patton',
        unit: InvoiceUnit.HOURS,
        discountPercent: 10,
        discount: 100,
        total: 900,
        terms: ['Kept term'],
        paymentMethods: [PaymentMethod.PAYPAL],
      });
      model.find.mockResolvedValue([template]);

      await expect(service.generateDueRetainers()).resolves.toBe(1);

      expect(model.create).toHaveBeenCalledWith(
        expect.objectContaining({
          number: 'WL-SN-007',
          dueOnReceipt: true,
          subject: 'Monthly care plan',
          reference: 'Agreement, 1 Jan 2026',
          billToName: 'Cole Patton',
          unit: InvoiceUnit.HOURS,
          subtotal: 1000,
          discountPercent: 10,
          discount: 100,
          total: 900,
          terms: ['Kept term'],
          paymentMethods: [PaymentMethod.PAYPAL],
        }),
      );
      // The email must say what the PDF says, not the internal reminder date.
      const [, notification] = notifications.notifyMany.mock.calls[0];
      expect(notification.email.context.dueDate).toBe('upon receipt');
    });

    it('never clones a DRAFT or VOID recurring invoice', async () => {
      model.find.mockResolvedValueOnce([]);

      await service.generateDueRetainers();

      const [filter] = model.find.mock.calls[0] as [
        { status: { $in: InvoiceStatus[] } },
      ];
      expect(filter.status.$in).not.toContain(InvoiceStatus.DRAFT);
      expect(filter.status.$in).not.toContain(InvoiceStatus.VOID);
      expect(filter.status.$in).toContain(InvoiceStatus.SENT);
    });

    it('voiding a retainer template also stops it recurring', async () => {
      const doc = makeInvoiceDoc({ recurring: true });
      mockInvoice(doc);

      await service.void(INVOICE_ID, 'admin1');

      expect(doc.status).toBe(InvoiceStatus.VOID);
      expect(doc.recurring).toBe(false);
    });

    it('records that a voided draft was never issued', async () => {
      const doc = makeInvoiceDoc({ status: InvoiceStatus.DRAFT });
      mockInvoice(doc);
      await expect(service.void(INVOICE_ID, 'admin1')).resolves.toMatchObject({
        status: InvoiceStatus.VOID,
        voidedBeforeIssue: true,
      });
    });
  });

  describe('Stripe settlement', () => {
    it('commits the ledger, invoice and project spend through the same session', async () => {
      const invoice = makeInvoiceDoc({ createdBy: 'creator1' });
      mockInvoice(invoice);

      const result = await service.settleStripePayment(
        INVOICE_ID,
        'cs_1',
        1000,
        'USD',
      );

      expect(result?.invoice.status).toBe(InvoiceStatus.PAID);
      expect(invoice.save).toHaveBeenCalledWith({ session: transaction });
      expect(paymentModel.findOneAndUpdate).toHaveBeenCalledWith(
        { providerRef: 'cs_1' },
        expect.anything(),
        expect.objectContaining({ session: transaction }),
      );
      expect(projects.increaseBudgetSpent).toHaveBeenCalledWith(
        'proj1',
        1000,
        transaction,
      );
      expect(auditLog.record).toHaveBeenCalledWith(
        expect.objectContaining({ actor: 'creator1', action: 'invoice.paid' }),
      );
    });

    it.each([
      [InvoiceStatus.VOID, 'USD', 1000, 'void'],
      [InvoiceStatus.PAID, 'USD', 1000, 'duplicate'],
      [InvoiceStatus.SENT, 'JPY', 1000, 'amount_mismatch'],
      [InvoiceStatus.SENT, 'USD', 1001, 'amount_mismatch'],
    ])(
      'flags a charge requiring review for %s',
      async (status, currency, amount, reason) => {
        mockInvoice(makeInvoiceDoc({ status }));
        const result = await service.settleStripePayment(
          INVOICE_ID,
          'cs_1',
          amount,
          currency,
        );
        expect(result?.reason).toBe(reason);
        expect(result?.payment.needsRefund).toBe(true);
        expect(projects.increaseBudgetSpent).not.toHaveBeenCalled();
      },
    );

    it('applies a delivered session only once', async () => {
      mockInvoice(makeInvoiceDoc());
      const first = await service.settleStripePayment(
        INVOICE_ID,
        'cs_1',
        1000,
        'USD',
      );
      paymentModel.findOne.mockReturnValue({
        session: jest.fn().mockResolvedValue(first?.payment),
      });

      await expect(
        service.settleStripePayment(INVOICE_ID, 'cs_1', 1000, 'USD'),
      ).resolves.toBeUndefined();
      expect(projects.increaseBudgetSpent).toHaveBeenCalledTimes(1);
    });

    it('leaves legacy successful payments with an uncertain settlement for reconciliation', async () => {
      paymentModel.findOne.mockReturnValue({
        session: jest
          .fn()
          .mockResolvedValue({ status: PaymentStatus.SUCCEEDED }),
      });
      await expect(
        service.settleStripePayment(INVOICE_ID, 'cs_legacy', 1000, 'USD'),
      ).resolves.toBeUndefined();
      expect(projects.increaseBudgetSpent).not.toHaveBeenCalled();
      expect(paymentModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('settles decimal balances without leaving a rounding remainder', async () => {
      ledger.push(0.1);
      const invoice = makeInvoiceDoc({ total: 0.3 });
      mockInvoice(invoice);

      await service.settleStripePayment(INVOICE_ID, 'cs_1', 0.2, 'USD');
      expect(invoice.status).toBe(InvoiceStatus.PAID);
    });
  });

  describe('getBalanceDue', () => {
    it('is the total minus every succeeded payment, never negative', async () => {
      ledger.push(250);
      model.findById.mockReturnValue({
        select: jest.fn().mockResolvedValue({ total: 1000, currency: 'USD' }),
      });
      await expect(service.getBalanceDue(INVOICE_ID)).resolves.toBe(750);

      ledger.push(2000);
      await expect(service.getBalanceDue(INVOICE_ID)).resolves.toBe(0);
    });
  });

  describe('findForPortalUser scoping', () => {
    function stubFind() {
      const chain = {
        sort: jest.fn().mockReturnThis(),
        populate: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue([]),
      };
      model.find.mockReturnValue(chain);
    }

    it('never gives a non-admin, non-client role (e.g. EDITOR) the unfiltered list', async () => {
      stubFind();
      (projects as any).findVisibleProjectIds = jest
        .fn()
        .mockResolvedValue(['p1']);

      await service.findForPortalUser({ _id: 'u1', role: 'editor' as any });

      expect(model.find).toHaveBeenCalledWith({ project: { $in: ['p1'] } });
    });

    it('gives an admin every invoice', async () => {
      stubFind();
      await service.findForPortalUser({ _id: 'u1', role: 'admin' as any });
      expect(model.find).toHaveBeenCalledWith({});
    });

    it('scopes client billing to their organization, current project membership and issued invoices', async () => {
      stubFind();
      await service.findForPortalUser({
        _id: 'u1',
        role: Role.USER,
        organization: 'org1',
      });
      expect(model.find).toHaveBeenCalledWith({
        organization: 'org1',
        project: { $in: ['proj1'] },
        status: { $ne: InvoiceStatus.DRAFT },
        voidedBeforeIssue: { $ne: true },
      });
    });

    it('refuses a mismatched project before assigning a number', async () => {
      projects.findAccessSubject.mockResolvedValue({ organization: 'org2' });
      await expect(service.create(newInvoice(), 'admin1')).rejects.toThrow(
        'belongs to the invoice organization',
      );
      expect(counters.next).not.toHaveBeenCalled();
      expect(model.create).not.toHaveBeenCalled();
    });

    it.each([
      { status: InvoiceStatus.DRAFT },
      { status: InvoiceStatus.VOID, voidedBeforeIssue: true },
      { organization: 'another-org' },
    ])('denies client detail and PDF access for %j', async (overrides) => {
      mockInvoice(makeInvoiceDoc(overrides));
      const client = {
        _id: 'u1',
        role: Role.USER,
        organization: 'org1',
        orgRole: OrgRole.CLIENT_ADMIN,
      };
      await expect(
        service.findOneForPortalUser(INVOICE_ID, client),
      ).rejects.toThrow('Invoice not found');
      await expect(service.renderPdf(INVOICE_ID, client)).rejects.toThrow(
        'Invoice not found',
      );
    });

    it('keeps viewer PDFs free of payment links even when an admin can print them', async () => {
      const doc = makeInvoiceDoc({
        issueDate: new Date('2026-01-01'),
        dueDate: new Date('2026-01-15'),
        paymentMethods: [PaymentMethod.CARD],
      });
      doc.populate = jest.fn().mockResolvedValue(doc);
      mockInvoice(doc);
      settings.get.mockResolvedValue({
        companyName: 'Weblaud',
        companyEmail: 'billing@example.com',
        closingLine: '',
      });
      const payUrl = jest
        .spyOn(service, 'paymentPageUrl')
        .mockResolvedValue('https://weblaud.example/pay');
      const { stream } = await service.renderPdf(INVOICE_ID, {
        _id: 'u1',
        role: Role.USER,
        organization: 'org1',
      });
      stream.resume();
      expect(payUrl).not.toHaveBeenCalled();
      const payable = await service.renderPdf(INVOICE_ID, {
        _id: 'u2',
        role: Role.USER,
        orgRole: OrgRole.CLIENT_ADMIN,
        organization: 'org1',
      });
      payable.stream.resume();
      expect(payUrl).toHaveBeenCalledWith(INVOICE_ID);
    });
  });
});
