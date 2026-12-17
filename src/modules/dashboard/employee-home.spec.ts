import { personalHours } from './employee-home';

const today = '2026-12-17';
const sheet = (changes: Record<string, unknown> = {}) =>
  ({
    calendar: { month: '2026-12', working: [today] },
    canEdit: true,
    lockReason: null,
    days: [],
    eligibility: {
      from: '2026-12-01',
      through: '2026-12-31',
      eligibleWorkingDays: 23,
    },
    totals: { missingDays: [], submittedMinutes: 330, submittedWorkingDays: 1 },
    estimate: { amount: 987654 },
    ...changes,
  }) as unknown as Parameters<typeof personalHours>[0][number];

describe('employee home', () => {
  it('groups corrections before other dates, retaining only the next reviewer note', () => {
    const { summary } = personalHours(
      [
        sheet({
          days: [
            { date: '2026-12-04', status: 'draft', note: 'private draft' },
            {
              date: '2026-12-08',
              status: 'returned',
              note: 'private work',
              returned: { note: 'Explain the call' },
            },
            {
              date: '2026-12-09',
              status: 'returned',
              returned: { note: 'later correction' },
            },
          ],
          totals: { missingDays: ['2026-12-02'] },
        }),
      ],
      today,
    );
    expect(summary.next).toEqual({
      date: '2026-12-08',
      kind: 'returned',
      reason: 'Explain the call',
    });
    expect(summary.remaining).toBe(5);
    expect(JSON.stringify(summary)).not.toMatch(
      /987654|private|later correction/,
    );
  });
  it('chooses the oldest unfinished day, then today, respecting holidays and eligibility', () => {
    const open = sheet({
      days: [{ date: '2026-12-03', status: 'draft' }],
      totals: { missingDays: ['2026-12-05'] },
    });
    expect(personalHours([open], today).summary.next?.kind).toBe('draft');
    expect(personalHours([sheet()], today).summary.next?.kind).toBe('today');
    expect(
      personalHours(
        [sheet({ calendar: { month: '2026-12', working: [] } })],
        today,
      ).summary.next,
    ).toBeNull();
    expect(
      personalHours(
        [sheet({ eligibility: { from: '2026-12-19', through: '2026-12-31' } })],
        today,
      ).pending,
    ).toEqual([]);
  });
  it('shows the receipt, excludes locked days and keeps prior remote corrections after switching onsite', () => {
    const previous = sheet({
      calendar: { month: '2026-11', working: [] },
      days: [{ date: '2026-11-07', status: 'returned' }],
    });
    expect(personalHours([previous], today).summary).toMatchObject({
      current: null,
      next: { date: '2026-11-07' },
    });
    const current = sheet({
      days: [
        {
          date: today,
          status: 'submitted',
          submittedAt: 'received',
          note: 'private',
        },
      ],
    });
    const { summary } = personalHours(
      [{ ...previous, canEdit: false, lockReason: 'paid' }, current],
      today,
    );
    expect(summary).toMatchObject({
      remaining: 0,
      next: null,
      current: {
        receipt: { date: today, submittedAt: 'received' },
        submittedMinutes: 330,
      },
      previous: { month: '2026-11', status: 'paid' },
    });
    expect(JSON.stringify(summary)).not.toContain('private');
  });
});
