import {
  Injectable,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { Types } from 'mongoose';
import {
  FinanceActor,
  FinanceHistoryService,
} from '../finance/finance-history.service';
import { FinanceService } from '../finance/finance.service';
import {
  FinanceEntryType,
  FinanceCurrency,
} from '../finance/finance.constants';
import { FinancePerson } from '../finance/schemas/finance-person.schema';
import {
  FinanceSettings,
  FINANCE_SETTINGS_ID,
} from '../finance/schemas/finance-settings.schema';
import { WorkStore, Row, uid, hash, by } from './store';
import { todayIn, day, month } from './calendar';
import { bad, conflict, fields, int, str, moneyRate } from './input';
type Payment = Row['slips'][number];
const recorded = (p: Payment) => ({
  paymentId: uid(p._id),
  entryId: uid(p.financeEntry),
  status: p.status,
});
function slip(p: Payment) {
  const { calendar, inputHash, termRevision, ...rest } = p.snapshot;
  return { ...rest, amount: p.amount, paidOn: p.paidOn, currency: 'BDT' };
}
export function blocked(r: Row) {
  if (r.paid) return 'paid';
  if (!r.activated) return 'pending-invite';
  if (r.calendar.month < r.profile.firstPayrollMonth!)
    return 'before-payroll-start';
  if (r.eligibility.from > r.calendar.today) return 'not-started';
  if (!r.snapshot.salary) return 'no-salary';
  if (r.employmentType === 'remote') {
    if (!r.calendar.expectedMinutes) return 'invalid-calendar';
    if (!r.state.approval) return 'not-approved';
  }
  return null;
}
@Injectable()
export class PayrollService {
  constructor(
    private readonly store: WorkStore,
    private readonly finance: FinanceService,
    private readonly history: FinanceHistoryService,
  ) {}
  get people() {
    return this.store.db.model<FinancePerson>('FinancePerson');
  }
  get rates() {
    return this.store.db.model<FinanceSettings>('FinanceSettings');
  }
  async mine(id: string) {
    const today = todayIn(),
      m = today.slice(0, 7);
    const [period, payments] = await Promise.all([
      this.store.period(m, id),
      this.store
        .model('PayrollPayment')
        .find({ user: id, status: 'paid' })
        .sort({ month: -1 })
        .lean(),
    ]);
    const row = period.rows[0];
    return {
      employmentType: row?.employmentType ?? null,
      salary: row?.snapshot.salary ?? null,
      current: { month: m, estimate: row?.estimate ?? null },
      payslips: payments.map(slip),
    };
  }
  async payslip(id: string, m: string) {
    const p = await this.store
      .model('PayrollPayment')
      .findOne({ user: id, month: month(m), status: 'paid' })
      .lean();
    if (!p) throw new NotFoundException('This payslip is unavailable.');
    return { payslip: slip(p) };
  }
  async list(id: string, m: string) {
    const [{ rows: members, calendar, ctrl }, people, rate, prior] =
      await Promise.all([
        this.store.period(m),
        this.people.find().select('name kind active').sort({ name: 1 }).lean(),
        this.rates.findById(FINANCE_SETTINGS_ID).lean(),
        this.store
          .model('PayrollPayment')
          .find({ status: 'paid', month: { $lt: m } })
          .select('user financePerson')
          .sort({ month: -1 })
          .lean(),
      ]);
    const totals = {
      due: 0,
      paid: 0,
      remaining: 0,
      people: members.length,
      paidPeople: 0,
      ready: 0,
      blocked: 0,
    };
    const rows = members.map((r) => {
      const isSelf = id === r.member._id,
        cause = blocked(r);
      if (r.paid) {
        totals.paid += r.paid.amount!;
        totals.paidPeople++;
      } else if (cause) totals.blocked++;
      else {
        totals.remaining += r.snapshot.computedAmount;
        if (!isSelf) totals.ready++;
      }
      const last = prior.find((p) => uid(p.user) === r.member._id);
      const suggested =
        people.find(
          (p) => p.active && uid(p._id) === uid(last?.financePerson),
        ) ??
        people.find(
          (p) =>
            p.active &&
            p.name.toLowerCase() === r.snapshot.userName.toLowerCase(),
        );
      return {
        user: r.member,
        isSelf,
        employmentType: r.employmentType,
        eligibility: r.eligibility,
        salary: r.snapshot.salary,
        calendar: r.calendar,
        revision: r.state.revision,
        calculationRevision: r.state.calculationRevision,
        submittedMinutes:
          r.employmentType === 'remote' ? r.totals.submittedMinutes : null,
        approvedMinutes: r.state.approval?.minutes ?? null,
        hourlyRate: r.snapshot.hourlyRate,
        computedAmount: r.snapshot.computedAmount,
        suggestedPerson: suggested ? uid(suggested._id) : null,
        payment: r.paid ? { ...recorded(r.paid), ...slip(r.paid) } : null,
        reversals: r.slips
          .filter((p) => p.status === 'voided')
          .map((p) => ({
            ...recorded(p),
            amount: p.amount,
            paidOn: p.paidOn,
            voidedAt: p.voidedAt,
            voidedByName: p.voidedBy?.byName,
            voidReason: p.voidReason,
          })),
        inputsChanged: r.state.inputsChanged,
        blocker: cause ?? (isSelf ? 'self' : null),
      };
    });
    totals.due = totals.paid + totals.remaining;
    return {
      month: m,
      calendar,
      financeRate: rate?.defaultRate ?? null,
      people,
      rows,
      totals,
      posting: ctrl.posting && ctrl.enabled,
    };
  }
  async pay(a: FinanceActor, id: string, m: string, raw: unknown) {
    month(m);
    const b = fields(
      raw,
      'requestId revision calculationRevision expectedAmount paidOn financePerson expectedRate rate adjustment adjustmentReason note',
    );
    const requestId = str(b.requestId, 36),
      person = str(b.financePerson, 24);
    if (
      !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(requestId) ||
      !Types.ObjectId.isValid(person)
    )
      bad('Confirm the payment and recipient.');
    const paidOn = day(b.paidOn),
      adjustment = int(
        b.adjustment === undefined ? 0 : b.adjustment,
        -1e9,
        1e9,
      ),
      adjustmentReason = str(b.adjustmentReason, 300, !adjustment),
      note = str(b.note, 500, true);
    const fingerprint = hash([
      id,
      m,
      int(b.revision),
      str(b.calculationRevision, 64),
      int(b.expectedAmount, 1, 1e9),
      paidOn,
      person,
      moneyRate(b.expectedRate),
      b.rate === undefined ? null : moneyRate(b.rate),
      adjustment,
      adjustmentReason,
      note,
    ]);
    await this.store.ready();
    const payments = this.store.model('PayrollPayment');
    const result = await this.history
      .save(a, async (s) => {
        await this.store.lock(a, s, 'post', id);
        const prior = await payments
          .findOne({ 'paidBy.user': a.id, requestId })
          .session(s)
          .lean();
        if (prior) {
          if (prior.fingerprint !== fingerprint)
            conflict('Request ID already used for another payment.');
          return {
            saved: { record: recorded(prior), fresh: false },
            row: null,
          };
        }
        const r = await this.store.one(m, id, s);
        const block = blocked(r);
        if (block) conflict('Payment blocked: ' + block);
        if (
          r.state.revision !== b.revision ||
          r.state.calculationRevision !== b.calculationRevision
        )
          conflict();
        if (paidOn < m + '-01' || paidOn > r.calendar.today)
          bad('Check the payment date.');
        const amount = int(r.snapshot.computedAmount + adjustment, 1, 1e9);
        if (amount !== b.expectedAmount) conflict();
        const rate = moneyRate(
          b.rate === undefined
            ? (await this.rates.findById(FINANCE_SETTINGS_ID).session(s))
                ?.defaultRate
            : b.rate,
        );
        if (rate !== b.expectedRate)
          conflict('Exchange rate changed. Review again.');
        if (
          !(await this.people.exists({ _id: person, active: true }).session(s))
        )
          bad('Choose an active Finance person.');
        const paymentId = new Types.ObjectId();
        const entry = await this.finance.addEntryIn(
          {
            type: FinanceEntryType.PAYOUT,
            currency: FinanceCurrency.BDT,
            amount,
            rate,
            date: paidOn,
            person,
            description:
              'Salary · ' + r.snapshot.userName.slice(0, 150) + ' · ' + m,
            note: [
              'Base BDT ' + r.snapshot.computedAmount,
              adjustment
                ? 'Adjustment ' + adjustment + ' (' + adjustmentReason + ')'
                : '',
              note,
            ]
              .filter(Boolean)
              .join(' · ')
              .slice(0, 1000),
          },
          a,
          s,
          { kind: 'payroll', payment: paymentId, month: m },
        );
        const [p] = await payments.create(
          [
            {
              _id: paymentId,
              user: id,
              month: m,
              paidBy: { user: a.id, name: a.name },
              amount,
              rate,
              paidOn,
              financeEntry: entry.saved._id,
              financePerson: person,
              note,
              status: 'paid',
              requestId,
              fingerprint,
              snapshot: {
                ...r.snapshot,
                adjustment,
                adjustmentReason: adjustmentReason || null,
              },
            },
          ],
          { session: s },
        );
        await this.store.advance(
          r,
          s,
          { payment: paymentId },
          { kind: 'paid', ...by(a), paymentId },
        );
        return { saved: { record: recorded(p), fresh: true }, row: entry.row };
      })
      .catch((e: unknown) => {
        if ((e as { code?: number }).code === 11000)
          conflict('Already recorded. Refresh payroll.');
        throw e;
      });
    if (result.fresh)
      await this.store.notice(
        id,
        'salary_paid',
        'Your payslip is available',
        '/portal/payslips/' + m,
      );
    return result.record;
  }
  async undo(a: FinanceActor, paymentId: string, raw: unknown) {
    const reason = str(fields(raw, 'reason').reason, 300);
    await this.store.ready();
    const result = await this.history.save(a, async (s) => {
      await this.store.lock(a, s, 'post');
      const model = this.store.model('PayrollPayment');
      const p = await model.findById(paymentId).session(s).lean();
      if (!p) throw new NotFoundException();
      const id = uid(p.user);
      if (uid(a.id) === id)
        throw new ForbiddenException(
          'Ask another partner admin to reverse your payment.',
        );
      if (p.status !== 'paid') conflict('Already reversed.');
      const r = await this.store.one(p.month, id, s);
      if (
        uid(r.record?.payment) !== paymentId ||
        uid(r.paid?._id) !== paymentId
      )
        conflict();
      const change = await this.finance.voidPayrollEntryIn(
        uid(p.financeEntry),
        paymentId,
        reason,
        a,
        s,
      );
      const update = await model.updateOne(
        { _id: p._id, status: 'paid' },
        {
          $set: {
            status: 'voided',
            voidedAt: new Date(),
            voidedBy: by(a),
            voidReason: reason,
          },
        },
        { session: s },
      );
      if (update.modifiedCount !== 1) conflict();
      await this.store.advance(
        r,
        s,
        { payment: null },
        { kind: 'payment_undone', paymentId, reason, ...by(a) },
      );
      return {
        saved: { id, record: { ...recorded(p), status: 'voided' } },
        row: change.row,
      };
    });
    await this.store.notice(
      result.id,
      'salary_payment_undone',
      'Your payment record was updated',
      '/portal/payslips',
    );
    return result.record;
  }
}
