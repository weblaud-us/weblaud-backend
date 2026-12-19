import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { FinanceAccess } from 'src/common/enum/finance-access.enum';
import { User, UserDocument } from 'src/modules/users/schemas/user.schema';
import { FinancePersonDto } from './dto/finance-setup.dto';
import { eligible, requirePartner } from '../work/access';
import {
  FinanceActor,
  FinanceHistoryService,
  unchanged,
} from './finance-history.service';
import { FINANCE_CATEGORIES } from './finance.constants';
import { FinanceAction, FinanceSubject } from './schemas/finance-audit.schema';
import {
  FinancePerson,
  FinancePersonDocument,
} from './schemas/finance-person.schema';
import {
  FINANCE_SETTINGS_ID,
  FinanceSettings,
  FinanceSettingsDocument,
} from './schemas/finance-settings.schema';

export const personSnapshot = ({
  name,
  kind,
  active,
  note,
}: Pick<FinancePerson, 'name' | 'kind' | 'active' | 'note'>) => ({
  name,
  kind,
  active,
  note,
});

const nameTaken = () =>
  new ConflictException('Someone with that name is already on the list.');

/** Two editors adding the same name at once: the unique index stops the second. */
function explainDuplicate(err: unknown): never {
  throw (err as { code?: number }).code === 11000 ? nameTaken() : err;
}

/** Everything around the entries: the people on the books, the default exchange rate, and who may open Finance. */
@Injectable()
export class FinanceSetupService {
  constructor(
    @InjectModel(FinancePerson.name)
    private readonly people: Model<FinancePersonDocument>,
    @InjectModel(FinanceSettings.name)
    private readonly settings: Model<FinanceSettingsDocument>,
    @InjectModel(User.name) private readonly users: Model<UserDocument>,
    private readonly history: FinanceHistoryService,
  ) {}

  /** What the entry form needs, in one call. */
  async get() {
    const [settings, people] = await Promise.all([
      this.settings.findById(FINANCE_SETTINGS_ID).lean(),
      this.people.find().sort({ name: 1 }).lean(),
    ]);
    return {
      defaultRate: settings?.defaultRate ?? null,
      categories: [...FINANCE_CATEGORIES, ...(settings?.extraCategories ?? [])],
      people,
    };
  }

  setDefaultRate(
    defaultRate: number,
    actor: FinanceActor,
    addCategory?: string,
  ) {
    return this.history.save(actor, async (session) => {
      const current = await this.settings
        .findById(FINANCE_SETTINGS_ID)
        .session(session)
        .lean();
      const existing = current?.extraCategories ?? [];
      if (
        addCategory &&
        [...FINANCE_CATEGORIES, ...existing].some(
          (name) => name.toLowerCase() === addCategory.toLowerCase(),
        )
      )
        throw new ConflictException('That category already exists.');
      const before = {
        defaultRate: current?.defaultRate ?? null,
        ...(addCategory ? { extraCategories: existing } : {}),
      };
      const after = {
        defaultRate,
        ...(addCategory ? { extraCategories: [...existing, addCategory] } : {}),
      };
      if (unchanged(before, after)) return { saved: after, row: null };

      await this.settings.updateOne(
        { _id: FINANCE_SETTINGS_ID },
        { $set: after },
        { upsert: true, session },
      );
      return {
        saved: after,
        row: {
          action: FinanceAction.UPDATED,
          entity: FinanceSubject.SETTINGS,
          entityId: FINANCE_SETTINGS_ID,
          label: addCategory
            ? 'Finance settings'
            : 'Exchange rate for new entries',
          before,
          after,
        },
      };
    });
  }

  createPerson(dto: FinancePersonDto, actor: FinanceActor) {
    return this.history
      .save(actor, async (session) => {
        await this.assertNameFree(dto.name, session);
        const [person] = await this.people.create([{ ...dto }], { session });
        return {
          saved: person,
          row: {
            action: FinanceAction.CREATED,
            entity: FinanceSubject.PERSON,
            entityId: person._id,
            label: person.name,
            before: null,
            after: personSnapshot(person),
          },
        };
      })
      .catch(explainDuplicate);
  }

  updatePerson(id: string, dto: FinancePersonDto, actor: FinanceActor) {
    return this.history
      .save(actor, async (session) => {
        const person = await this.people.findById(id).session(session);
        if (!person) throw new NotFoundException('Person not found');
        await this.assertNameFree(dto.name, session, id);

        const before = personSnapshot(person);
        person.set({
          name: dto.name,
          kind: dto.kind,
          active: dto.active ?? person.active,
          note: dto.note ?? person.note,
        });
        const after = personSnapshot(person);
        if (unchanged(before, after)) return { saved: person, row: null };

        await person.save({ session });
        return {
          saved: person,
          row: {
            action: FinanceAction.UPDATED,
            entity: FinanceSubject.PERSON,
            entityId: person._id,
            label: person.name,
            before,
            after,
          },
        };
      })
      .catch(explainDuplicate);
  }

  setAccess(userId: string, isPartner: boolean, actor: FinanceActor) {
    return this.history.save(actor, async (session) => {
      const current = await this.users.findById(actor.id).session(session);
      requirePartner(current, userId, true);
      const user = await this.users.findById(userId).session(session);
      if (!user) throw new NotFoundException('User not found');
      if (!eligible(user.role) || !user.isActive)
        throw new BadRequestException(
          'Choose an active employee, manager or admin.',
        );
      const before = { isPartner: !!user.isPartner },
        after = { isPartner };
      const saved = { _id: userId, isPartner };
      if (unchanged(before, after)) return { saved, row: null };
      await this.users.updateOne(
        { _id: user._id },
        { $set: { isPartner, financeAccess: FinanceAccess.NONE } },
        { session },
      );
      return {
        saved,
        row: {
          action: FinanceAction.UPDATED,
          entity: FinanceSubject.ACCESS,
          entityId: user._id as Types.ObjectId,
          label: user.firstName + ' ' + user.lastName,
          before,
          after,
        },
      };
    });
  }

  /** Ignores capitals, like the unique index behind it. */
  private async assertNameFree(
    name: string,
    session: ClientSession,
    exceptId?: string,
  ) {
    const taken = await this.people
      .findOne({ name, ...(exceptId ? { _id: { $ne: exceptId } } : {}) })
      .collation({ locale: 'en', strength: 2 })
      .session(session)
      .lean();
    if (taken) throw nameTaken();
  }
}
