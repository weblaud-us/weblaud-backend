import { Injectable, NotFoundException } from '@nestjs/common';
import { FinanceActor } from '../finance/finance-history.service';
import { Session, WorkStore, by, uid } from './store';
import { eligible, partner } from './access';
import {
  dates as monthDates,
  effective,
  months,
  todayIn,
  day,
  month,
} from './calendar';
import { bad, conflict, employment, fields, int, revision, str } from './input';
import { controlId } from './models';
import { User } from '../users/schemas/user.schema';
@Injectable()
export class EmploymentService {
  constructor(private readonly store: WorkStore) {}
  async context(user: User) {
    const today = todayIn(),
      current = today.slice(0, 7);
    const [p, versions] = await Promise.all([
      this.store
        .model('EmploymentProfile')
        .findOne({ user: user._id })
        .select('startDate endDate')
        .lean(),
      this.store
        .model('EmploymentTerms')
        .find({ user: user._id, effectiveMonth: { $lte: current } })
        .select('effectiveMonth revision employmentType')
        .lean(),
    ]);
    const terms = versions as {
      effectiveMonth: string;
      revision: number;
      employmentType: string;
    }[];
    const active =
      p && p.startDate! <= today && (!p.endDate || p.endDate >= today);
    const end =
      p?.endDate && p.endDate < today ? p.endDate.slice(0, 7) : current;
    return {
      today,
      isPartner: partner(user),
      employmentType: active
        ? (effective(terms, current)?.employmentType ?? null)
        : null,
      hasEmployment: !!p,
      remoteMonths: p
        ? months(p.startDate!.slice(0, 7), end).filter(
            (m) => effective(terms, m)?.employmentType === 'remote',
          )
        : [],
      setupPending: !p,
    };
  }
  async profile(id: string, s: Session = null) {
    const p = await this.store
      .model('EmploymentProfile')
      .findOne({ user: id })
      .session(s)
      .lean();
    if (!p) return null;
    const terms = await this.store
      .model('EmploymentTerms')
      .find({ user: id })
      .select('+salary')
      .sort({ revision: -1 })
      .session(s)
      .lean();
    return {
      startDate: p.startDate!,
      endDate: p.endDate ?? null,
      firstPayrollMonth: p.firstPayrollMonth!,
      revision: p.revision!,
      terms: terms.map(({ salary, ...t }) => ({
        ...t,
        effectiveMonth: t.effectiveMonth!,
        revision: t.revision!,
        salary: salary
          ? {
              ...salary,
              gross: salary.basic! + salary.houseRent! + salary.otherBenefits!,
            }
          : null,
      })),
    };
  }
  async update(id: string, raw: unknown, a: FinanceActor) {
    const { terms, revision: rev, preview, ...dates } = employment(raw);
    const run = async (s: Session) => {
      const u = await this.store.users.findById(id).session(s);
      if (!u) throw new NotFoundException();
      if (!eligible(u.role)) bad('Choose an employee, manager or admin.');
      const old = await this.profile(id, s);
      if ((old?.revision ?? 0) !== rev) conflict();
      const start = dates.startDate.slice(0, 7);
      if (!old && terms?.effectiveMonth !== start)
        bad('Set initial terms for the start month.');
      if (
        terms &&
        (terms.effectiveMonth < start ||
          (dates.endDate && terms.effectiveMonth > dates.endDate.slice(0, 7)))
      )
        bad('Terms must begin during employment.');
      if (
        old &&
        dates.firstPayrollMonth !== old.firstPayrollMonth &&
        (await this.store
          .model('PayrollPayment')
          .exists({ user: id })
          .session(s))
      )
        conflict('The payroll start is locked.');
      const revision = rev + 1,
        at = new Date();
      const change = terms && {
        ...terms,
        revision,
        at,
        setBy: a.id,
        setByName: a.name,
      };
      const versions = [...(old?.terms ?? []), ...(change ? [change] : [])];
      if (!effective(versions, start))
        bad('Add terms covering the start month.');
      const entries = await this.store
        .model('TimesheetDay')
        .find({ user: id })
        .select('date month')
        .session(s)
        .lean();
      for (const e of entries) {
        const date = e.date!.toISOString().slice(0, 10);
        if (
          date < dates.startDate ||
          (dates.endDate && date > dates.endDate) ||
          effective(versions, e.month)?.employmentType !== 'remote'
        )
          conflict(
            'Resolve work in ' +
              e.month +
              ' before changing these dates or type.',
          );
      }
      const locked = await this.store
        .model('WorkMonth')
        .find({
          user: id,
          $or: [{ payment: { $ne: null } }, { status: 'approved' }],
        })
        .session(s)
        .lean();
      const today = todayIn().slice(0, 7);
      // Compare the actual date windows and effective versions, including superseded terms.
      const first = [start, old?.startDate.slice(0, 7) ?? start].sort()[0];
      const last = [
        today,
        start,
        old?.startDate.slice(0, 7) ?? start,
        ...versions.map((t) => t.effectiveMonth),
      ]
        .sort()
        .at(-1)!;
      const affectedMonths = months(first, last).filter((m) => {
        const firstDay = m + '-01',
          lastDay = monthDates(m).at(-1)!;
        const window = (p: {
          startDate: string;
          endDate: string | null;
          firstPayrollMonth: string;
        }) => {
          if (p.startDate > lastDay || (p.endDate && p.endDate < firstDay))
            return null;
          return [
            p.startDate > firstDay ? p.startDate : firstDay,
            p.endDate && p.endDate < lastDay ? p.endDate : lastDay,
            m >= p.firstPayrollMonth,
          ];
        };
        const before = old && window(old),
          after = window(dates);
        if (JSON.stringify(before) !== JSON.stringify(after)) return true;
        return (
          !!after &&
          effective(old?.terms ?? [], m)?.revision !==
            effective(versions, m)?.revision
        );
      });
      const lockedMonths = locked
        .map((l) => l.month)
        .filter((m) => affectedMonths.includes(m));
      if (!s)
        return {
          profile: { ...dates, revision, terms: versions },
          affectedMonths,
          lockedMonths,
        };
      await this.store.model('EmploymentProfile').updateOne(
        { user: id },
        {
          $set: { ...dates, revision },
          $push: { history: { ...by(a), ...dates, revision } },
        },
        { session: s, upsert: true },
      );
      if (change)
        await this.store
          .model('EmploymentTerms')
          .create([{ user: id, ...change }], { session: s });
      return {
        profile: await this.profile(id, s),
        affectedMonths,
        lockedMonths,
      };
    };
    if (preview) return run(null);
    const result = await this.store.write(a, 'admin', run);
    await this.store.audit.record({
      actor: a.id,
      entityType: 'User',
      entityId: id,
      action: 'employment.update',
      meta: { fields: Object.keys(raw as object) },
    });
    return result;
  }
  async settings(year: string, s: Session = null) {
    if (!/^\d{4}$/.test(year)) bad('Invalid year.');
    const control = await this.store.control(s);
    const holidays = await this.store
      .model('WorkHoliday')
      .find({
        date: { $gte: year + '-01-01', $lte: year + '-12-31' },
        active: true,
      })
      .select('date name -_id')
      .sort({ date: 1 })
      .session(s)
      .lean();
    return { ...control, holidays };
  }
  async configure(
    a: FinanceActor,
    raw: unknown,
    date?: string,
    remove = false,
  ) {
    const b = fields(
      raw,
      date
        ? 'calendarRevision name'
        : 'calendarRevision dailyMinutes effectiveMonth offDays',
    );
    const result = await this.store.write(a, 'partner', async (s) => {
      const ctrl = await this.store.control(s);
      if (ctrl.calendarRevision !== revision(b.calendarRevision)) conflict();
      const meta = {
        updatedByName: a.name,
        changedAt: new Date(),
        calendarRevision: ctrl.calendarRevision + 1,
      };
      let year: string;
      if (date) {
        year = day(date).slice(0, 4);
        const data = remove
          ? { active: false }
          : { name: str(b.name, 80), active: true };
        await this.store
          .model('WorkHoliday')
          .updateOne(
            { date },
            { $set: data, $push: { history: { ...data, ...by(a) } } },
            { session: s, upsert: true },
          );
      } else {
        const effectiveMonth = month(b.effectiveMonth);
        year = effectiveMonth.slice(0, 4);
        if (
          !Array.isArray(b.offDays) ||
          b.offDays.length > 6 ||
          new Set(b.offDays).size !== b.offDays.length
        )
          bad('Select up to six different off days.');
        ctrl.rules.push({
          effectiveMonth,
          offDays: b.offDays.map((d) => int(d, 0, 6)),
          dailyMinutes: int(b.dailyMinutes, 60, 720),
          revision: meta.calendarRevision,
          ...by(a),
        });
      }
      await this.store
        .model('WorkSettings')
        .updateOne(
          { _id: controlId },
          { $set: { ...meta, rules: ctrl.rules } },
          { session: s },
        );
      return this.settings(year, s);
    });
    await this.store.audit.record({
      actor: a.id,
      action: 'payroll.settings',
      entityType: 'WorkSettings',
      entityId: uid(controlId),
    });
    return result;
  }
}
