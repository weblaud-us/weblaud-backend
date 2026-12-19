import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { User } from '../users/schemas/user.schema';
import { requirePartner } from '../work/access';
import { lockWork } from '../work/models';
import { FinanceHistoryQueryDto } from './dto/finance-query.dto';
import {
  FinanceAction,
  FinanceAudit,
  FinanceAuditDocument,
  FinanceSubject,
} from './schemas/finance-audit.schema';

/** Who is making a change. */
export interface FinanceActor {
  id?: Types.ObjectId;
  name: string;
  ip?: string;
}

/** Serialize against access changes, then recheck the actor on every transaction retry. */
export async function requireFinanceEditor(
  db: Connection,
  session: ClientSession,
  actor: FinanceActor,
): Promise<void> {
  await lockWork(db, session, 'account');
  const user = await db
    .model<User>(User.name)
    .findById(actor.id)
    .session(session);
  requirePartner(user, undefined, true);
}

export interface FinanceChange<T> {
  saved: T;
  /** What to record. Null when the save turned out to change nothing. */
  row: {
    action: FinanceAction;
    entity: FinanceSubject;
    entityId: Types.ObjectId;
    label: string;
    before: Record<string, unknown> | null;
    after: Record<string, unknown> | null;
    reason?: string;
  } | null;
}

export const unchanged = (before: object, after: object) =>
  JSON.stringify(before) === JSON.stringify(after);

@Injectable()
export class FinanceHistoryService {
  constructor(
    @InjectModel(FinanceAudit.name)
    private readonly model: Model<FinanceAuditDocument>,
  ) {}

  /**
   * Makes a change and records it in one transaction, so either both are saved
   * or neither is. Everything written in Finance goes through here.
   *
   * MongoDB runs `change` again if it collided with another save, so it has to
   * read what it needs inside, with the session it is given.
   */
  save<T>(
    actor: FinanceActor,
    change: (session: ClientSession) => Promise<FinanceChange<T>>,
  ): Promise<T> {
    return this.model.db.transaction(
      async (session) => {
        await requireFinanceEditor(this.model.db, session, actor);
        const { saved, row } = await change(session);
        if (row) {
          await this.model.create(
            [{ ...row, actor: actor.id, actorName: actor.name, ip: actor.ip }],
            { session },
          );
        }
        return saved;
      },
      { writeConcern: { w: 'majority' } },
    );
  }

  async list({ page, limit, entity }: FinanceHistoryQueryDto) {
    const filter = entity ? { entity } : {};
    const [items, total] = await Promise.all([
      this.model
        .find(filter)
        .select('-ip')
        .sort({ at: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      this.model.countDocuments(filter),
    ]);
    return {
      items,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  /** Everything that ever happened to one record, newest first. */
  forEntity(entityId: string) {
    return this.model
      .find({ entityId: new Types.ObjectId(entityId) })
      .select('-ip')
      .sort({ at: -1, _id: -1 })
      .lean();
  }
}
