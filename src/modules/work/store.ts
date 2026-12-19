import {
  Injectable,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
  Logger,
} from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { ClientSession, Connection, InferSchemaType, Types } from 'mongoose';
import { createHash } from 'node:crypto';
import { User } from '../users/schemas/user.schema';
import { FinanceActor } from '../finance/finance-history.service';
import { AuditLogService } from '../audit-log/audit-log.service';
import { NotificationService } from '../notification/notification.service';
import { controlId, lockWork, verifyWorkIndexes, workSchemas } from './models';
import {
  calendar,
  calculate,
  dates,
  defaultRule,
  effective,
  Kind,
  month,
  todayIn,
  Rule,
} from './calendar';
import { eligible, requirePartner } from './access';
import { conflict } from './input';

export const hash = (v: unknown) =>
  createHash('sha256').update(JSON.stringify(v)).digest('hex');
export const nameOf = (u: { firstName: string; lastName: string }) =>
  (u.firstName + ' ' + u.lastName).trim();
export const asDay = (d: Date) => d.toISOString().slice(0, 10);
export const by = (a: FinanceActor) => ({
  by: a.id,
  byName: a.name,
  at: new Date(),
});
export const uid = (v: unknown) => String(v);
export type Context = Awaited<ReturnType<WorkStore['period']>>;
export type Row = Context['rows'][number];
export type Session = ClientSession | null;
type SchemaTypes = typeof workSchemas;

function groupBy<T>(items: T[], keyOf: (item: NoInfer<T>) => string) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

const userMonth = (item: { user: unknown; month: string }) =>
  uid(item.user) + '/' + item.month;

@Injectable()
export class WorkStore {
  constructor(
    @InjectConnection() readonly db: Connection,
    readonly audit: AuditLogService,
    readonly notifications: NotificationService,
  ) {}
  get users() {
    return this.db.model<User>('User');
  }
  model<K extends keyof SchemaTypes>(name: K) {
    return this.db.model<InferSchemaType<SchemaTypes[K]>>(name);
  }
  private verified = 0;
  private verifying?: Promise<void>;
  async ready() {
    if (this.verified > Date.now()) return;
    // Concurrent saves after the check expires can share the same result.
    if (this.verifying) return this.verifying;
    this.verifying = this.checkIndexes();
    return this.verifying;
  }
  private async checkIndexes() {
    try {
      await verifyWorkIndexes(this.db);
      this.verified = Date.now() + 60000;
    } catch {
      Logger.error(
        'Verify employee workspace indexes before writing.',
        'WorkStore',
      );
      throw new ServiceUnavailableException();
    } finally {
      this.verifying = undefined;
    }
  }
  async lock(
    actor: FinanceActor,
    s: ClientSession,
    scope: 'admin' | 'self' | 'partner' | 'post',
    other?: string,
  ) {
    await lockWork(this.db, s, scope === 'post' ? 'post' : 'work');
    const live = await this.users.findById(actor.id).session(s);
    if (
      !live?.isActive ||
      !eligible(live.role) ||
      (scope === 'admin' && live.role !== 'admin')
    )
      throw new ForbiddenException();
    if (scope === 'partner' || scope === 'post')
      requirePartner(live, other, scope === 'post');
  }
  async write<T>(
    actor: FinanceActor,
    scope: 'admin' | 'self' | 'partner',
    fn: (s: ClientSession) => Promise<T>,
    other?: string,
  ) {
    await this.ready();
    return this.db.transaction(
      async (s) => {
        await this.lock(actor, s, scope, other);
        return fn(s);
      },
      { writeConcern: { w: 'majority' } },
    );
  }
  async control(s: Session = null) {
    const c = await this.model('WorkSettings')
      .findById(controlId)
      .session(s)
      .lean();
    return {
      rules: (c?.rules?.length ? c.rules : [defaultRule]) as Rule[],
      calendarRevision: c?.calendarRevision ?? 0,
      updatedAt: c?.changedAt ?? null,
      updatedByName: c?.updatedByName ?? null,
      enabled: !!c?.enabled,
      posting: !!c?.posting,
    };
  }
  private async loadPeriods(
    months: string[],
    userId: string | undefined,
    s: Session,
  ) {
    const sorted = [...months].sort();
    const last = sorted.at(-1)!;
    const filter =
      userId === undefined ? {} : { user: new Types.ObjectId(userId) };
    const periodFilter = { ...filter, month: { $in: months } };
    const holidaysQuery = this.model('WorkHoliday')
      .find({
        active: true,
        date: { $gte: sorted[0] + '-01', $lte: dates(last).at(-1)! },
      })
      .select('date name')
      .sort({ date: 1 })
      .session(s)
      .lean();
    const profilesQuery = this.model('EmploymentProfile')
      .find(filter)
      .select('-history')
      .session(s)
      .lean();
    const termsQuery = this.model('EmploymentTerms')
      .find({ ...filter, effectiveMonth: { $lte: last } })
      .select('+salary')
      .session(s)
      .lean();
    const recordsQuery = this.model('WorkMonth')
      .find(periodFilter)
      .session(s)
      .lean();
    const daysQuery = this.model('TimesheetDay')
      .find(periodFilter)
      .sort({ date: 1 })
      .session(s)
      .lean();
    const paymentsQuery = this.model('PayrollPayment')
      .find(periodFilter)
      .session(s)
      .lean();

    // Mongoose queries are lazy. Never overlap commands on one transaction
    // session. Outside writes, all seven reads are independent.
    const [ctrl, holidays, profiles, terms, records, days, payments] = s
      ? ([
          await this.control(s),
          await holidaysQuery,
          await profilesQuery,
          await termsQuery,
          await recordsQuery,
          await daysQuery,
          await paymentsQuery,
        ] as const)
      : await Promise.all([
          this.control(),
          holidaysQuery,
          profilesQuery,
          termsQuery,
          recordsQuery,
          daysQuery,
          paymentsQuery,
        ]);
    const users = await this.users
      .find({ _id: { $in: profiles.map((p) => p.user) } })
      .select(
        'firstName lastName avatar title role isPartner isActive hasActivated',
      )
      .session(s)
      .lean();
    return {
      ctrl,
      holidays,
      profiles,
      termsByUser: groupBy(terms, (t) => uid(t.user)),
      users: new Map(users.map((u) => [uid(u._id), u])),
      records: groupBy(records, userMonth),
      days: groupBy(days, userMonth),
      payments: groupBy(payments, userMonth),
    };
  }
  async period(m: string, userId?: string, s: Session = null) {
    return (await this.periods([m], userId, s))[0];
  }
  async periods(months: string[], userId?: string, s: Session = null) {
    if (!months.length) return [];
    months.forEach(month);
    const today = todayIn();
    const data = await this.loadPeriods(months, userId, s);
    return months.map((m) => this.buildPeriod(m, today, data));
  }
  private buildPeriod(
    m: string,
    today: string,
    data: Awaited<ReturnType<WorkStore['loadPeriods']>>,
  ) {
    const {
      ctrl,
      holidays,
      profiles,
      termsByUser,
      users,
      records,
      days,
      payments,
    } = data;
    const start = m + '-01',
      end = dates(m).at(-1)!;
    const cal = {
      ...calendar(
        m,
        ctrl.rules,
        holidays as { date: string; name: string }[],
        today,
      ),
      calendarRevision: ctrl.calendarRevision,
    };
    const rows = profiles.flatMap((profile) => {
      const id = uid(profile.user);
      const key = userMonth({ user: id, month: m });
      const u = users.get(id);
      if (!u) return [];
      const terms = termsByUser.get(id) ?? [];
      const t = effective(
        terms as ((typeof terms)[number] & {
          effectiveMonth: string;
          revision: number;
        })[],
        m,
      );
      const record = records.get(key)?.[0],
        slips = payments.get(key) ?? [],
        paid = slips.find((p) => p.status === 'paid');
      const approval = record?.approval;
      const frozen = paid?.snapshot ?? approval?.snapshot;
      if (
        !frozen &&
        (!t ||
          profile.startDate! > end ||
          (profile.endDate && profile.endDate < start))
      )
        return [];
      const from = profile.startDate! > start ? profile.startDate! : start,
        through =
          profile.endDate && profile.endDate < end ? profile.endDate : end;
      const window = {
        from,
        through,
        partial: from !== start || through !== end,
        eligibleWorkingDays: cal.working.filter(
          (d) => d >= from && d <= through,
        ).length,
      };
      const inputHash = hash([
        from,
        through,
        t?.revision,
        cal.working,
        cal.dailyMinutes,
        cal.holidays,
        cal.offDays,
      ]);
      const eligibility = (frozen?.eligibility ?? window) as typeof window;
      const activeCal = (
        frozen ? { ...frozen.calendar, today } : cal
      ) as typeof cal;
      const employmentType = (frozen?.employmentType ??
        t?.employmentType) as Kind;
      const salary = frozen?.salary ?? t?.salary ?? null;
      const entries = days.get(key) ?? [];
      const submitted = entries.filter((d) => d.status === 'submitted');
      const submittedMinutes = submitted.reduce((a, d) => a + d.minutes!, 0);
      const enteredDates = new Set(entries.map((e) => asDay(e.date!)));
      const missingDays = activeCal.working.filter(
        (date) =>
          date < today &&
          date >= eligibility.from &&
          date <= eligibility.through &&
          !enteredDates.has(date),
      );
      const exclusions = [
        ...missingDays.map((date) => ({ date, status: 'missing' })),
        ...entries
          .filter((d) => d.status !== 'submitted')
          .map((d) => ({ date: asDay(d.date!), status: d.status })),
      ];
      const totals = {
        submittedMinutes,
        submittedDays: submitted.length,
        submittedWorkingDays: submitted.filter((d) =>
          activeCal.working.includes(asDay(d.date!)),
        ).length,
        draftDays: entries.filter((d) => d.status === 'draft').length,
        returnedDays: entries.filter((d) => d.status === 'returned').length,
        missingDays,
      };
      const revision = record?.revision ?? 0;
      const calculationRevision = hash([
        uid(profile.user),
        m,
        revision,
        frozen?.inputHash ?? inputHash,
        profile.firstPayrollMonth,
      ]);
      const quote = calculate(
        employmentType,
        salary,
        approval?.minutes ?? submittedMinutes,
        activeCal.expectedMinutes,
      );
      const estimate = frozen
        ? {
            gross: frozen.salary.gross,
            hourlyRate: frozen.hourlyRate,
            amount: frozen.computedAmount,
          }
        : quote;
      const snapshot = frozen ?? {
        month: m,
        userName: nameOf(u),
        employmentType,
        eligibility,
        salary: salary && {
          ...salary,
          gross:
            quote?.gross ??
            salary.basic + salary.houseRent + salary.otherBenefits,
        },
        calendar: activeCal,
        inputHash,
        termRevision: t?.revision,
        workingDays: cal.workingDays,
        dailyMinutes: cal.dailyMinutes,
        expectedMinutes: cal.expectedMinutes,
        approvedMinutes: employmentType === 'remote' ? submittedMinutes : null,
        hourlyRate: quote?.hourlyRate ?? null,
        computedAmount: quote?.amount ?? null,
      };
      const state = {
        revision,
        calculationRevision,
        status: approval ? 'approved' : 'open',
        approval: approval
          ? {
              minutes: approval.minutes,
              days: approval.days,
              expectedMinutes: approval.expectedMinutes,
              byName: approval.byName,
              at: approval.at,
              exclusions: approval.exclusions,
            }
          : null,
        payment: paid ? { amount: paid.amount, paidOn: paid.paidOn } : null,
        inputsChanged: !!frozen && frozen.inputHash !== inputHash,
        events: (record?.events ?? [])
          .filter((e) =>
            [
              'submitted',
              'returned',
              'withdrawn',
              'approved',
              'reopened',
              'paid',
              'payment_undone',
            ].includes(e.kind),
          )
          .map(({ kind, byName, at, date, reason }) => ({
            kind,
            byName,
            at,
            date,
            reason,
          })),
      };
      const member = {
        _id: uid(u._id),
        firstName: u.firstName,
        lastName: u.lastName,
        avatar: u.avatar,
        title: u.title,
        isPartner: !!u.isPartner,
      };
      return [
        {
          member,
          profile,
          activated: !!u.hasActivated,
          record,
          state,
          entries,
          totals,
          exclusions,
          eligibility,
          calendar: activeCal,
          employmentType,
          snapshot,
          estimate,
          paid,
          slips,
        },
      ];
    });
    return { rows, calendar: cal, ctrl };
  }
  async one(m: string, id: string, s: Session = null) {
    const row = (await this.period(m, id, s)).rows[0];
    if (!row) throw new NotFoundException('No employment for this month.');
    return row;
  }
  async advance(
    row: Row,
    s: ClientSession,
    changes: Record<string, unknown>,
    event?: object,
  ) {
    const key = { user: row.profile.user, month: row.calendar.month };
    if (!row.record) {
      await this.model('WorkMonth').create(
        [
          {
            ...key,
            revision: 1,
            status: 'open',
            events: event ? [event] : [],
            ...changes,
          },
        ],
        { session: s },
      );
    } else {
      const result = await this.model('WorkMonth').updateOne(
        {
          ...key,
          revision: row.state.revision,
          payment: row.record.payment ?? null,
        },
        {
          $inc: { revision: 1 },
          $set: changes,
          ...(event ? { $push: { events: event } } : {}),
        },
        { session: s },
      );
      if (result.modifiedCount !== 1) conflict();
    }
  }
  async notice(id: string, type: string, title: string, link: string) {
    try {
      await this.notifications.notify({ user: id, type, title, link });
    } catch {
      Logger.warn(
        'Could not deliver a workspace notification after commit.',
        'WorkStore',
      );
    }
  }
}
