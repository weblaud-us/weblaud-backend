import { Injectable, ForbiddenException } from '@nestjs/common';
import { Types } from 'mongoose';
import { Role } from '../../common/enum/user.role.enum';
import type { User } from '../users/schemas/user.schema';
import type { ActionRow } from '../dashboard/today';
import { day, todayIn } from './calendar';
import { bad, conflict, fields, revision, str } from './input';
import {
  designatedAdmin,
  memberName,
  objectKey,
  SelfService,
  staffOnly,
} from './self-service';
import { WorkStore } from './store';
type State = 'active' | 'submitted' | 'changes' | 'completed';
type Note = { by: string; name: string; at: Date; state: State; text: string };
type Goal = {
  _id: Types.ObjectId;
  owner: string;
  employee: string;
  reviewer: string;
  reviewerName: string;
  title: string;
  due: string;
  state: State;
  revision: number;
  notes: Note[];
  remindOn?: string;
  updatedAt: Date;
};
@Injectable()
export class ReviewsService {
  constructor(
    private store: WorkStore,
    private staff: SelfService,
  ) {}
  private get goals() {
    return this.store.db.db!.collection<Goal>('privategoals');
  }
  private scope(u: User) {
    staffOnly(u);
    const id = String(u._id);
    return {
      $or: [
        { owner: id },
        ...(u.role === Role.ADMIN ? [{ reviewer: id }] : []),
      ],
    };
  }
  async list(u: User) {
    const [goals, people] = await Promise.all([
      this.goals.find(this.scope(u)).sort({ updatedAt: -1 }).toArray(),
      this.staff.directory(u),
    ]);
    return {
      goals: goals as Goal[],
      admins: people.filter((p) => p.role === Role.ADMIN),
      today: todayIn(),
    };
  }
  async create(u: User, raw: unknown) {
    staffOnly(u);
    const b = fields(raw, 'title text due reviewer requestId reminder'),
      owner = String(u._id),
      due = day(b.due);
    if (due < todayIn()) bad('Choose a current or future review date.');
    const reviewer = await designatedAdmin(this.store, b.reviewer, owner);
    const now = new Date(),
      note: Note = {
        by: owner,
        name: memberName(u),
        at: now,
        state: 'active',
        text: str(b.text, 3000),
      };
    try {
      await this.goals.insertOne({
        _id: new Types.ObjectId(objectKey(b.requestId)),
        owner,
        employee: memberName(u),
        ...reviewer,
        title: str(b.title, 160),
        due,
        state: 'active',
        revision: 0,
        notes: [note],
        updatedAt: now,
        ...(b.reminder === 'on' && { remindOn: due }),
      });
    } catch (e) {
      if (e.code === 11000) conflict('This goal was already created.');
      throw e;
    }
    return { ok: true };
  }
  async change(u: User, raw: unknown) {
    const b = fields(raw, 'id revision state text days'),
      actor = String(u._id);
    const gate = {
      ...this.scope(u),
      _id: new Types.ObjectId(objectKey(b.id)),
      revision: revision(b.revision),
    };
    const goal = await this.goals.findOne(gate);
    if (!goal || goal.state === 'completed')
      conflict('This goal is unavailable or has changed.');
    const isOwner = actor === goal.owner;
    if (isOwner === (goal.state === 'submitted'))
      throw new ForbiddenException('Waiting for the other participant.');
    if (b.days !== undefined) {
      const days = revision(b.days);
      if (![0, 1, 3, 7].includes(days)) bad('Choose a reminder interval.');
      const when = new Date(Date.parse(todayIn()) + 86400000 * days)
        .toISOString()
        .slice(0, 10);
      const r = await this.goals.updateOne(gate, {
        $inc: { revision: 1 },
        ...(days ? { $set: { remindOn: when } } : { $unset: { remindOn: '' } }),
      });
      if (!r.modifiedCount) conflict();
      return { ok: true };
    }
    const state = str(b.state, 20) as State;
    if (
      isOwner
        ? state !== 'submitted'
        : !['changes', 'completed'].includes(state)
    )
      bad('Invalid goal transition.');
    const now = new Date(),
      note = {
        by: actor,
        name: memberName(u),
        at: now,
        state,
        text: str(b.text, 3000),
      };
    const result = await this.goals.updateOne(gate, {
      $set: { state, updatedAt: now },
      $unset: { remindOn: '' },
      $inc: { revision: 1 },
      $push: { notes: note },
    });
    if (!result.modifiedCount) conflict();
    return { ok: true };
  }
  async reminders(u: User, base: string, today: string): Promise<ActionRow[]> {
    const rows: ActionRow[] = [],
      actor = String(u._id);
    const goals = await this.goals
      .find(
        { ...this.scope(u), state: { $ne: 'completed' } },
        {
          projection: {
            owner: 1,
            reviewer: 1,
            remindOn: 1,
            state: 1,
            due: 1,
            updatedAt: 1,
          },
        },
      )
      .toArray();
    for (const g of goals) {
      const reviewer = g.state === 'submitted';
      if ((reviewer ? g.reviewer : g.owner) !== actor) continue;
      if (g.remindOn ? g.remindOn > today : g.state === 'active') continue;
      rows.push({
        key: 'goal-' + g._id,
        title: reviewer
          ? 'Private review awaiting your decision'
          : g.state === 'changes'
            ? 'Respond to private feedback'
            : 'Your goal is due for review',
        category: 'Reviews',
        owner: 'Me',
        action: 'Open review',
        due: g.remindOn ?? todayIn(g.updatedAt),
        href: base + '/reviews#record-' + g._id,
      });
    }
    if (u.role === Role.ADMIN) {
      const pending = await this.staff.pendingLeave(actor);
      for (const id of pending)
        rows.push({
          key: 'leave-' + id,
          title: 'Leave request awaiting your decision',
          category: 'Leave',
          owner: 'Me',
          action: 'Review request',
          href: base + '/leave#record-' + id,
        });
    }
    return rows;
  }
}
