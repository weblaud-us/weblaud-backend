import { actionPage, ActionRow, classify, dateOnly, localDay } from './today';
const today = '2026-12-17';
const row = (key: string, override: Partial<ActionRow> = {}): ActionRow => ({
  key,
  title: 'Review ' + key,
  category: 'Tasks',
  owner: 'Me',
  action: 'Open',
  href: '/portal',
  ...override,
});
describe('Today action list', () => {
  it('preserves calendar due dates and measures elapsed days at Dhaka midnight', () => {
    const instant = '2026-12-16T18:00:00Z';
    expect(dateOnly(instant)).toBe('2026-12-16');
    expect(localDay(instant)).toBe(today);
    expect(classify(row('a', { due: today }), today)).toBe('today');
    expect(classify(row('b', { due: '2026-12-18' }), today)).toBe('upcoming');
  });
  it('deduplicates stable keys and puts blockers first even when also overdue', () => {
    const late = row('late', { due: '2026-12-15' });
    const page = actionPage(
      [
        late,
        row('newer', { since: '2026-12-15' }),
        row('older', { since: '2026-12-01' }),
        row('held', { blocker: 'Pending', due: '2026-12-01' }),
        late,
      ],
      {},
      today,
    );
    expect(page.items.map((r) => r.key)).toEqual([
      'held',
      'late',
      'older',
      'newer',
    ]);
    expect(page.counts).toEqual({
      overdue: 1,
      blocked: 1,
      waiting: 2,
      upcoming: 0,
      today: 0,
    });
    expect(page.alerts).toBe(2);
    expect(page.items[2].days).toBe(16);
  });
  it('filters before paginating and returns the complete matching count beyond the preview', () => {
    const rows = Array.from({ length: 35 }, (_, i) =>
      row('id' + i, {
        project: 'abc',
        projectName: 'North',
        due: i < 32 ? today : undefined,
      }),
    );
    rows.push(row('unrelated', { owner: 'Colleague' }));
    const page = actionPage(
      rows,
      {
        project: 'abc',
        owner: 'Me',
        q: 'NORTH',
        category: 'Tasks',
        when: 'today',
        limit: '5',
        page: '100',
      },
      today,
    );
    expect(page.total).toBe(32);
    expect(page.all).toBe(35);
    expect(page.pages).toBe(7);
    expect(page.items).toHaveLength(2);
    expect(actionPage(rows, { category: 'Invoices' }, today).total).toBe(0);
  });
});

it('promotes the first permitted kickoff step before limiting the client home only', () => {
  const project = 'demo';
  const rows = [
    row('late', { due: '2026-12-01', project }),
    row('assets', { project, setupStep: 'assets' }),
    row('sign', { project, setupStep: 'agreement' }),
  ];
  const setup = new Map([[project, ['agreement', 'deposit', 'assets']]]);
  expect(actionPage(rows, { limit: '1' }, today, setup).items[0].key).toBe(
    'sign',
  );
  expect(actionPage(rows, { limit: '1' }, today).items[0].key).toBe('late');
  expect(actionPage(rows, { project: 'other' }, today, setup).total).toBe(0);
});
