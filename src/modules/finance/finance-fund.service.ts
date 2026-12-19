import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  FinanceObligationDto,
  FinanceSettlementDto,
} from './dto/finance-fund.dto';
import { fundLedger, matchesObligation, obligationAt } from './finance-fund';
import { FinanceActor, FinanceHistoryService } from './finance-history.service';
import { roundMoney, toMoney } from './finance-report';
import { FinanceAction, FinanceSubject } from './schemas/finance-audit.schema';
import { FinanceEntry } from './schemas/finance-entry.schema';
import { FinanceObligation } from './schemas/finance-obligation.schema';
import { FinancePerson } from './schemas/finance-person.schema';

function snapshot(item: FinanceObligation) {
  return {
    kind: item.kind,
    description: item.description,
    person: item.person ? String(item.person) : null,
    month: item.month,
    amount: item.amount,
    currency: item.currency,
    rate: item.rate,
    note: item.note,
    settledMonth: item.settledMonth,
    settlementNote: item.settlementNote,
    payments: item.payments.map(String),
  };
}

@Injectable()
export class FinanceFundService {
  constructor(
    @InjectModel(FinanceObligation.name)
    private readonly obligations: Model<FinanceObligation>,
    @InjectModel(FinanceEntry.name)
    private readonly entries: Model<FinanceEntry>,
    @InjectModel(FinancePerson.name)
    private readonly people: Model<FinancePerson>,
    private readonly history: FinanceHistoryService,
  ) {}

  async get() {
    const [entries, items] = await Promise.all([
      this.entries
        .find({ deletedAt: null })
        .select('date month description person type amount currency rate')
        .lean(),
      this.obligations.find().sort({ month: -1, _id: -1 }).lean(),
    ]);
    const linked = new Set(items.flatMap((item) => item.payments.map(String)));
    const obligations = items.map((item) => {
      const state = obligationAt(item, entries);
      const candidates = !state.settled
        ? entries
            .filter(
              (entry) =>
                !linked.has(String(entry._id)) &&
                matchesObligation(item, state.remaining, entry),
            )
            .map((entry) => entry._id)
        : [];
      return { ...item, ...state, candidates };
    });
    const outstanding = (kind: 'contribution' | 'advance') =>
      roundMoney(
        obligations.reduce(
          (sum, item) => {
            if (item.kind !== kind) return sum;
            const value = toMoney({
              amount: item.remaining,
              rate: item.rate,
              currency: item.currency,
            });
            return { bdt: sum.bdt + value.bdt, usd: sum.usd + value.usd };
          },
          { bdt: 0, usd: 0 },
        ),
      );
    return {
      ...fundLedger(entries),
      obligations,
      contributionsDue: outstanding('contribution'),
      advancesDue: outstanding('advance'),
    };
  }

  create(dto: FinanceObligationDto, actor: FinanceActor) {
    return this.history.save(actor, async (session) => {
      if (dto.kind !== 'note' && (!dto.person || dto.amount <= 0)) {
        throw new BadRequestException(
          'Choose a person and enter an amount above zero.',
        );
      }
      if (
        dto.person &&
        !(await this.people.exists({ _id: dto.person }).session(session))
      ) {
        throw new BadRequestException('Choose a person from the list.');
      }
      const [saved] = await this.obligations.create(
        [
          {
            kind: dto.kind,
            description: dto.description,
            month: dto.month,
            person: dto.person ? new Types.ObjectId(dto.person) : null,
            amount: dto.amount,
            currency: dto.currency,
            rate: dto.rate,
            note: dto.note ?? '',
          },
        ],
        { session },
      );
      return {
        saved,
        row: {
          action: FinanceAction.CREATED,
          entity: FinanceSubject.OBLIGATION,
          entityId: saved._id,
          label: saved.description,
          before: null,
          after: snapshot(saved),
        },
      };
    });
  }

  settle(id: string, dto: FinanceSettlementDto, actor: FinanceActor) {
    return this.history.save(actor, async (session) => {
      const item = await this.obligations.findById(id).session(session);
      if (!item) throw new NotFoundException('Fund item not found.');
      if (item.version !== dto.version) {
        throw new ConflictException(
          'This item changed. Refresh before continuing.',
        );
      }
      const before = snapshot(item);
      const linked = await this.entries
        .find({ _id: { $in: item.payments } })
        .session(session)
        .lean();
      const { settled, remaining } = obligationAt(item, linked);
      if (dto.operation !== 'link' && !dto.reason) {
        throw new BadRequestException(
          'Explain the change for Finance history.',
        );
      }
      switch (dto.operation) {
        case 'link': {
          if (settled || !dto.payment)
            throw new BadRequestException('Choose a payment for an open item.');
          const payment = await this.entries
            .findById(dto.payment)
            .session(session)
            .lean();
          if (!payment || !matchesObligation(item, remaining, payment)) {
            throw new BadRequestException(
              'Choose a matching payment within the outstanding amount.',
            );
          }
          // FinanceHistoryService serializes all Finance changes against the same account lock.
          if (
            await this.obligations
              .exists({ payments: payment._id })
              .session(session)
          ) {
            throw new ConflictException(
              'That payment has already been linked.',
            );
          }
          item.payments.push(payment._id);
          break;
        }
        case 'unlink': {
          const index = item.payments.findIndex(
            (p) => String(p) === dto.payment,
          );
          if (index === -1)
            throw new BadRequestException('Choose a linked payment.');
          item.payments.splice(index, 1);
          break;
        }
        case 'close':
          if (
            settled ||
            !dto.month ||
            dto.month < item.month ||
            linked.some((e) => e.month && e.month > dto.month!)
          ) {
            throw new BadRequestException(
              'Choose an open item and a month no earlier than the item and its payments.',
            );
          }
          item.settledMonth = dto.month;
          item.settlementNote = dto.reason!;
          break;
        case 'reopen':
          if (!item.settledMonth)
            throw new BadRequestException('This item has no manual closure.');
          item.settledMonth = null;
          item.settlementNote = '';
          break;
      }
      item.version++;
      await item.save({ session });
      return {
        saved: item,
        row: {
          action: FinanceAction.UPDATED,
          entity: FinanceSubject.OBLIGATION,
          entityId: item._id,
          label: item.description,
          before,
          after: snapshot(item),
          reason: dto.reason || 'Linked an existing ledger transaction.',
        },
      };
    });
  }
}
