import { calendar, calculate, defaultRule, todayIn, day } from './calendar';
const salary = { basic: 12500, houseRent: 6250, otherBenefits: 6250 };
it.each([
  ['2026-12', 27],
  ['2026-11', 26],
  ['2026-02', 24],
  ['2028-02', 25],
] as const)('calendar %s', (m, n) =>
  expect(calendar(m, [defaultRule], []).workingDays).toBe(n),
);
it('handles Friday holidays and Dhaka midnight', () => {
  expect(
    calendar(
      '2026-12',
      [],
      [16, 25].map((n) => ({ date: '2026-12-' + n, name: 'Off' })),
    ).expectedMinutes,
  ).toBe(208 * 60);
  expect(todayIn(new Date('2026-12-31T18:00Z'))).toBe('2027-01-01');
  expect(() => day('2026-02-29')).toThrow();
});
it.each([
  [80, 9259],
  [152, 17593],
  [180, 20833],
  [216, 25000],
  [230, 26620],
])('rounds once for %i hours', (hours, amount) =>
  expect(calculate('remote', salary, hours * 60, 216 * 60)?.amount).toBe(
    amount,
  ),
);
it('blocks an empty remote calendar only', () => {
  expect(calculate('remote', salary, 300, 0)).toBeNull();
  expect(calculate('onsite', salary, 0, 0)?.amount).toBe(25000);
});
