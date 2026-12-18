import {
  Injectable,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { WorkStore, Row, uid, asDay, by } from './store';
import { FinanceActor } from '../finance/finance-history.service';
import { bad, conflict, fields, flag, int, str } from './input';
import { day, todayIn } from './calendar';
function remote(r: Row) {
  if (r.employmentType !== 'remote')
    throw new ForbiddenException('Onsite months do not have timesheets.');
}
function editable(r: Row, v: unknown) {
  remote(r);
  if (r.state.approval || r.paid) conflict('This month is locked.');
  if (int(v) !== r.state.revision) conflict();
}
function view(d: Row['entries'][number], review = false) {
  const date = asDay(d.date!),
    status = d.status;
  if (review && status === 'draft') return { date, status };
  const content = review && status === 'returned' ? d.submitted : d;
  return {
    date,
    status,
    minutes: content.minutes,
    note: content.note,
    submittedAt: d.submittedAt ?? null,
    late: !!d.submittedAt && todayIn(d.submittedAt) > date,
    returned: d.returned
      ? { note: d.returned.note, at: d.returned.at, byName: d.returned.byName }
      : null,
    ...(!review && { updatedAt: d.updatedAt }),
  };
}
export function approvalBlock(r: Row, self: boolean) {
  return self
    ? 'self'
    : r.state.approval
      ? 'approved'
      : r.calendar.month >= r.calendar.today.slice(0, 7)
        ? 'month-not-over'
        : !r.snapshot.salary
          ? 'no-salary'
          : !r.calendar.expectedMinutes
            ? 'invalid-calendar'
            : null;
}

function teamState(r: Row) {
  if (r.paid) return 'paid';
  if (r.state.approval) return 'approved';
  return !approvalBlock(r, false) && r.totals.submittedDays ? 'ready' : 'open';
}

@Injectable()
export class TimesheetService {
  constructor(private readonly store: WorkStore) {}
  async mine(id: string, m: string) {
    return this.mySheet(await this.store.one(m, id));
  }
  async mineForMonths(id: string, months: string[]) {
    const periods = await this.store.periods(months, id);
    return periods.map(({ rows }) => {
      if (!rows[0])
        throw new NotFoundException('No employment for this month.');
      return this.mySheet(rows[0]);
    });
  }
  private mySheet(r: Row) {
    remote(r);
    const { calendar, eligibility, totals, state, estimate } = r;
    const lockReason = r.paid ? 'paid' : state.approval ? 'approved' : null;
    return {
      calendar,
      eligibility,
      days: r.entries.map((d) => view(d)),
      totals,
      state,
      estimate,
      canEdit: !lockReason,
      lockReason,
    };
  }
  async save(a: FinanceActor, date: string, raw: unknown, remove = false) {
    const m = day(date).slice(0, 7),
      id = uid(a.id);
    const b = fields(raw, 'revision action note minutes');
    return this.store.write(a, 'self', async (s) => {
      const r = await this.store.one(m, id, s);
      editable(r, b.revision);
      if (
        date > r.calendar.today ||
        date < r.eligibility.from ||
        date > r.eligibility.through
      )
        bad('Choose a date during employment through today.');
      const key = { user: id, date: new Date(date) },
        old = r.entries.find((e) => asDay(e.date!) === date);
      const revision = r.state.revision + 1,
        model = this.store.model('TimesheetDay');
      if (remove) {
        if (!old || old.status === 'submitted')
          conflict('Only drafts and returned days can be deleted.');
        await model.deleteOne(key, { session: s });
        await this.store.advance(r, s, {});
        return { deleted: true, date, revision };
      }
      if (old?.status === 'submitted' && date !== r.calendar.today)
        conflict('Ask a partner to return this day.');
      const withdraw = b.action === 'withdraw',
        submit = b.action === 'submit';
      if (!submit && !withdraw && b.action !== 'save')
        bad('Choose a day action.');
      if (
        (withdraw && old?.status !== 'submitted') ||
        (old?.status === 'submitted' && b.action === 'save')
      )
        conflict('Withdraw the submission before saving a draft.');
      const content = withdraw
        ? { minutes: old!.minutes, note: old!.note }
        : {
            minutes: int(b.minutes, submit ? 1 : 0, 1440),
            note: str(b.note, 2000, !submit),
          };
      const status = submit
        ? 'submitted'
        : old?.status === 'returned'
          ? 'returned'
          : 'draft';
      const next = await model.findOneAndUpdate(
        key,
        {
          $set: {
            month: m,
            status,
            ...content,
            ...(submit
              ? { submitted: content, submittedAt: new Date(), returned: null }
              : withdraw
                ? { submitted: null, submittedAt: null }
                : {}),
          },
        },
        { session: s, new: true, upsert: true },
      );
      await this.store.advance(
        r,
        s,
        {},
        submit || withdraw
          ? { kind: submit ? 'submitted' : 'withdrawn', date, ...by(a) }
          : undefined,
      );
      return { day: view(next!), revision };
    });
  }
  async team(id: string, m: string) {
    const data = await this.store.period(m);
    const rows = data.rows.filter((r) => r.employmentType === 'remote');
    const members = rows.map((r) => ({
      user: r.member,
      isSelf: id === r.member._id,
      totals: r.totals,
      eligibility: r.eligibility,
      expectedMinutes: r.calendar.expectedMinutes,
      state: teamState(r),
    }));
    const daily = Array.from(
      { length: new Date(+m.slice(0, 4), +m.slice(5), 0).getDate() },
      (_, i) => {
        const date = m + '-' + String(i + 1).padStart(2, '0');
        return {
          date,
          submittedMinutes: rows.reduce(
            (sum, r) =>
              sum +
              (r.entries.find(
                (e) => asDay(e.date!) === date && e.status === 'submitted',
              )?.minutes ?? 0),
            0,
          ),
          expectedMinutes: rows.reduce(
            (sum, r) =>
              sum +
              (date >= r.eligibility.from &&
              date <= r.eligibility.through &&
              r.calendar.working.includes(date)
                ? r.calendar.dailyMinutes
                : 0),
            0,
          ),
        };
      },
    );
    return {
      calendar: data.calendar,
      members,
      daily,
      counts: {
        remote: rows.length,
        ready: members.filter((m) => m.state === 'ready' && !m.isSelf).length,
        approved: members.filter((m) => m.state === 'approved').length,
        paid: members.filter((m) => m.state === 'paid').length,
        returnedDays: rows.reduce((n, r) => n + r.totals.returnedDays, 0),
      },
    };
  }
  async pending(id: string) {
    const today = todayIn(),
      y = +today.slice(0, 4),
      n = +today.slice(5, 7);
    const months = [1, 2, 3].map((i) =>
      new Date(Date.UTC(y, n - i - 1, 1)).toISOString().slice(0, 7),
    );
    // The sidebar needs only the count, never the daily team charts.
    const periods = await this.store.periods(months);
    let count = 0;
    for (const { rows } of periods) {
      for (const r of rows) {
        if (
          r.member._id !== id &&
          r.employmentType === 'remote' &&
          teamState(r) === 'ready'
        )
          count++;
      }
    }
    return { count };
  }
  async review(a: FinanceActor, id: string, m: string) {
    const r = await this.store.one(m, id);
    remote(r);
    const { member, calendar, eligibility, totals, exclusions, state } = r;
    const isSelf = uid(a.id) === member._id,
      approveBlocked = approvalBlock(r, isSelf),
      reopenBlocked = isSelf
        ? 'self'
        : r.paid
          ? 'paid'
          : !state.approval
            ? 'not-approved'
            : null;
    return {
      member,
      calendar,
      eligibility,
      totals,
      exclusions,
      state,
      isSelf,
      days: r.entries.map((d) => view(d, true)),
      computedAmount: r.estimate?.amount ?? null,
      canApprove: !approveBlocked,
      approveBlocked,
      canReopen: !reopenBlocked,
      reopenBlocked,
    };
  }
  async decide(
    a: FinanceActor,
    id: string,
    m: string,
    action: 'return' | 'approve' | 'reopen',
    raw: unknown,
    date?: string,
  ) {
    const b = fields(
      raw,
      action === 'return'
        ? 'revision note'
        : action === 'approve'
          ? 'revision calculationRevision acknowledgeExclusions'
          : 'revision reason',
    );
    const result = await this.store.write(
      a,
      'partner',
      async (s) => {
        const r = await this.store.one(m, id, s);
        remote(r);
        if (r.state.revision !== int(b.revision) || r.paid) conflict();
        const info = by(a);
        if (action === 'return') {
          editable(r, b.revision);
          const note = str(b.note, 500);
          const updated = await this.store
            .model('TimesheetDay')
            .findOneAndUpdate(
              { user: id, date: new Date(day(date)), status: 'submitted' },
              { $set: { status: 'returned', returned: { ...info, note } } },
              { session: s, new: true },
            );
          if (!updated) conflict('Only submitted days can be returned.');
          await this.store.advance(
            r,
            s,
            {},
            { ...info, kind: 'returned', date, reason: note },
          );
          return { day: view(updated, true), revision: r.state.revision + 1 };
        }
        if (action === 'approve') {
          const block = approvalBlock(r, false);
          if (block) conflict('Cannot approve: ' + block);
          if (r.state.calculationRevision !== b.calculationRevision) conflict();
          const acknowledged = flag(b.acknowledgeExclusions);
          if (!acknowledged && r.exclusions.length)
            conflict('Confirm all excluded dates first.');
          const approval = {
            ...info,
            minutes: r.totals.submittedMinutes,
            days: r.totals.submittedDays,
            submitted: r.entries
              .filter((e) => e.status === 'submitted')
              .map((e) => ({ date: asDay(e.date!), minutes: e.minutes })),
            expectedMinutes: r.calendar.expectedMinutes,
            exclusions: r.exclusions,
            acknowledged,
            snapshot: r.snapshot,
          };
          await this.store.advance(
            r,
            s,
            { status: 'approved', approval },
            { ...info, kind: 'approved' },
          );
        } else {
          if (!r.state.approval) conflict('This month is already open.');
          await this.store.advance(
            r,
            s,
            { status: 'open', approval: null },
            {
              ...info,
              kind: 'reopened',
              reason: str(b.reason, 300),
              previous: r.record?.approval,
            },
          );
        }
        return (await this.store.one(m, id, s)).state;
      },
      id,
    );
    const suffix =
      action === 'return'
        ? 'day_returned'
        : action === 'approve'
          ? 'month_approved'
          : 'month_reopened';
    await this.store.audit.record({
      actor: a.id,
      entityType: 'User',
      entityId: id,
      action: 'timesheet.' + action,
    });
    await this.store.notice(
      id,
      'timesheet_' + suffix,
      'Your timesheet was ' +
        (action === 'return'
          ? 'returned'
          : action === 'approve'
            ? 'approved'
            : 'reopened'),
      '/portal/timesheet?month=' + m + (date ? '&day=' + date : ''),
    );
    return result;
  }
}
