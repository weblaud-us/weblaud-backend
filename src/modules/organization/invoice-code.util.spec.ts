import { deriveInvoiceCode } from './invoice-code.util';

describe('deriveInvoiceCode', () => {
  it.each([
    ['SiteNorm', 'SN'],
    ['Acme Building Co', 'ABC'],
    ['Smith & Sons', 'SS'],
    ['Weblaud', 'WEB'],
    ['IBM', 'IBM'],
    ['Élan Vital', 'EV'],
    ['3M', '3M'],
    ['株式会社', 'CL'],
  ])('%s → %s', (name, code) => {
    expect(deriveInvoiceCode(name)).toBe(code);
  });
});
