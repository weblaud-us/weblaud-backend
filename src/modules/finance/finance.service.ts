import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Response } from 'express';
import { format } from 'fast-csv';
import { ClientSession, FilterQuery, Model, Types } from 'mongoose';
import { sanitizeCsvRow } from 'src/common/utils/csv.util';
import {
  DeleteFinanceEntryDto,
  FinanceEntryDto,
  RestoreFinanceEntryDto,
  UpdateFinanceEntryDto,
} from './dto/finance-entry.dto';
import { FinanceEntryFilterDto } from './dto/finance-query.dto';
import {
  FinanceActor,
  FinanceHistoryService,
  unchanged,
} from './finance-history.service';
import {
  buildFinanceReport,
  Money,
  roundMoney,
  sumMoney,
  toMoney,
} from './finance-report';
import {
  FinanceSettings,
  FINANCE_SETTINGS_ID,
} from './schemas/finance-settings.schema';
import { day } from '../work/calendar';
import {
  FINANCE_CATEGORIES,
  FinanceEntryType,
  PERSON_REQUIRED,
} from './finance.constants';
import { FinanceAction, FinanceSubject } from './schemas/finance-audit.schema';
import {
  FinanceEntry,
  FinanceEntryDocument,
} from './schemas/finance-entry.schema';
import {
  FinancePerson,
  FinancePersonDocument,
} from './schemas/finance-person.schema';

type EntryFields = Pick<
  FinanceEntry,
  | 'type'
  | 'amount'
  | 'currency'
  | 'rate'
  | 'month'
  | 'date'
  | 'description'
  | 'category'
  | 'person'
  | 'note'
  | 'source'
  | 'clientSource'
  | 'payerReviewRequired'
  | 'importSource'
>;

type NamedPerson = { _id: Types.ObjectId; name: string };

type EntryWithPerson = Omit<FinanceEntry, 'person'> & {
  _id: Types.ObjectId;
  person: NamedPerson | null;
};

/** An entry as the API returns it: with the person's name, and its value in both currencies. */
export type FinanceEntryView = EntryWithPerson & { value: Money };

const YEAR_MS = 366 * 24 * 60 * 60 * 1000;

const CSV_COLUMNS = [
  'Date',
  'Month',
  'Type',
  'Description',
  'Client / source',
  'Category',
  'Person',
  'Amount',
  'Currency',
  'BDT per USD',
  'In BDT',
  'In USD',
  'Note',
  'Deleted because',
];

/** An entry as the history shows it: plain values, and the person by name. */
export function entrySnapshot(entry: EntryFields, personName: string | null) {
  return {
    type: entry.type,
    description: entry.description,
    amount: entry.amount,
    currency: entry.currency,
    rate: entry.rate,
    month: entry.month ?? null,
    date: entry.date ? entry.date.toISOString().slice(0, 10) : null,
    category: entry.category ?? null,
    person: personName,
    note: entry.note ?? '',
    ...(entry.clientSource ? { clientSource: entry.clientSource } : {}),
    ...(entry.payerReviewRequired ? { payerReviewRequired: true } : {}),
    ...(entry.importSource ? { importSource: entry.importSource } : {}),
    ...(entry.source ? { source: entry.source } : {}),
  };
}

/** Dates are stored as midnight UTC, like every other calendar date here. */
function readDate(value: string, monthOnly = false) {
  const date = new Date(`${value}T00:00:00.000Z`);
  const exists =
    !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
  // Catches a mistyped year such as 2062 before it lands in a report.
  if (
    !exists ||
    value < '2020-01-01' ||
    date.getTime() > Date.now() + YEAR_MS
  ) {
    throw new BadRequestException('Check the date. That one looks wrong.');
  }
  return { month: value.slice(0, 7), date: monthOnly ? null : date };
}

// A month-only entry matches a custom range only when the entire month is covered.
function dateBounds(from?: string, to?: string) {
  const start = from ? new Date(day(from) + 'T00:00:00Z') : null;
  const end = to ? new Date(day(to) + 'T00:00:00Z') : null;
  if (start && end && start > end)
    throw new BadRequestException('Start date must be before the end date.');
  const firstMonth = start
    ? new Date(
        Date.UTC(
          start.getUTCFullYear(),
          start.getUTCMonth() + (start.getUTCDate() === 1 ? 0 : 1),
          1,
        ),
      )
        .toISOString()
        .slice(0, 7)
    : '0000-01';
  const lastMonth = end
    ? new Date(
        Date.UTC(
          end.getUTCFullYear(),
          end.getUTCMonth() +
            (new Date(+end + 86400000).getUTCDate() === 1 ? 0 : -1),
          1,
        ),
      )
        .toISOString()
        .slice(0, 7)
    : '9999-12';
  return { start, end, firstMonth, lastMonth };
}

const withValue = (entry: EntryWithPerson): FinanceEntryView => ({
  ...entry,
  value: roundMoney(toMoney(entry)),
});

const isMoneyIn = ({ type }: { type: FinanceEntryType }) =>
  type === FinanceEntryType.INCOME || type === FinanceEntryType.CONTRIBUTION;

@Injectable()
export class FinanceService {
  constructor(
    @InjectModel(FinanceEntry.name)
    private readonly entries: Model<FinanceEntryDocument>,
    @InjectModel(FinancePerson.name)
    private readonly people: Model<FinancePersonDocument>,
    private readonly history: FinanceHistoryService,
  ) {}

  /** Adds up every entry each time. There are a few hundred a year, and no stored total that could drift from them. */
  async report(year?: string, from?: string, to?: string) {
    const [entries, people] = await Promise.all([
      this.entries
        .find({ deletedAt: null })
        .select(
          'type amount currency rate date month category person payerReviewRequired',
        )
        .lean(),
      this.people.find().lean(),
    ]);
    const report = buildFinanceReport(entries, people, year ?? 'all');
    if (!from && !to) return report;
    const bounds = dateBounds(from, to);
    const filtered = entries.filter((e) =>
      e.date
        ? (!bounds.start || e.date >= bounds.start) &&
          (!bounds.end || e.date <= bounds.end)
        : e.month &&
          e.month >= bounds.firstMonth &&
          e.month <= bounds.lastMonth,
    );
    const period = buildFinanceReport(filtered, people);
    return {
      ...report,
      period: 'custom',
      flows: period.flows,
      months: period.months,
      categories: period.categories,
    };
  }

  private filterFor(query: FinanceEntryFilterDto): FilterQuery<FinanceEntry> {
    const and: FilterQuery<FinanceEntry>[] = [
      { deletedAt: query.show === 'deleted' ? { $ne: null } : null },
    ];
    if (query.from || query.to) {
      const { start, end, firstMonth, lastMonth } = dateBounds(
        query.from,
        query.to,
      );
      and.push({
        $or: [
          {
            date: { ...(start && { $gte: start }), ...(end && { $lte: end }) },
          },
          { date: null, month: { $gte: firstMonth, $lte: lastMonth } },
        ],
      });
    }
    if (query.show === 'review')
      and.push({ $or: [{ month: null }, { payerReviewRequired: true }] });
    if (query.type) and.push({ type: query.type });
    if (query.category) and.push({ category: query.category });
    if (query.person === 'company') {
      and.push({ type: FinanceEntryType.EXPENSE, person: null });
    } else if (query.person) {
      and.push({ person: new Types.ObjectId(query.person) });
    }
    if (query.show === 'undated') and.push({ month: null });
    if (query.period?.length === 4) {
      and.push({
        month: { $gte: `${query.period}-01`, $lte: `${query.period}-12` },
      });
    } else if (query.period) {
      and.push({ month: query.period });
    }
    const text = query.q?.trim();
    if (text) {
      const literal = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const pattern = new RegExp(literal, 'i');
      and.push({
        $or: [
          { description: pattern },
          { note: pattern },
          { clientSource: pattern },
        ],
      });
    }
    return { $and: and };
  }

  private find(query: FinanceEntryFilterDto) {
    return this.entries
      .find(this.filterFor(query))
      .sort(
        query.show === 'deleted'
          ? { deletedAt: -1, _id: -1 }
          : { month: -1, date: -1, _id: -1 },
      )
      .populate('person', 'name');
  }

  async listEntries(query: FinanceEntryFilterDto) {
    const { page, limit } = query;
    const [items, matching] = await Promise.all([
      this.find(query)
        .skip((page - 1) * limit)
        .limit(limit)
        .lean<EntryWithPerson[]>(),
      this.entries
        .find(this.filterFor(query))
        .select('type amount currency rate')
        .lean(),
    ]);
    const total = matching.length;
    return {
      items: items.map(withValue),
      // Of everything that matches, not just this page.
      totals: {
        in: roundMoney(sumMoney(matching.filter(isMoneyIn))),
        out: roundMoney(sumMoney(matching.filter((e) => !isMoneyIn(e)))),
      },
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  /** The same entries as the list, all pages of it. */
  async exportCsv(query: FinanceEntryFilterDto, res: Response) {
    const rows = await this.find(query).lean<EntryWithPerson[]>();

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      'attachment; filename=weblaud-finance.csv',
    );
    const csv = format({
      headers: CSV_COLUMNS,
      alwaysWriteHeaders: true,
      writeBOM: true, // or Excel doesn't read the file as UTF-8
    });
    csv.pipe(res);
    for (const row of rows) {
      const { value } = withValue(row);
      const paidByCompany =
        row.type === FinanceEntryType.EXPENSE ? 'Company' : '';
      csv.write(
        sanitizeCsvRow({
          Date: row.date?.toISOString().slice(0, 10),
          Month: row.month,
          Type: row.type,
          Description: row.description,
          'Client / source': row.clientSource ?? '',
          Category: row.category,
          Person: row.person?.name ?? paidByCompany,
          Amount: row.amount,
          Currency: row.currency,
          'BDT per USD': row.rate,
          'In BDT': value.bdt,
          'In USD': value.usd,
          Note: row.note,
          'Deleted because': row.deleteReason,
        }),
      );
    }
    csv.end();
  }

  async getEntry(id: string) {
    const [entry, history] = await Promise.all([
      this.entries
        .findById(id)
        .populate('person', 'name')
        .lean<EntryWithPerson>(),
      this.history.forEntity(id),
    ]);
    if (!entry) throw new NotFoundException('Entry not found');
    return { entry: withValue(entry), history };
  }

  createEntry(dto: FinanceEntryDto, actor: FinanceActor) {
    return this.history.save(actor, (session) =>
      this.addEntryIn(dto, actor, session),
    );
  }
  async addEntryIn(
    dto: FinanceEntryDto,
    actor: FinanceActor,
    session: ClientSession,
    source?: FinanceEntry['source'],
  ) {
    const by = { user: actor.id, name: actor.name };
    const { fields, personName } = await this.checkEntry(dto, session);
    const [entry] = await this.entries.create(
      [
        {
          ...fields,
          ...(source ? { source } : {}),
          createdBy: by,
          updatedBy: by,
        },
      ],
      { session },
    );
    return {
      saved: entry,
      row: {
        action: FinanceAction.CREATED,
        entity: FinanceSubject.ENTRY,
        entityId: entry._id,
        label: entry.description,
        before: null,
        after: entrySnapshot(entry, personName),
      },
    };
  }

  async voidPayrollEntryIn(
    id: string,
    paymentId: string,
    reason: string,
    actor: FinanceActor,
    session: ClientSession,
  ) {
    const entry = await this.entries.findById(id).session(session);
    if (
      !entry ||
      entry.type !== FinanceEntryType.PAYOUT ||
      entry.source?.kind !== 'payroll' ||
      String(entry.source.payment) !== paymentId ||
      entry.deletedAt
    )
      throw this.changedMeanwhile();
    const saved = await this.applyChange(
      entry,
      {
        deletedAt: new Date(),
        deletedBy: { user: actor.id, name: actor.name },
        deleteReason: reason,
      },
      actor,
      session,
    );
    return {
      saved,
      row: {
        action: FinanceAction.DELETED,
        entity: FinanceSubject.ENTRY,
        entityId: saved._id,
        label: saved.description,
        before: entrySnapshot(saved, await this.personName(saved, session)),
        after: null,
        reason,
      },
    };
  }

  updateEntry(id: string, dto: UpdateFinanceEntryDto, actor: FinanceActor) {
    return this.history.save(actor, async (session) => {
      const current = await this.entryToChange(id, dto.version, session);
      if (current.deletedAt) {
        throw new ConflictException(
          'This entry was deleted. Restore it before you edit it.',
        );
      }
      const { fields, personName } = await this.checkEntry(
        dto,
        session,
        current,
      );
      const before = entrySnapshot(
        current,
        await this.personName(current, session),
      );
      const after = entrySnapshot(fields, personName);
      if (unchanged(before, after)) return { saved: current, row: null };

      const saved = await this.applyChange(current, fields, actor, session);
      return {
        saved,
        row: {
          action: FinanceAction.UPDATED,
          entity: FinanceSubject.ENTRY,
          entityId: saved._id,
          label: saved.description,
          before,
          after,
        },
      };
    });
  }

  /** Takes the entry out of every total. It stays in the database, with the reason, and can be restored. */
  deleteEntry(id: string, dto: DeleteFinanceEntryDto, actor: FinanceActor) {
    return this.history.save(actor, async (session) => {
      const current = await this.entryToChange(id, dto.version, session);
      if (current.deletedAt) {
        throw new ConflictException('This entry was already deleted.');
      }
      const saved = await this.applyChange(
        current,
        {
          deletedAt: new Date(),
          deletedBy: { user: actor.id, name: actor.name },
          deleteReason: dto.reason,
        },
        actor,
        session,
      );
      return {
        saved,
        row: {
          action: FinanceAction.DELETED,
          entity: FinanceSubject.ENTRY,
          entityId: saved._id,
          label: saved.description,
          before: entrySnapshot(saved, await this.personName(saved, session)),
          after: null,
          reason: dto.reason,
        },
      };
    });
  }

  restoreEntry(id: string, dto: RestoreFinanceEntryDto, actor: FinanceActor) {
    return this.history.save(actor, async (session) => {
      const current = await this.entryToChange(id, dto.version, session);
      if (!current.deletedAt) {
        throw new ConflictException('This entry was already restored.');
      }
      const saved = await this.applyChange(
        current,
        { deletedAt: null, deletedBy: null, deleteReason: null },
        actor,
        session,
      );
      return {
        saved,
        row: {
          action: FinanceAction.RESTORED,
          entity: FinanceSubject.ENTRY,
          entityId: saved._id,
          label: saved.description,
          before: null,
          after: entrySnapshot(saved, await this.personName(saved, session)),
        },
      };
    });
  }

  private async entryToChange(
    id: string,
    version: number,
    session: ClientSession,
  ) {
    const entry = await this.entries.findById(id).session(session);
    if (!entry) throw new NotFoundException('Entry not found');
    if (entry.source)
      throw new ConflictException(
        'Recorded by Payroll. Undo this payment in Payroll.',
      );
    if (
      await this.entries.db
        .collection('financeobligations')
        .findOne({ payments: entry._id }, { session })
    ) {
      throw new ConflictException(
        'Remove the payment link in Company Fund before changing this entry.',
      );
    }
    if (entry.version !== version) throw this.changedMeanwhile();
    return entry;
  }

  private async applyChange(
    current: FinanceEntryDocument,
    change: Partial<FinanceEntry>,
    actor: FinanceActor,
    session: ClientSession,
  ) {
    const saved = await this.entries.findOneAndUpdate(
      { _id: current._id, version: current.version },
      {
        $set: { ...change, updatedBy: { user: actor.id, name: actor.name } },
        $inc: { version: 1 },
      },
      { new: true, runValidators: true, session },
    );
    if (!saved) throw this.changedMeanwhile();
    return saved;
  }

  private changedMeanwhile() {
    return new ConflictException(
      'Someone else changed this entry after you opened it. Reload the page to see the latest version, then try again.',
    );
  }

  private async personName(
    entry: Pick<FinanceEntry, 'person'>,
    session: ClientSession,
  ): Promise<string | null> {
    if (!entry.person) return null;
    const person = await this.people
      .findById(entry.person)
      .session(session)
      .lean();
    return person?.name ?? null;
  }

  /** Checks what each type needs, and drops what it has no use for. */
  private async checkEntry(
    dto: FinanceEntryDto,
    session: ClientSession,
    current?: FinanceEntryDocument,
  ): Promise<{ fields: EntryFields; personName: string | null }> {
    const isExpense = dto.type === FinanceEntryType.EXPENSE;
    const personMissing = PERSON_REQUIRED[dto.type];
    if (personMissing && !dto.person) {
      throw new BadRequestException(personMissing);
    }
    if (isExpense && !dto.category) {
      throw new BadRequestException('Choose a category.');
    }

    if (
      isExpense &&
      dto.category &&
      !(FINANCE_CATEGORIES as readonly string[]).includes(dto.category)
    ) {
      const settings = await this.entries.db
        .model<FinanceSettings>(FinanceSettings.name)
        .findById(FINANCE_SETTINGS_ID)
        .session(session)
        .lean();
      if (!settings?.extraCategories?.includes(dto.category))
        throw new BadRequestException('Choose a category from the list.');
    }
    if (current?.payerReviewRequired && !dto.confirmPayer)
      throw new BadRequestException(
        'Confirm who paid this expense before saving.',
      );
    let person: NamedPerson | null = null;
    if (dto.person && (isExpense || personMissing)) {
      person = await this.people.findById(dto.person).session(session).lean();
      if (!person) {
        throw new BadRequestException('Choose a person from the list.');
      }
    }

    // Some entries came from the spreadsheet without a month. Those may be
    // corrected before anyone knows the date; nothing else may go without one.
    const mayBeUndated = current !== undefined && !current.month;
    if (!dto.date && !mayBeUndated) {
      throw new BadRequestException('Choose a date.');
    }

    return {
      fields: {
        type: dto.type,
        amount: dto.amount,
        currency: dto.currency,
        rate: dto.rate,
        ...(dto.date
          ? readDate(dto.date, dto.monthOnly)
          : { month: null, date: null }),
        description: dto.description,
        ...(dto.type === FinanceEntryType.INCOME || current?.clientSource
          ? {
              clientSource:
                dto.type === FinanceEntryType.INCOME
                  ? dto.clientSource?.trim() || null
                  : null,
            }
          : {}),
        ...(current?.payerReviewRequired ? { payerReviewRequired: false } : {}),
        ...(current?.importSource
          ? { importSource: current.importSource }
          : {}),
        category: isExpense ? (dto.category ?? null) : null,
        person: person?._id ?? null,
        note: dto.note ?? '',
      },
      personName: person?.name ?? null,
    };
  }
}
