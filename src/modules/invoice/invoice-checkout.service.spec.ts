import { ConfigService } from '@nestjs/config';
import { InvoiceCheckoutService } from './invoice-checkout.service';
import {
  InvoiceCheckoutAttempt,
  InvoiceDocument,
} from './schemas/invoice.schema';
import { PaymentStatus } from '../payment/schemas/payment.schema';

describe('InvoiceCheckoutService', () => {
  const id = '507f1f77bcf86cd799439011';
  const charge = {
    amount: 500,
    currency: 'JPY',
    returnUrl: 'https://weblaud.example/pay',
    description: 'Invoice 1',
  };
  const session = {
    id: 'cs_1',
    status: 'open',
    url: 'https://stripe.example/pay',
  };
  let service: InvoiceCheckoutService;
  let attempt: InvoiceCheckoutAttempt | undefined;
  let locked: boolean;
  const invoices = { findOneAndUpdate: jest.fn(), updateOne: jest.fn() };
  const payments = {
    find: jest.fn(),
    findOne: jest.fn(),
    updateOne: jest.fn(),
  };
  const stripe = {
    checkout: {
      sessions: { create: jest.fn(), retrieve: jest.fn(), expire: jest.fn() },
    },
  };

  beforeEach(() => {
    jest.resetAllMocks();
    attempt = undefined;
    locked = false;
    invoices.findOneAndUpdate.mockImplementation((_filter, { $set }) => ({
      select: async () => {
        if (locked) return null;
        locked = true;
        return {
          _id: id,
          billingLock: $set.billingLock,
          checkoutAttempt: attempt,
        };
      },
    }));
    invoices.updateOne.mockImplementation(async (_filter, update) => {
      if (update.$unset?.billingLock) locked = false;
      if (update.$unset?.checkoutAttempt) attempt = undefined;
      if (update.$set?.checkoutAttempt) attempt = update.$set.checkoutAttempt;
      return { matchedCount: 1 };
    });
    payments.find.mockResolvedValue([]);
    payments.findOne.mockResolvedValue({ status: PaymentStatus.PENDING });
    stripe.checkout.sessions.create.mockResolvedValue(session);
    stripe.checkout.sessions.retrieve.mockResolvedValue(session);
    service = new InvoiceCheckoutService(
      invoices as never,
      payments as never,
      new ConfigService(),
    );
    Object.defineProperty(service, 'stripe', { value: stripe });
  });

  const open = () =>
    service.withLock(id, (invoice: InvoiceDocument) =>
      service.open(invoice, charge),
    );

  it('uses one session across simultaneous requests and reuses an open checkout', async () => {
    const results = await Promise.allSettled([open(), open()]);
    expect(results.map((result) => result.status)).toEqual([
      'fulfilled',
      'rejected',
    ]);
    await expect(open()).resolves.toEqual({ url: session.url });
    expect(stripe.checkout.sessions.create).toHaveBeenCalledTimes(1);
    expect(stripe.checkout.sessions.create).toHaveBeenCalledWith(
      expect.objectContaining({
        line_items: [
          expect.objectContaining({
            price_data: expect.objectContaining({
              unit_amount: 500,
              currency: 'jpy',
            }),
          }),
        ],
      }),
      { idempotencyKey: expect.any(String) },
    );
  });

  it('replays the same reservation after an uncertain provider result', async () => {
    stripe.checkout.sessions.create.mockRejectedValueOnce(new Error('timeout'));
    await expect(open()).rejects.toThrow('timeout');
    expect(attempt?.providerRef).toBeUndefined();
    await expect(open()).resolves.toEqual({ url: session.url });
    const [first, retry] = stripe.checkout.sessions.create.mock.calls;
    expect(retry).toEqual(first);
  });

  it('expires an active session before a staff change can proceed', async () => {
    await open();
    payments.find.mockResolvedValue([{ providerRef: session.id }]);
    await service.withLock(id, (invoice) => service.close(invoice));
    expect(stripe.checkout.sessions.expire).toHaveBeenCalledWith(session.id);
    expect(attempt).toBeUndefined();
  });

  it('keeps a completed checkout pending until the webhook settles it', async () => {
    await open();
    stripe.checkout.sessions.retrieve.mockResolvedValue({
      ...session,
      status: 'complete',
    });
    await expect(open()).rejects.toThrow('being confirmed');
    expect(stripe.checkout.sessions.create).toHaveBeenCalledTimes(1);
  });
});
