import {
  balanceOf,
  isInvoiceCurrency,
  stripeMinorAmount,
  stripeScale,
  toMinor,
} from './invoice-money';

describe('invoice money', () => {
  it('rounds line totals and calculates the balance in invoice currency units', () => {
    expect(toMinor(0.5 * 0.03, 'USD')).toBe(2);
    expect(balanceOf(0.3, 0.1 + 0.2, 'USD')).toBe(0);
    expect(balanceOf(500, 100, 'JPY')).toBe(400);
    expect(isInvoiceCurrency('not-money')).toBe(false);
  });

  it('encodes Stripe presentment amounts including its whole-unit exceptions', () => {
    expect(stripeMinorAmount(500, 'JPY')).toBe(500);
    expect(stripeMinorAmount(5, 'USD')).toBe(500);
    expect(stripeMinorAmount(5, 'ISK')).toBe(500);
    expect(stripeMinorAmount(5.25, 'ISK')).toBeUndefined();
    expect(stripeScale('UGX')).toBe(100);
    expect(stripeMinorAmount(5.5, 'JPY')).toBeUndefined();
  });
});
