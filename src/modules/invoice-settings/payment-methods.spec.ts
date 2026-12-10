import {
  ALL_PAYMENT_METHODS,
  configuredMethods,
  normalizeHttpsLink,
  normalizePaypalLink,
  normalizeWiseLink,
  PaymentMethod,
  paymentOptions,
  PaymentSettings,
} from './payment-methods';

const settings: PaymentSettings = {
  paymentCurrency: 'USD',
  accountNumber: '111122223333',
  accountHolder: 'Example LLC',
  routingNumber: '123456789',
  wiseLink: 'https://wise.com/pay/business/example',
  paypalLink: 'https://paypal.me/example',
  otherName: 'Payoneer',
  otherLink: 'https://example.com/pay',
  defaultPaymentMethods: ALL_PAYMENT_METHODS,
};
const CARD_URL = 'https://weblaud.com/portal/pay/id/token';

const options = (
  overrides: {
    currency?: string;
    paymentMethods?: PaymentMethod[];
    settings?: Partial<PaymentSettings>;
    balance?: number;
    cardUrl?: string | null;
  } = {},
) =>
  paymentOptions({
    invoice: {
      number: 'WL-SN-003',
      currency: overrides.currency ?? 'USD',
      paymentMethods: overrides.paymentMethods,
    },
    settings: { ...settings, ...overrides.settings },
    balance: overrides.balance ?? 1944,
    cardUrl:
      overrides.cardUrl === null ? undefined : (overrides.cardUrl ?? CARD_URL),
  });
const urlOf = (method: PaymentMethod, result = options()) =>
  result.links.find((link) => link.method === method)?.url;

describe('payment link checks', () => {
  it.each([
    ['https://wise.com/pay/business/weblaud', 'business/weblaud'],
    ['wise.com/pay/business/weblaud/', 'business/weblaud'],
    ['https://www.wise.com/pay/me/shoaiba12?utm_source=x', 'me/shoaiba12'],
  ])('accepts the Wise link %s', (input, path) => {
    expect(normalizeWiseLink(input)).toBe(`https://wise.com/pay/${path}`);
  });

  it.each([
    'https://wise.com/pay/r/AbC123', // one payment request: fixed amount, expires
    'https://wise.com.evil.example/pay/business/weblaud',
    'https://wise.com@evil.example/pay/business/weblaud',
    'https://wlse.com/pay/business/weblaud',
    'http://wise.com/pay/business/weblaud',
    'javascript:alert(1)//wise.com/pay/business/x',
    'weblaud',
  ])('refuses the Wise link %s', (input) => {
    expect(normalizeWiseLink(input)).toBeNull();
  });

  it.each([
    'https://paypal.me/Weblaud',
    'paypal.me/Weblaud/',
    'https://www.paypal.me/Weblaud',
    'https://www.paypal.com/paypalme/Weblaud',
  ])('accepts the PayPal link %s', (input) => {
    expect(normalizePaypalLink(input)).toBe('https://paypal.me/Weblaud');
  });

  it.each([
    'https://paypal.me/Weblaud/50USD', // a fixed amount would end up on every invoice
    'https://paypal.com/signin',
    'https://paypal.me.evil.example/Weblaud',
    'https://paypai.me/Weblaud',
    'weblaud@example.com',
  ])('refuses the PayPal link %s', (input) => {
    expect(normalizePaypalLink(input)).toBeNull();
  });

  it('takes only https for a link of your own', () => {
    expect(normalizeHttpsLink('example.com/pay')?.toString()).toBe(
      'https://example.com/pay',
    );
    expect(normalizeHttpsLink('http://example.com')).toBeNull();
    expect(normalizeHttpsLink('javascript:alert(1)')).toBeNull();
    expect(normalizeHttpsLink('data:text/html,x')).toBeNull();
  });
});

describe('paymentOptions', () => {
  it('offers every ticked method, with the amount and number filled in', () => {
    const result = options();
    expect(result.bank).toBe(true);
    expect(result.links).toEqual([
      { method: 'card', label: 'Pay by card', url: CARD_URL },
      {
        method: 'wise',
        label: 'Pay with Wise',
        url: 'https://wise.com/pay/business/example?amount=1944&currency=USD&description=WL-SN-003',
      },
      {
        method: 'paypal',
        label: 'Pay with PayPal',
        url: 'https://paypal.me/example/1944USD',
      },
      {
        method: 'other',
        label: 'Pay with Payoneer',
        url: 'https://example.com/pay',
      },
    ]);
  });

  it('shows only what is ticked', () => {
    const result = options({ paymentMethods: [PaymentMethod.WISE] });
    expect(result.bank).toBe(false);
    expect(result.links.map((link) => link.method)).toEqual(['wise']);
  });

  it('tells "none ticked" apart from "never chosen"', () => {
    expect(options({ paymentMethods: [] })).toEqual({ bank: false, links: [] });
    expect(
      options({ settings: { defaultPaymentMethods: [PaymentMethod.PAYPAL] } })
        .links,
    ).toHaveLength(1);
  });

  it('never shows a ticked method that is not set up', () => {
    const result = options({
      cardUrl: null,
      settings: {
        accountNumber: '',
        wiseLink: '',
        paypalLink: '',
        otherName: '',
        otherLink: '',
      },
    });
    expect(result).toEqual({ bank: false, links: [] });
  });

  it('keeps cents', () => {
    const result = options({ balance: 1043.9 });
    expect(urlOf(PaymentMethod.WISE, result)).toContain('amount=1043.90&');
    expect(urlOf(PaymentMethod.PAYPAL, result)).toMatch(/\/1043\.90USD$/);
  });

  it('leaves out a method that cannot take the currency', () => {
    const euro = options({ currency: 'eur' });
    expect(euro.bank).toBe(false); // the saved account is in USD
    expect(urlOf(PaymentMethod.PAYPAL, euro)).toMatch(/\/1944EUR$/);

    expect(urlOf(PaymentMethod.PAYPAL, options({ currency: 'BDT' }))).toBe(
      undefined,
    );
    // PayPal rejects decimals in yen, so a link with them would be a dead end.
    expect(
      urlOf(PaymentMethod.PAYPAL, options({ currency: 'JPY', balance: 10.5 })),
    ).toBe(undefined);
  });

  it('offers nothing when nothing is owed', () => {
    expect(options({ balance: 0 })).toEqual({ bank: false, links: [] });
  });
});

describe('configuredMethods', () => {
  it('lists what is set up, for the dashboard to grey out the rest', () => {
    expect(configuredMethods(settings, true)).toEqual(ALL_PAYMENT_METHODS);
    expect(
      configuredMethods({ ...settings, wiseLink: '', otherLink: '' }, false),
    ).toEqual(['bank', 'paypal']);
  });
});
