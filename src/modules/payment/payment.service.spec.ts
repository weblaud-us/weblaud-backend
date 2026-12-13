import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type Stripe from 'stripe';
import { PaymentService } from './payment.service';
import { PaymentStatus } from './schemas/payment.schema';
import { InvoiceStatus } from 'src/modules/invoice/schemas/invoice.schema';
import { Role } from 'src/common/enum/user.role.enum';
import { OrgRole } from 'src/common/enum/org-role.enum';

const INVOICE_ID = '507f1f77bcf86cd799439011';
const PROJECT_ID = '507f1f77bcf86cd799439022';

function paymentDoc(overrides: Record<string, unknown> = {}) {
  return {
    id: 'pay1',
    amount: 1000,
    currency: 'USD',
    needsRefund: false,
    status: PaymentStatus.PENDING as PaymentStatus,
    settledAt: undefined as Date | undefined,
    save: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

function sessionEvent(
  type: string,
  session: Partial<Stripe.Checkout.Session>,
): Stripe.Event {
  return {
    type,
    data: {
      object: {
        id: 'cs_1',
        amount_total: 100000,
        currency: 'usd',
        payment_status: 'paid',
        payment_intent: 'pi_1',
        metadata: { invoiceId: INVOICE_ID },
        ...session,
      },
    },
  } as unknown as Stripe.Event;
}

describe('PaymentService', () => {
  const actor = {
    _id: 'user1',
    role: Role.USER,
    orgRole: OrgRole.CLIENT_ADMIN,
  };
  const returnUrl = 'https://weblaud.com/portal/pay/invoice/token';
  const openInvoice = {
    status: InvoiceStatus.PARTIALLY_PAID,
    total: 1000,
    currency: 'USD',
    number: 'INV-2026-00001',
    project: PROJECT_ID,
  };
  let service: PaymentService;
  const model = { updateOne: jest.fn() };
  const invoices = {
    settleStripePayment: jest.fn(),
    findPayableRaw: jest.fn(),
    findByPayToken: jest.fn(),
    acceptsCard: jest.fn(),
    getBalanceDue: jest.fn(),
    findOne: jest.fn(),
    paymentPageUrl: jest.fn(),
    getPaymentOptions: jest.fn(),
  };
  const checkout = { withLock: jest.fn(), open: jest.fn(), status: jest.fn() };
  const auditLog = { record: jest.fn() };
  const notifier = { notifyNew: jest.fn() };

  beforeEach(() => {
    jest.resetAllMocks();
    invoices.findPayableRaw.mockResolvedValue(openInvoice);
    invoices.findByPayToken.mockResolvedValue(openInvoice);
    invoices.findOne.mockResolvedValue({ ...openInvoice, createdBy: 'admin1' });
    invoices.acceptsCard.mockResolvedValue(true);
    invoices.getBalanceDue.mockResolvedValue(400);
    invoices.paymentPageUrl.mockResolvedValue(returnUrl);
    invoices.getPaymentOptions.mockResolvedValue({
      bank: false,
      links: [{ method: 'card' }],
    });
    checkout.withLock.mockImplementation((_id, work) => work(openInvoice));
    checkout.open.mockResolvedValue({ url: 'https://stripe.example/checkout' });
    const config = new ConfigService({
      stripe: { secretKey: 'sk_test_dummy', webhookSecret: 'whsec_dummy' },
    });
    service = new PaymentService(
      model as never,
      invoices as never,
      config,
      auditLog as never,
      notifier as never,
      checkout as never,
    );
  });

  it.each([
    'checkout.session.completed',
    'checkout.session.async_payment_succeeded',
  ])('settles %s using the reported currency', async (type) => {
    await service.handleEvent(
      sessionEvent(type, { currency: 'jpy', amount_total: 500 }),
    );
    expect(invoices.settleStripePayment).toHaveBeenCalledWith(
      INVOICE_ID,
      'cs_1',
      500,
      'JPY',
    );
  });

  it('waits for delayed settlement before applying an unpaid completion', async () => {
    await service.handleEvent(
      sessionEvent('checkout.session.completed', { payment_status: 'unpaid' }),
    );
    expect(invoices.settleStripePayment).not.toHaveBeenCalled();
  });

  it.each([
    'checkout.session.expired',
    'checkout.session.async_payment_failed',
  ])('marks a pending attempt as failed for %s', async (type) => {
    await service.handleEvent(sessionEvent(type, {}));
    expect(model.updateOne).toHaveBeenCalledWith(
      { providerRef: 'cs_1', status: PaymentStatus.PENDING },
      { status: PaymentStatus.FAILED },
    );
  });

  it.each(['duplicate', 'void', 'amount_mismatch'])(
    'alerts staff to reconcile a %s charge',
    async (reason) => {
      invoices.settleStripePayment.mockResolvedValue({
        reason,
        payment: paymentDoc({ needsRefund: true }),
      });
      await service.handleEvent(sessionEvent('checkout.session.completed', {}));
      expect(auditLog.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'payment.needs_refund' }),
      );
      expect(notifier.notifyNew).toHaveBeenCalledTimes(1);
    },
  );

  it('propagates a settlement failure so Stripe can retry', async () => {
    invoices.settleStripePayment.mockRejectedValue(new Error('db down'));
    await expect(
      service.handleEvent(sessionEvent('checkout.session.completed', {})),
    ).rejects.toThrow('db down');
  });

  it('shares checkout coordination and the return page between signed-in and guest payers', async () => {
    await service.createCheckoutSession(INVOICE_ID, actor);
    await service.createPublicCheckoutSession(INVOICE_ID, 'token');
    expect(checkout.withLock).toHaveBeenCalledTimes(2);
    const charge = {
      amount: 40000,
      currency: 'USD',
      returnUrl,
      description: expect.stringContaining('remaining balance'),
    };
    expect(checkout.open).toHaveBeenNthCalledWith(1, openInvoice, charge);
    expect(checkout.open).toHaveBeenNthCalledWith(2, openInvoice, charge);
  });

  it('refuses a signed-in viewer before touching checkout state', async () => {
    await expect(
      service.createCheckoutSession(INVOICE_ID, {
        _id: actor._id,
        role: Role.USER,
      }),
    ).rejects.toThrow('Only a client admin');
    expect(checkout.withLock).not.toHaveBeenCalled();
  });

  it.each([InvoiceStatus.DRAFT, InvoiceStatus.VOID, InvoiceStatus.PAID])(
    'will not create a checkout for %s invoices',
    async (status) => {
      invoices.findByPayToken.mockResolvedValue({ ...openInvoice, status });
      await expect(
        service.createPublicCheckoutSession(INVOICE_ID, 'token'),
      ).rejects.toThrow(BadRequestException);
      expect(checkout.open).not.toHaveBeenCalled();
    },
  );

  it('refuses an unavailable card method or balance', async () => {
    invoices.acceptsCard.mockResolvedValue(false);
    await expect(
      service.createCheckoutSession(INVOICE_ID, actor),
    ).rejects.toThrow('Card payment is unavailable');
    invoices.acceptsCard.mockResolvedValue(true);
    invoices.getBalanceDue.mockResolvedValue(0);
    await expect(
      service.createCheckoutSession(INVOICE_ID, actor),
    ).rejects.toThrow('Card payment is unavailable');
    expect(checkout.open).not.toHaveBeenCalled();
  });

  it('uses the live balance and hides alternate links while a payment is pending', async () => {
    invoices.getPaymentOptions.mockResolvedValue({
      links: [
        { method: 'card' },
        { method: 'wise', url: 'https://wise.com/pay/me/company' },
      ],
    });
    checkout.status.mockResolvedValue('pending');
    await expect(
      service.findPublicInvoice(INVOICE_ID, 'token'),
    ).resolves.toEqual({
      number: openInvoice.number,
      currency: 'USD',
      amountDue: 400,
      state: 'open',
      cardAvailable: true,
      checkout: 'pending',
      links: [],
    });
    expect(invoices.getPaymentOptions).toHaveBeenCalledWith(
      openInvoice,
      400,
      'checkout',
    );
  });
});
