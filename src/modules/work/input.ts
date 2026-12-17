import { BadRequestException, ConflictException } from '@nestjs/common';
import { month, day, Salary } from './calendar';
export function bad(message: string): never {
  throw new BadRequestException(message);
}
export function conflict(
  message = 'This changed. Refresh and review it again.',
): never {
  throw new ConflictException(message);
}
export function fields(raw: unknown, allowed: string) {
  if (
    !raw ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    Object.keys(raw).some((k) => !allowed.split(' ').includes(k))
  )
    bad('Unexpected fields.');
  return raw as Record<string, unknown>;
}
export function str(v: unknown, max: number, optional = false) {
  if (optional && v === undefined) return '';
  if (
    typeof v !== 'string' ||
    (!optional && !v.trim()) ||
    v.trim().length > max
  )
    bad('Check the text and its length.');
  return v.trim();
}
export function int(v: unknown, min = 0, max = Number.MAX_SAFE_INTEGER) {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min || v > max)
    bad('Enter a whole number in range.');
  return v;
}
export function revision(v: unknown) {
  if (typeof v === 'string' && /^\d+$/.test(v)) return int(Number(v));
  return int(v);
}
export function flag(v: unknown) {
  if (v !== undefined && typeof v !== 'boolean') bad('Expected a boolean.');
  return v === true;
}
export function moneyRate(v: unknown) {
  if (
    typeof v !== 'number' ||
    !Number.isFinite(v) ||
    v < 1 ||
    v > 10000 ||
    Number(v.toFixed(4)) !== v
  )
    bad('Choose a valid BDT per USD exchange rate.');
  return v;
}
export function employment(raw: unknown) {
  const b = fields(
    raw,
    'revision startDate endDate firstPayrollMonth terms preview',
  );
  const startDate = day(b.startDate),
    endDate = b.endDate === null ? null : day(b.endDate),
    firstPayrollMonth = month(b.firstPayrollMonth);
  if (
    (endDate && endDate < startDate) ||
    firstPayrollMonth < startDate.slice(0, 7)
  )
    bad('Check the employment and payroll dates.');
  let terms:
    | {
        effectiveMonth: string;
        employmentType: 'remote' | 'onsite';
        salary: Salary | null;
      }
    | undefined;
  if (b.terms !== undefined) {
    const t = fields(b.terms, 'effectiveMonth employmentType salary');
    if (t.employmentType !== 'remote' && t.employmentType !== 'onsite')
      bad('Choose remote or onsite.');
    const s =
      t.salary === null
        ? null
        : fields(t.salary, 'basic houseRent otherBenefits');
    terms = {
      effectiveMonth: month(t.effectiveMonth),
      employmentType: t.employmentType,
      salary: s
        ? {
            basic: int(s.basic, 0, 1e7),
            houseRent: int(s.houseRent, 0, 1e7),
            otherBenefits: int(s.otherBenefits, 0, 1e7),
          }
        : null,
    };
  }
  return {
    revision: int(b.revision),
    startDate,
    endDate,
    firstPayrollMonth,
    terms,
    preview: flag(b.preview),
  };
}
