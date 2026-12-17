import type { TimesheetService } from '../work/timesheet.service';

type Sheet = Awaited<ReturnType<TimesheetService['mine']>>;
type Entry = {
  date: string;
  kind: 'returned' | 'draft' | 'missing' | 'today';
  reason?: string;
};

export function personalHours(sheets: Sheet[], today: string) {
  const pending: Entry[] = [];
  const current = sheets.find((s) => s.calendar.month === today.slice(0, 7));
  const previous = sheets
    .filter((s) => s.calendar.month < today.slice(0, 7))
    .sort((a, b) => b.calendar.month.localeCompare(a.calendar.month))[0];
  for (const sheet of sheets) {
    if (!sheet.canEdit) continue;
    for (const date of sheet.totals.missingDays)
      pending.push({ date, kind: 'missing' });
    for (const d of sheet.days) {
      if (d.status === 'returned')
        pending.push({
          date: d.date,
          kind: 'returned',
          reason: d.returned?.note,
        });
      if (d.status === 'draft') pending.push({ date: d.date, kind: 'draft' });
    }
  }
  const workingToday =
    !!current &&
    current.calendar.working.includes(today) &&
    today >= current.eligibility.from &&
    today <= current.eligibility.through;
  const entry = current?.days.find((d) => d.date === today);
  if (workingToday && current?.canEdit && !entry)
    pending.push({ date: today, kind: 'today' });
  pending.sort(
    (a, b) =>
      Number(b.kind === 'returned') - Number(a.kind === 'returned') ||
      a.date.localeCompare(b.date),
  );
  const receipt = current?.days
    .filter((d) => d.status === 'submitted')
    .sort((a, b) => b.date.localeCompare(a.date))[0];
  return {
    pending,
    summary: {
      next: pending[0] ?? null,
      remaining: pending.length,
      current: current
        ? {
            workingToday,
            status: current.lockReason ?? 'open',
            todayStatus: entry?.status ?? null,
            receipt:
              receipt && 'submittedAt' in receipt
                ? { date: receipt.date, submittedAt: receipt.submittedAt }
                : null,
            submittedMinutes: current.totals.submittedMinutes,
            submittedDays: current.totals.submittedWorkingDays,
            workingDays: current.eligibility.eligibleWorkingDays,
          }
        : null,
      previous: previous
        ? {
            month: previous.calendar.month,
            status: previous.lockReason ?? 'open',
          }
        : null,
    },
  };
}

export type EmployeeHome = {
  hours?: ReturnType<typeof personalHours>['summary'];
  pay?: { month: string; paidOn: string } | null;
  company?: { team: number; payroll: number; finance: number };
};
