import { BadRequestException } from '@nestjs/common';
export type Salary = {
  basic: number;
  houseRent: number;
  otherBenefits: number;
};
export type Kind = 'remote' | 'onsite';
export type Rule = {
  dailyMinutes: number;
  offDays: number[];
  effectiveMonth: string;
  revision: number;
};
export const defaultRule: Rule = {
  dailyMinutes: 480,
  offDays: [5],
  effectiveMonth: '2020-01',
  revision: 0,
};
export function todayIn(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dhaka',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  return ['year', 'month', 'day']
    .map((k) => parts.find((p) => p.type === k)!.value)
    .join('-');
}
export function day(value: unknown) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    value < '2020-01-01'
  )
    throw new BadRequestException('Invalid date.');
  const date = new Date(value + 'T00:00:00Z');
  if (!Number.isFinite(+date) || !date.toISOString().startsWith(value))
    throw new BadRequestException('Invalid date.');
  return value;
}
export function month(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}$/.test(value))
    throw new BadRequestException('Choose a month.');
  day(value + '-01');
  return value;
}
export function dates(m: string) {
  const [y, n] = month(m).split('-').map(Number);
  return Array.from(
    { length: new Date(Date.UTC(y, n, 0)).getUTCDate() },
    (_, i) => m + '-' + String(i + 1).padStart(2, '0'),
  );
}
export function months(from: string, to: string) {
  const out: string[] = [];
  for (let m = from; m <= to;) {
    out.push(m);
    const [y, n] = m.split('-').map(Number);
    if (m === '9999-12') break;
    m = new Date(Date.UTC(y, n, 1)).toISOString().slice(0, 7);
  }
  return out;
}
export function effective<
  T extends { effectiveMonth: string; revision: number },
>(items: T[], m: string) {
  return items
    .filter((t) => t.effectiveMonth <= m)
    .sort(
      (a, b) =>
        b.effectiveMonth.localeCompare(a.effectiveMonth) ||
        b.revision - a.revision,
    )[0] as T | undefined;
}
export function calendar(
  m: string,
  rules: Rule[],
  holidays: { date: string; name: string }[],
  today = todayIn(),
) {
  const { dailyMinutes, offDays } = effective(rules, m) ?? defaultRule;
  const relevant = holidays
    .filter((h) => h.date.startsWith(m + '-'))
    .map(({ date, name }) => ({ date, name }));
  const working = dates(m).filter(
    (d) =>
      !offDays.includes(new Date(d).getUTCDay()) &&
      !relevant.some((h) => h.date === d),
  );
  return {
    month: m,
    today,
    dailyMinutes,
    offDays,
    holidays: relevant,
    working,
    workingDays: working.length,
    expectedMinutes: working.length * dailyMinutes,
  };
}
export function calculate(
  kind: Kind,
  salary: Salary | null,
  minutes: number,
  expected: number,
) {
  if (!salary || (kind === 'remote' && !expected)) return null;
  const gross = salary.basic + salary.houseRent + salary.otherBenefits;
  return {
    gross,
    hourlyRate:
      kind === 'remote' ? Math.round((gross * 6000) / expected) / 100 : null,
    amount:
      kind === 'remote' ? Math.round((gross * minutes) / expected) : gross,
  };
}
