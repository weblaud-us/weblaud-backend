const currencies = new Set(Intl.supportedValuesOf('currency'));
const scales = new Map<string, number>();

export function isInvoiceCurrency(currency: string): boolean {
  return currencies.has(currency.toUpperCase());
}

export function moneyScale(currency: string): number {
  const code = currency.toUpperCase();
  const cached = scales.get(code);
  if (cached !== undefined) return cached;
  const digits = isInvoiceCurrency(code)
    ? (new Intl.NumberFormat('en', {
        style: 'currency',
        currency: code,
      }).resolvedOptions().maximumFractionDigits ?? 2)
    : 2;
  const scale = 10 ** digits;
  scales.set(code, scale);
  return scale;
}

export function toMinor(amount: number, currency: string): number {
  const scaled = amount * moneyScale(currency);
  return Math.round(scaled + Math.abs(scaled) * Number.EPSILON);
}

export function balanceOf(
  total: number,
  paid: number,
  currency: string,
): number {
  return (
    Math.max(0, toMinor(total, currency) - toMinor(paid, currency)) /
    moneyScale(currency)
  );
}

export function hasCurrencyPrecision(
  amount: number,
  currency: string,
): boolean {
  return (
    isInvoiceCurrency(currency) &&
    Math.abs(amount - toMinor(amount, currency) / moneyScale(currency)) <= 1e-8
  );
}

// https://docs.stripe.com/currencies#presentment-currencies
export const stripeCurrencies = new Set(
  (
    'AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BIF BMD BND BOB BRL BSD BWP BYN BZD CAD CDF CHF CLP CNY COP ' +
    'CRC CVE CZK DJF DKK DOP DZD EGP ETB EUR FJD FKP GBP GEL GIP GMD GNF GTQ GYD HKD HNL HTG HUF IDR ILS INR ISK ' +
    'JMD JPY KES KGS KHR KMF KRW KYD KZT LAK LBP LKR LRD LSL MAD MDL MGA MKD MMK MNT MOP MUR MVR MWK MXN MYR MZN ' +
    'NAD NGN NIO NOK NPR NZD PAB PEN PGK PHP PKR PLN PYG QAR RON RSD RUB RWF SAR SBD SCR SEK SGD SHP SLE SOS SRD ' +
    'STD SZL THB TJS TOP TRY TTD TWD TZS UAH UGX USD UYU UZS VND VUV WST XAF XCD XCG XOF XPF YER ZAR ZMW'
  ).split(' '),
);

// Stripe's presentment rules differ from ISO precision for these currencies.
const stripeWholeUnits = new Set(
  'BIF CLP DJF GNF JPY KMF KRW MGA PYG RWF VND VUV XAF XOF XPF'.split(' '),
);
const stripeWholeWithTwoDigits = new Set(['ISK', 'UGX']);

export function stripeScale(currency: string): number {
  return stripeWholeUnits.has(currency.toUpperCase()) ? 1 : 100;
}

export function stripeMinorAmount(
  amount: number,
  currency: string,
): number | undefined {
  const code = currency.toUpperCase();
  if (!stripeCurrencies.has(code) || !isInvoiceCurrency(code)) return undefined;
  if (
    (stripeWholeUnits.has(code) || stripeWholeWithTwoDigits.has(code)) &&
    !Number.isInteger(amount)
  )
    return undefined;
  const minor = Math.round(amount * stripeScale(code));
  if (
    !Number.isSafeInteger(minor) ||
    minor <= 0 ||
    Math.abs(minor / stripeScale(code) - amount) > 1e-8
  )
    return undefined;
  return minor;
}
