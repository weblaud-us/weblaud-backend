import { todayIn } from '../work/calendar';

export interface ActionRow {
  key: string;
  category: string;
  title: string;
  action: string;
  href: string;
  owner: string;
  project?: string;
  projectName?: string;
  due?: string;
  since?: string;
  blocker?: string;
  mention?: string;
  setupStep?: string;
}
export const dateOnly = (d?: Date | string | null) =>
  d ? new Date(d).toISOString().slice(0, 10) : undefined;
export const localDay = (d?: Date | string | null) =>
  d ? todayIn(new Date(d)) : undefined;
const priorities = [
  'blocked',
  'overdue',
  'today',
  'upcoming',
  'waiting',
] as const;
type Bucket = (typeof priorities)[number];
export function classify(row: ActionRow, today: string): Bucket {
  if (row.blocker) return 'blocked';
  if (!row.due) return 'waiting';
  if (row.due < today) return 'overdue';
  return row.due === today ? 'today' : 'upcoming';
}
export function actionPage(
  rows: ActionRow[],
  query: Record<string, string>,
  today = todayIn(),
  setup?: ReadonlyMap<string, string[]>,
) {
  const distinct = [...new Map(rows.map((r) => [r.key, r])).values()];
  const options = {
    categories: [...new Set(distinct.map((r) => r.category))].sort(),
    owners: [...new Set(distinct.map((r) => r.owner))].sort(),
    projects: [
      ...new Map(
        distinct
          .filter((r) => r.project)
          .map((r) => [r.project!, r.projectName || 'Project']),
      ).entries(),
    ]
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
  const counts = { blocked: 0, overdue: 0, today: 0, upcoming: 0, waiting: 0 };
  const q =
    typeof query.q === 'string'
      ? query.q.trim().toLowerCase().slice(0, 150)
      : '';
  const all = distinct.flatMap((row) => {
    if (
      (query.project && row.project !== query.project) ||
      (query.owner && query.owner !== row.owner) ||
      (query.category && row.category !== query.category) ||
      (q &&
        ![row.title, row.owner, row.category, row.projectName, row.action]
          .join(' ')
          .toLowerCase()
          .includes(q))
    )
      return [];
    const when = classify(row, today);
    counts[when]++;
    const days = row.since
      ? Math.max(
          0,
          Math.round((Date.parse(today) - Date.parse(row.since)) / 86400000),
        )
      : null;
    return [{ ...row, when, days }];
  });
  const date = (r: (typeof all)[number]) =>
    (r.when === 'blocked' ? r.since : (r.due ?? r.since)) ?? '9999';
  // A client can act only on steps with a matching, already authorized row.
  const onboarding = (r: ActionRow) => {
    const order =
      r.project && r.setupStep
        ? setup?.get(r.project)?.indexOf(r.setupStep)
        : undefined;
    return order !== undefined && order >= 0 ? order : Number.MAX_SAFE_INTEGER;
  };
  const filtered = all
    .filter((r) => !query.when || r.when === query.when)
    .sort(
      (a, b) =>
        onboarding(a) - onboarding(b) ||
        priorities.indexOf(a.when) - priorities.indexOf(b.when) ||
        date(a).localeCompare(date(b)) ||
        a.key.localeCompare(b.key),
    );
  const limit = Math.min(
    50,
    Math.max(1, Math.floor(Number(query.limit)) || 20),
  );
  const pages = Math.max(1, Math.ceil(filtered.length / limit));
  const page = Math.min(
    pages,
    Math.max(1, Math.floor(Number(query.page)) || 1),
  );
  const soon = dateOnly(new Date(Date.parse(today) + 3 * 86400000))!;
  const alerts = all.filter(
    (r) => r.when === 'blocked' || (r.due && r.due <= soon),
  ).length;
  return {
    today,
    counts,
    options,
    alerts,
    page,
    pages,
    total: filtered.length,
    all: all.length,
    items: filtered.slice((page - 1) * limit, page * limit),
  };
}
