import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Cron } from '@nestjs/schedule';
import { ClientSession, Model, Types } from 'mongoose';
import { month as validMonth, todayIn } from '../work/calendar';
import {
  type FinanceActor,
  FinanceHistoryService,
} from './finance-history.service';
import { FinanceAction, FinanceSubject } from './schemas/finance-audit.schema';
import { FinanceEntry } from './schemas/finance-entry.schema';
import { FinancePerson } from './schemas/finance-person.schema';
import { FinanceObligation } from './schemas/finance-obligation.schema';
import {
  FinanceMonth,
  FinancePublication,
} from './schemas/monthly-report.schema';
import {
  closedMonths,
  fingerprint,
  type Ledger,
  type MonthlyDetail,
  type MonthlySnapshot,
  type MonthlySummary,
  monthlySnapshot,
} from './monthly-report';

type Workspace = FinanceMonth & { _id: Types.ObjectId };
const missing = () => new NotFoundException('Monthly report not found.');
const versions = (n: number) => Array.from({ length: n }, (_, i) => n - i);
function summary(
  row: FinanceMonth,
  snapshot?: MonthlySnapshot,
): MonthlySummary {
  return {
    month: row.month,
    version: row.version,
    publishedAt: row.publishedAt,
    hasDraft: !!snapshot && row.hasDraft,
    blocked: snapshot?.issues.length ?? 0,
    stale: !!snapshot && !!row.digest && row.digest !== fingerprint(snapshot),
  };
}
function draft(row: FinanceMonth, snapshot: MonthlySnapshot): MonthlyDetail {
  return {
    ...summary(row, snapshot),
    ...snapshot,
    isDraft: true,
    commentary: row.commentary,
    revision: fingerprint([row.sequence, snapshot]),
    publisher: null,
    versions: versions(row.version),
  };
}

@Injectable()
export class MonthlyReportService implements OnApplicationBootstrap {
  private readonly log = new Logger(MonthlyReportService.name);
  constructor(
    @InjectModel(FinanceMonth.name)
    private readonly months: Model<FinanceMonth>,
    @InjectModel(FinancePublication.name)
    private readonly publications: Model<FinancePublication>,
    @InjectModel(FinanceEntry.name)
    private readonly entries: Model<FinanceEntry>,
    @InjectModel(FinancePerson.name)
    private readonly people: Model<FinancePerson>,
    @InjectModel(FinanceObligation.name)
    private readonly obligations: Model<FinanceObligation>,
    private readonly history: FinanceHistoryService,
  ) {}

  async onApplicationBootstrap() {
    await this.catchUp();
  }
  @Cron('5 0 * * *', { name: 'finance-month-end', timeZone: 'Asia/Dhaka' })
  async catchUp() {
    try {
      await this.prepareMonths();
    } catch (error) {
      this.log.error(
        'Monthly draft generation failed. The next daily run will retry.',
        error instanceof Error ? error.stack : undefined,
      );
    }
  }

  async prepareMonths(now = new Date()) {
    const first = await this.entries
      .findOne({ deletedAt: null, month: { $type: 'string' } })
      .select('month')
      .sort({ month: 1 })
      .lean();
    if (!first?.month) return;
    const closed = closedMonths(validMonth(first.month), now);
    const existing = new Set(await this.months.distinct('month'));
    for (const month of closed) {
      if (existing.has(month)) continue;
      // This is a live draft until the first review. Never overwrite notes or reopen a publication.
      try {
        await this.months.updateOne(
          { month },
          { $setOnInsert: { month } },
          { upsert: true, setDefaultsOnInsert: true, timestamps: false },
        );
      } catch (error) {
        if (
          (error as { code?: number }).code !== 11000 ||
          !(await this.months.exists({ month }))
        )
          throw error;
      }
    }
  }

  private async ledger(session: ClientSession | null = null): Promise<Ledger> {
    // Serial reads are required when these queries share the publishing transaction.
    const entries = await this.entries
      .find({ deletedAt: null })
      .select(
        'type amount currency rate month date category person description clientSource payerReviewRequired',
      )
      .sort({ month: 1, date: 1, _id: 1 })
      .session(session)
      .lean();
    const people = await this.people
      .find()
      .select('name kind active')
      .sort({ _id: 1 })
      .session(session)
      .lean();
    const obligations = await this.obligations
      .find()
      .sort({ month: 1, _id: 1 })
      .session(session)
      .lean();
    return { entries, people, obligations };
  }

  async archive(canEdit: boolean) {
    const rows = await this.months
      .find(canEdit ? {} : { version: { $gt: 0 } })
      .sort({ month: -1 })
      .lean();
    const ledger = canEdit && rows.length ? await this.ledger() : null;
    return {
      canEdit,
      items: rows.map((row) =>
        summary(row, ledger ? monthlySnapshot(row.month, ledger) : undefined),
      ),
    };
  }

  async get(
    month: string,
    canEdit: boolean,
    selector: { draft?: string; version?: number },
  ): Promise<MonthlyDetail> {
    validMonth(month);
    if (selector.draft && selector.version)
      throw new BadRequestException('Choose a draft or a published version.');
    if (selector.draft && !canEdit)
      throw new ForbiddenException('Only partner admins can read drafts.');
    const row = await this.months.findOne({ month }).lean();
    if (!row) throw missing();
    if (selector.draft) {
      if (!row.hasDraft) throw missing();
      return draft(row, monthlySnapshot(month, await this.ledger()));
    }
    const version = selector.version ?? row.version;
    if (!version || version > row.version) throw missing();
    const copy = await this.publications.findOne({ month, version }).lean();
    if (!copy) throw missing();
    const state = summary(
      row,
      canEdit ? monthlySnapshot(month, await this.ledger()) : undefined,
    );
    return {
      ...state,
      ...copy.snapshot,
      version,
      isDraft: false,
      revision: '',
      commentary: copy.commentary,
      publisher: copy.publisher,
      publishedAt: copy.publishedAt,
      versions: versions(row.version),
    };
  }

  async change(
    month: string,
    actor: FinanceActor,
    action: 'save' | 'publish' | 'revise',
    input?: { commentary: string; revision: string },
  ): Promise<MonthlyDetail> {
    if (validMonth(month) >= todayIn().slice(0, 7))
      throw new BadRequestException('The month must be complete.');
    return this.history.save<MonthlyDetail>(actor, async (session) => {
      const row: Workspace | null = await this.months
        .findOne({ month })
        .session(session)
        .lean();
      if (!row) throw missing();
      const snapshot = monthlySnapshot(month, await this.ledger(session));
      const view = draft(row, snapshot);
      if (action === 'revise') {
        if (!row.version || row.hasDraft)
          throw new ConflictException('A draft already exists.');
      } else if (!row.hasDraft || !input || input.revision !== view.revision) {
        throw new ConflictException(
          'The draft or ledger changed. Reload the report and check the latest figures.',
        );
      }
      const publish = action === 'publish';
      if (publish && (view.blocked || view.stale))
        throw new ConflictException(
          'Resolve outstanding entries and refresh the draft before publication.',
        );
      const next: Workspace = {
        ...row,
        sequence: row.sequence + 1,
        digest: fingerprint(snapshot),
        commentary: input?.commentary.trim() ?? row.commentary,
        hasDraft: !publish,
        version: row.version + (publish ? 1 : 0),
        publishedAt: publish ? new Date().toISOString() : row.publishedAt,
      };
      const { sequence, digest, commentary, hasDraft, version, publishedAt } =
        next;
      const result = await this.months.updateOne(
        { _id: row._id, sequence: row.sequence },
        {
          $set: {
            sequence,
            digest,
            commentary,
            hasDraft,
            version,
            publishedAt,
          },
        },
        { session },
      );
      if (!result.matchedCount)
        throw new ConflictException(
          'Reload the report to see the latest changes.',
        );
      if (publish) {
        await this.publications.create(
          [
            {
              month,
              version,
              commentary,
              publisher: actor.name,
              publishedAt,
              snapshot,
            },
          ],
          { session },
        );
      }
      const saved = draft(next, snapshot);
      if (publish)
        Object.assign(saved, {
          isDraft: false,
          revision: '',
          publisher: actor.name,
        });
      // The shared audit trail must never disclose private commentary or draft figures.
      return {
        saved,
        row: {
          action: publish ? FinanceAction.CREATED : FinanceAction.UPDATED,
          entity: FinanceSubject.REPORT,
          entityId: row._id,
          label: publish
            ? 'Published ' + month + ' · v' + version
            : (action === 'revise' ? 'Reopened ' : 'Reviewed ') + month,
          before: { version: row.version, sequence: row.sequence },
          after: { version, sequence, ...(publish ? { publishedAt } : {}) },
        },
      };
    });
  }
}
