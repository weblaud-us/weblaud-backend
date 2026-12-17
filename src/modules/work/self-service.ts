import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Types } from 'mongoose';
import { createHash } from 'node:crypto';
import { Role } from '../../common/enum/user.role.enum';
import type { User } from '../users/schemas/user.schema';
import { WorkStore } from './store';
import { EmploymentService } from './employment.service';
import { calendar, day, dates, month, todayIn } from './calendar';
import { bad, conflict, fields, str } from './input';
import { eligible, partner } from './access';

export const EMPLOYMENT_PDF_MAX_BYTES = 4 * 1024 * 1024;
export const memberName = (u: { firstName: string; lastName: string }) =>
  [u.firstName, u.lastName].filter(Boolean).join(' ');
export function staffOnly(u: User) {
  if (!u.isActive || !eligible(u.role)) throw new ForbiddenException();
}
export function objectKey(v: unknown) {
  if (typeof v !== 'string' || !/^[a-f\d]{24}$/i.test(v))
    bad('Select a record.');
  return v.toLowerCase();
}
type Leave = {
  id: string;
  from: string;
  through: string;
  reason: string;
  reviewer: string;
  reviewerName: string;
  state: 'pending' | 'approved' | 'declined' | 'cancelled';
  decision?: string;
  submittedAt: Date;
  decidedAt?: Date;
};
type Book = { _id: string; name: string; requests: Leave[] };
type Notice = {
  _id: Types.ObjectId;
  title: string;
  body: string;
  target: string;
  expires: string;
  author: string;
  at: Date;
};
type PrivateFile = {
  _id: Types.ObjectId;
  owner: string;
  ownerName: string;
  publisher: string;
  title: string;
  version: number;
  previous?: string;
  at: Date;
  payload: string;
  digest: string;
};
type Opened = { file: string; actor: string; at: Date };
type PublicFile = Omit<PrivateFile, 'payload' | 'digest'>;
type Directory = { id: string; name: string; role: Role };
export async function designatedAdmin(
  store: WorkStore,
  reviewer: unknown,
  employee: string,
) {
  const id = objectKey(reviewer);
  if (id === employee) bad('Select another administrator.');
  const admin = await store.users
    .findOne({ _id: id, role: Role.ADMIN, isActive: true })
    .select('firstName lastName')
    .lean();
  if (!admin) bad('Select an active administrator.');
  return { reviewer: id, reviewerName: memberName(admin) };
}
@Injectable()
export class SelfService {
  constructor(
    private store: WorkStore,
    private employment: EmploymentService,
  ) {}
  private get books() {
    return this.store.db.db!.collection<Book>('employeeleave');
  }
  private get notices() {
    return this.store.db.db!.collection<Notice>('staffannouncements');
  }
  private get documents() {
    return this.store.db.db!.collection<PrivateFile>('employmentdocuments');
  }
  private get log() {
    return this.store.db.db!.collection<Opened>('employmentdocumentaccess');
  }
  async directory(u: User): Promise<Directory[]> {
    staffOnly(u);
    const rows = await this.store.users
      .find({
        isActive: true,
        role:
          u.role === Role.ADMIN
            ? { $in: [Role.ADMIN, Role.MANAGER, Role.EMPLOYEE] }
            : Role.ADMIN,
      })
      .select('firstName lastName role')
      .sort({ firstName: 1 })
      .lean();
    return rows
      .filter((r) => String(r._id) !== String(u._id))
      .map((r) => ({ id: String(r._id), name: memberName(r), role: r.role }));
  }
  async calendarPage(u: User, requested?: string) {
    staffOnly(u);
    const today = todayIn(),
      current = today.slice(0, 7),
      m = requested ? month(requested) : current;
    const following = new Date(
      Date.UTC(+current.slice(0, 4), +current.slice(5), 1),
    )
      .toISOString()
      .slice(0, 7);
    const [ctx, control, holidays, people] = await Promise.all([
      this.employment.context(u),
      this.store.control(),
      this.store
        .model('WorkHoliday')
        .find({ active: true })
        .select('date name')
        .sort({ date: 1 })
        .lean(),
      this.books
        .find(
          { 'requests.state': 'approved' },
          {
            projection: {
              name: 1,
              'requests.from': 1,
              'requests.through': 1,
              'requests.state': 1,
            },
          },
        )
        .toArray(),
    ]);
    const cal = (period: string) =>
      calendar(
        period,
        control.rules,
        holidays as { date: string; name: string }[],
        today,
      );
    const range = dates(m),
      monthView = cal(m);
    const availability = people.flatMap((person) =>
      person.requests
        .filter(
          (r) =>
            r.state === 'approved' &&
            r.from <= range.at(-1)! &&
            r.through >= range[0],
        )
        .map((r) => ({ name: person.name, from: r.from, through: r.through })),
    );
    const targets = [
      'all',
      ...(ctx.employmentType ? [ctx.employmentType] : []),
      ...(partner(u) ? ['partners'] : []),
    ];
    const notices = await this.notices
      .find({ expires: { $gte: today }, target: { $in: targets } })
      .sort({ at: -1 })
      .toArray();
    return {
      calendar: monthView,
      next:
        [...cal(current).working, ...cal(following).working].find(
          (date) => date > today,
        ) ?? null,
      availability,
      notices: notices as Notice[],
      publish: u.role === Role.ADMIN || partner(u),
    };
  }
  async announce(u: User, raw: unknown) {
    staffOnly(u);
    if (!partner(u) && u.role !== Role.ADMIN) throw new ForbiddenException();
    const b = fields(raw, 'title body target expires'),
      target = str(b.target, 20),
      expires = day(b.expires);
    if (
      !['all', 'remote', 'onsite', 'partners'].includes(target) ||
      expires < todayIn()
    )
      bad('Select an audience and a current or future expiry date.');
    await this.notices.insertOne({
      _id: new Types.ObjectId(),
      target,
      title: str(b.title, 140),
      body: str(b.body, 2000),
      expires,
      author: memberName(u),
      at: new Date(),
    });
    return { ok: true };
  }
  async pendingLeave(actor: string) {
    const books = await this.books
      .find(
        { requests: { $elemMatch: { state: 'pending', reviewer: actor } } },
        {
          projection: {
            'requests.id': 1,
            'requests.reviewer': 1,
            'requests.state': 1,
          },
        },
      )
      .toArray();
    return books.flatMap((b) =>
      b.requests
        .filter((r) => r.reviewer === actor && r.state === 'pending')
        .map((r) => r.id),
    );
  }
  async leavePage(u: User) {
    staffOnly(u);
    const id = String(u._id),
      admin = u.role === Role.ADMIN;
    const [book, queue, people] = await Promise.all([
      this.books.findOne({ _id: id }),
      admin ? this.books.find({ 'requests.reviewer': id }).toArray() : [],
      this.directory(u),
    ]);
    return {
      today: todayIn(),
      admins: people.filter((r) => r.role === Role.ADMIN),
      mine: book?.requests.slice().reverse() ?? [],
      review: queue
        .flatMap((row) =>
          row.requests
            .filter((r) => r.reviewer === id)
            .map((r) => ({ ...r, employee: row.name, owner: row._id })),
        )
        .sort(
          (a, b) =>
            Number(b.state === 'pending') - Number(a.state === 'pending') ||
            +b.submittedAt - +a.submittedAt,
        ),
    };
  }
  async requestLeave(u: User, raw: unknown) {
    staffOnly(u);
    const b = fields(raw, 'from through reason reviewer'),
      from = day(b.from),
      through = day(b.through),
      owner = String(u._id);
    if (from < todayIn() || through < from)
      bad('Choose dates starting today or later, in order.');
    const reviewer = await designatedAdmin(this.store, b.reviewer, owner);
    const request: Leave = {
      id: String(new Types.ObjectId()),
      from,
      through,
      reason: str(b.reason, 1000),
      ...reviewer,
      state: 'pending',
      submittedAt: new Date(),
    };
    // One document per employee lets MongoDB check overlap and append atomically.
    try {
      await this.books.updateOne(
        {
          _id: owner,
          requests: {
            $not: {
              $elemMatch: {
                from: { $lte: through },
                through: { $gte: from },
                state: { $in: ['pending', 'approved'] },
              },
            },
          },
        },
        { $set: { name: memberName(u) }, $push: { requests: request } },
        { upsert: true },
      );
    } catch (e) {
      if (e.code === 11000)
        conflict(
          'There is already a pending or approved request for these dates.',
        );
      throw e;
    }
    return { ok: true };
  }
  async decideLeave(u: User, raw: unknown) {
    staffOnly(u);
    const b = fields(raw, 'id owner state decision'),
      id = objectKey(b.id),
      owner = objectKey(b.owner),
      state = str(b.state, 16),
      actor = String(u._id),
      cancel = state === 'cancelled';
    if (!['cancelled', 'approved', 'declined'].includes(state))
      bad('Choose a decision.');
    if (cancel ? actor !== owner : u.role !== Role.ADMIN || actor === owner)
      throw new ForbiddenException();
    const gate = { id, state: 'pending', ...(!cancel && { reviewer: actor }) };
    const r = await this.books.updateOne(
      { _id: owner, requests: { $elemMatch: gate } },
      {
        $set: {
          'requests.$.state': state,
          'requests.$.decidedAt': new Date(),
          ...(!cancel && { 'requests.$.decision': str(b.decision, 1000) }),
        },
      },
    );
    if (!r.modifiedCount) conflict('Request unavailable or already decided.');
    return { ok: true };
  }
  async documentsPage(u: User) {
    staffOnly(u);
    const id = String(u._id),
      admin = u.role === Role.ADMIN;
    const files = (await this.documents
      .find(
        admin ? { $or: [{ owner: id }, { publisher: id }] } : { owner: id },
        { projection: { payload: 0, digest: 0 } },
      )
      .sort({ at: -1 })
      .toArray()) as PublicFile[];
    const history = await this.log
      .find({ file: { $in: files.map((f) => String(f._id)) } })
      .sort({ at: -1 })
      .toArray();
    return {
      files: files.map((f) => ({
        ...f,
        access: history
          .filter((h) => h.file === String(f._id))
          .map((h) => ({
            by: h.actor === f.owner ? 'Employee' : 'Publisher',
            at: h.at,
          })),
      })),
      people: admin ? await this.directory(u) : [],
      admin,
    };
  }
  async publishFile(u: User, raw: unknown, file?: Express.Multer.File) {
    staffOnly(u);
    if (u.role !== Role.ADMIN) throw new ForbiddenException();
    if (
      !file?.buffer ||
      file.buffer.length > EMPLOYMENT_PDF_MAX_BYTES ||
      file.buffer.toString('ascii', 0, 5) !== '%PDF-' ||
      !file.buffer.includes(Buffer.from('%%EOF'))
    )
      bad('Select a PDF up to 4 MB.');
    const b = fields(raw, 'owner title previous'),
      publisher = String(u._id),
      previous = b.previous ? objectKey(b.previous) : undefined;
    const parent = previous
      ? await this.documents.findOne(
          { _id: new Types.ObjectId(previous), publisher },
          { projection: { payload: 0 } },
        )
      : null;
    if (previous && !parent) throw new NotFoundException();
    const owner = parent?.owner ?? objectKey(b.owner),
      title = parent?.title ?? str(b.title, 140);
    const employee = await this.store.users
      .findOne({
        _id: owner,
        isActive: true,
        role: { $in: [Role.EMPLOYEE, Role.ADMIN, Role.MANAGER] },
      })
      .select('firstName lastName')
      .lean();
    if (!employee || owner === publisher) bad('Select an active staff member.');
    const hash = (v: Buffer | string) =>
      createHash('sha256').update(v).digest('hex');
    const digest = hash(file.buffer),
      key = new Types.ObjectId(
        hash(
          previous
            ? 'replacement:' + previous
            : owner + ':' + title + ':' + digest,
        ).slice(0, 24),
      );
    try {
      await this.documents.insertOne({
        _id: key,
        owner,
        ownerName: memberName(employee),
        publisher,
        previous,
        version: (parent?.version ?? 0) + 1,
        title,
        at: new Date(),
        payload: file.buffer.toString('base64'),
        digest,
      });
    } catch (e) {
      if (e.code === 11000)
        conflict('Already published. Check the latest version.');
      throw e;
    }
    return { ok: true };
  }
  async download(u: User, id: string) {
    staffOnly(u);
    const actor = String(u._id);
    const file = await this.documents.findOne({
      _id: new Types.ObjectId(objectKey(id)),
      $or: [
        { owner: actor },
        ...(u.role === Role.ADMIN ? [{ publisher: actor }] : []),
      ],
    });
    if (!file) throw new NotFoundException('Document unavailable.');
    await this.log.insertOne({ file: id, actor, at: new Date() });
    return Buffer.from(file.payload, 'base64');
  }
}
