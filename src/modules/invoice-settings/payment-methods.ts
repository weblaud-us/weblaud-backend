import {
  hasCurrencyPrecision,
  moneyScale,
  stripeMinorAmount,
} from '../invoice/invoice-money';

/** Ways to pay an invoice. Which ones an invoice offers is ticked in the dashboard. */
export enum PaymentMethod {
  BANK = 'bank',
  CARD = 'card',
  WISE = 'wise',
  PAYPAL = 'paypal',
  /** One extra link of the admin's own, e.g. Payoneer. */
  OTHER = 'other',
}

export const ALL_PAYMENT_METHODS = Object.values(PaymentMethod);

/** What the functions below need from InvoiceSettings. */
export interface PaymentSettings {
  paymentCurrency: string;
  accountNumber: string;
  accountHolder?: string;
  routingNumber?: string;
  swiftBic?: string;
  wiseLink: string;
  paypalLink: string;
  otherName: string;
  otherLink: string;
  defaultPaymentMethods: PaymentMethod[];
}

export interface PayLink {
  method: PaymentMethod;
  label: string;
  url: string;
}

export interface PaymentOptions {
  /** Whether to print the bank account. */
  bank: boolean;
  /** One button each, in the order they are shown. */
  links: PayLink[];
}

/** https only, with "https://" added if it was left off. Null if it isn't a usable link. */
export function normalizeHttpsLink(input: string): URL | null {
  const text = input.trim();
  try {
    const url = new URL(
      /^[a-z][a-z\d+.-]*:/i.test(text) ? text : `https://${text}`,
    );
    const isPlain = !url.username && !url.password && !url.port;
    return url.protocol === 'https:' && isPlain && url.hostname.includes('.')
      ? url
      : null;
  } catch {
    return null;
  }
}

/**
 * The permanent Wise link, reduced to its base: https://wise.com/pay/business/NAME
 * (or /pay/me/NAME for a personal account). A link to a single payment request
 * is refused: it has one fixed amount and expires, so it can't go on every
 * invoice. The host is checked so a typo can't send a client's money elsewhere.
 */
export function normalizeWiseLink(input: string): string | null {
  const url = normalizeHttpsLink(input);
  if (!url || !/^(www\.)?wise\.com$/i.test(url.hostname)) return null;
  const match = /^\/pay\/(business|me)\/([\w.-]+)\/?$/i.exec(url.pathname);
  return match
    ? `https://wise.com/pay/${match[1].toLowerCase()}/${match[2]}`
    : null;
}

/** A PayPal.Me link, from any of the forms PayPal shows it in, as https://paypal.me/NAME. */
export function normalizePaypalLink(input: string): string | null {
  const url = normalizeHttpsLink(input);
  if (!url) return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  const match =
    host === 'paypal.me'
      ? /^\/([a-z\d]+)\/?$/i.exec(url.pathname)
      : host === 'paypal.com'
        ? /^\/paypalme\/([a-z\d]+)\/?$/i.exec(url.pathname)
        : null;
  return match ? `https://paypal.me/${match[1]}` : null;
}

/**
 * Currencies PayPal can take from any country
 * (https://developer.paypal.com/api/codes/currency). BRL, CNY and MYR are left
 * out: they only work between accounts in that country.
 */
export const PAYPAL_CURRENCIES = new Set(
  'AUD CAD CHF CZK DKK EUR GBP HKD HUF ILS JPY MXN NOK NZD PHP PLN SEK SGD THB TWD USD'.split(
    ' ',
  ),
);
const PAYPAL_NO_DECIMALS = new Set(['HUF', 'JPY', 'TWD']);

/** "1944" or "1944.50": no thousands separators, no trailing ".00". */
const plainAmount = (amount: number, currency: string) =>
  Number.isInteger(amount)
    ? String(amount)
    : amount.toFixed(Math.log10(moneyScale(currency)));

function wiseUrl(link: string, amount: number, currency: string, ref: string) {
  // Wise fills these in where it supports it. The invoice prints the amount
  // and the reference as well, so nothing depends on that.
  const query = new URLSearchParams({
    amount: plainAmount(amount, currency),
    currency,
    description: ref,
  });
  return `${link}?${query.toString()}`;
}

function paypalUrl(link: string, amount: number, currency: string) {
  if (!PAYPAL_CURRENCIES.has(currency)) return null;
  if (PAYPAL_NO_DECIMALS.has(currency) && !Number.isInteger(amount))
    return null;
  return `${link}/${plainAmount(amount, currency)}${currency}`;
}

/** The methods that are set up at all, so the dashboard can grey out the rest. */
export function configuredMethods(
  settings: PaymentSettings,
  cardReady: boolean,
): PaymentMethod[] {
  const ready: Record<PaymentMethod, boolean> = {
    [PaymentMethod.BANK]: Boolean(
      settings.accountNumber?.trim() &&
      settings.accountHolder?.trim() &&
      (settings.routingNumber?.trim() || settings.swiftBic?.trim()),
    ),
    [PaymentMethod.CARD]: cardReady,
    [PaymentMethod.WISE]: Boolean(settings.wiseLink),
    [PaymentMethod.PAYPAL]: Boolean(settings.paypalLink),
    [PaymentMethod.OTHER]: Boolean(settings.otherName && settings.otherLink),
  };
  return ALL_PAYMENT_METHODS.filter((method) => ready[method]);
}

/** The methods ticked on an invoice. One made before there was a choice uses the defaults. */
export function tickedMethods(
  invoice: { paymentMethods?: PaymentMethod[] | null },
  settings: Pick<PaymentSettings, 'defaultPaymentMethods'>,
): PaymentMethod[] {
  return invoice.paymentMethods ?? settings.defaultPaymentMethods;
}

/**
 * What an invoice offers: ticked, set up, and able to take this currency.
 * `cardUrl` is where the card button goes; leave it out when cards can't be
 * taken.
 */
export function paymentOptions(params: {
  invoice: {
    number: string;
    currency: string;
    total?: number;
    paymentMethods?: PaymentMethod[] | null;
  };
  settings: PaymentSettings;
  balance: number;
  cardUrl?: string;
}): PaymentOptions {
  const { invoice, settings, balance, cardUrl } = params;
  const currency = invoice.currency.toUpperCase();
  if (
    invoice.total !== undefined &&
    !hasCurrencyPrecision(invoice.total, currency)
  )
    return { bank: false, links: [] };
  const ticked = new Set(tickedMethods(invoice, settings));
  const configured = new Set(configuredMethods(settings, Boolean(cardUrl)));
  const offers = (method: PaymentMethod) =>
    balance > 0 && ticked.has(method) && configured.has(method);

  const links: PayLink[] = [];
  const add = (method: PaymentMethod, label: string, url?: string | null) => {
    if (offers(method) && url) links.push({ method, label, url });
  };
  add(
    PaymentMethod.CARD,
    'Pay by card',
    stripeMinorAmount(balance, currency) === undefined ? undefined : cardUrl,
  );
  add(
    PaymentMethod.WISE,
    'Pay with Wise',
    wiseUrl(settings.wiseLink, balance, currency, invoice.number),
  );
  add(
    PaymentMethod.PAYPAL,
    'Pay with PayPal',
    paypalUrl(settings.paypalLink, balance, currency),
  );
  add(
    PaymentMethod.OTHER,
    `Pay with ${settings.otherName}`,
    settings.otherLink,
  );

  return {
    bank:
      offers(PaymentMethod.BANK) &&
      settings.paymentCurrency.toUpperCase() === currency,
    links,
  };
}
