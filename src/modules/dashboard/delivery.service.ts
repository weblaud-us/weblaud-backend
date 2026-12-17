import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { Role } from '../../common/enum/user.role.enum';
import { OrgRole } from '../../common/enum/org-role.enum';
import {
  assertProjectAccess,
  assertProjectManager,
  isProjectManager,
} from '../../common/utils/project-access.util';
import type { User } from '../users/schemas/user.schema';
import { ClientProjectService } from '../client-project/client-project.service';
import { InvoiceService } from '../invoice/invoice.service';
import type { ActionRow } from './today';
import { localDay } from './today';
import type { ClientProject } from '../client-project/schemas/client-project.schema';
import { paymentReceipt } from '../documents/payment-receipt';
import type { Payment } from '../payment/schemas/payment.schema';
import type { Approval } from '../approval/schemas/approval.schema';
import type { ChangeRequest } from '../change-request/schemas/change-request.schema';
import { bad, conflict, fields, revision, str } from '../work/input';

type Signoff = { name: string; by: string; at: Date; exception?: string };
type Handover = {
  _id: Types.ObjectId;
  org: string;
  files: { id: string; name: string; version: number }[];
  instructions: string;
  documentation: string;
  contact: string;
  publishedAt: Date;
  publishedBy: string;
  signoff?: Signoff;
};
type Message = {
  text: string;
  name: string;
  at: Date;
  author: string;
  client: boolean;
};
type Ticket = {
  _id: Types.ObjectId;
  project: string;
  org: string;
  projectName: string;
  owner: string;
  title: string;
  status: string;
  assignee?: string;
  quote?: string;
  messages: Message[];
  revision: number;
  createdAt: Date;
  updatedAt: Date;
};
const idOf = (v: unknown) => {
  if (typeof v !== 'string' || !/^[a-f0-9]{24}$/i.test(v))
    bad('Choose a valid record.');
  return v.toLowerCase();
};
const display = (u: User) =>
  [u.firstName, u.lastName].filter(Boolean).join(' ');
const clientAdmin = (u: User) =>
  u.role === Role.USER && u.orgRole === OrgRole.CLIENT_ADMIN;
function publicText(v: unknown, max = 4000) {
  const value = str(v, max);
  if (
    /(?:password|passphrase|api[_ -]?key|secret|access[_ -]?token)\s*[:=]|-----BEGIN [A-Z ]*PRIVATE KEY-----/i.test(
      value,
    )
  )
    bad('Remove credentials. Use a secure transfer channel.');
  return value;
}
@Injectable()
export class DeliveryService {
  constructor(
    @InjectConnection() private db: Connection,
    private projects: ClientProjectService,
    private invoices: InvoiceService,
  ) {}
  private get packages() {
    return this.db.db!.collection<Handover>('projecthandovers');
  }
  private get tickets() {
    return this.db.db!.collection<Ticket>('supporttickets');
  }
  private async access(id: string, u: User) {
    if (!u.isActive || ![Role.USER, Role.ADMIN, Role.MANAGER].includes(u.role))
      throw new ForbiddenException();
    const p = await this.projects.findAccessSubject(idOf(id));
    assertProjectAccess(p, u);
    return p;
  }
  async actions(u: User, admin: boolean): Promise<ActionRow[]> {
    if (
      !u.isActive ||
      ![Role.USER, Role.MANAGER, Role.ADMIN].includes(u.role) ||
      (admin && u.role !== Role.ADMIN)
    )
      throw new ForbiddenException();
    const client = u.role === Role.USER;
    if (client && (!u.organization || !clientAdmin(u))) return [];
    const actor = String(u._id);
    const visible =
      u.role === Role.MANAGER
        ? await this.projects.findVisibleProjectIds(u)
        : undefined;
    // Read metadata only. Check current membership and organization again before surfacing an action.
    const [tickets, packs] = await Promise.all([
      this.tickets
        .find(
          client
            ? { org: String(u.organization), status: 'waiting' }
            : {
                status: { $in: ['open', 'in_progress'] },
                ...(visible ? { project: { $in: visible.map(String) } } : {}),
              },
          { projection: { messages: 0 } },
        )
        .toArray(),
      client
        ? this.packages
            .find(
              { org: String(u.organization), signoff: { $exists: false } },
              { projection: { _id: 1, org: 1, publishedAt: 1 } },
            )
            .toArray()
        : [],
    ]);
    const ids = [
      ...new Set([
        ...tickets.map((t) => t.project),
        ...packs.map((p) => String(p._id)),
      ]),
    ];
    if (!ids.length) return [];
    const projects = await this.db
      .model<ClientProject>('ClientProject')
      .find({ _id: { $in: ids } })
      .select('organization name projectManager team')
      .lean();
    const byId = new Map(projects.map((p) => [String(p._id), p]));
    const path = (id: string) =>
      (admin ? '/cpadmin/client-projects/' : '/portal/projects/') +
      id +
      '/delivery';
    const rows: ActionRow[] = [];
    for (const pack of packs) {
      const id = String(pack._id),
        p = byId.get(id);
      if (!p || String(p.organization) !== pack.org) continue;
      rows.push({
        project: id,
        projectName: p.name,
        key: 'handover-' + id,
        title: 'Confirm receipt of final deliverables',
        owner: 'Client administrator',
        category: 'Handover',
        action: 'Open package',
        href: path(id),
        since: localDay(pack.publishedAt),
      });
    }
    for (const t of tickets) {
      const p = byId.get(t.project);
      if (!p || String(p.organization) !== t.org) continue;
      if (
        !client &&
        u.role !== Role.ADMIN &&
        String(p.projectManager) !== actor &&
        !(t.assignee === actor && p.team?.some((v) => String(v) === actor))
      )
        continue;
      rows.push({
        project: t.project,
        projectName: p.name,
        key: 'support-' + t._id,
        title: t.title,
        owner: client
          ? 'Client administrator'
          : t.assignee === actor
            ? 'Me'
            : 'Project manager',
        category: 'Support',
        action: client ? 'Reply' : 'Review issue',
        href: path(t.project) + '#record-' + t._id,
        since: localDay(t.updatedAt),
      });
    }
    return rows;
  }

  async overview(id: string, u: User) {
    const p = await this.access(id, u),
      org = String(p.organization),
      manage = isProjectManager(p, u);
    const [pack, rows, approved, quotes] = await Promise.all([
      this.packages.findOne({ _id: new Types.ObjectId(id), org }),
      this.tickets.find({ project: id, org }).sort({ updatedAt: -1 }).toArray(),
      manage
        ? this.db
            .model<Approval>('Approval')
            .find({
              project: id,
              status: 'approved',
              fileVersion: { $exists: true },
            })
            .select('subjectId fileName fileVersion')
            .lean()
        : [],
      manage
        ? this.db
            .model<ChangeRequest>('ChangeRequest')
            .find({ project: id })
            .select('title status')
            .lean()
        : [],
    ]);
    if (pack?.signoff && u.role !== Role.ADMIN) delete pack.signoff.exception;
    return {
      manage,
      clientAdmin: clientAdmin(u),
      canReport: manage || clientAdmin(u),
      admin: u.role === Role.ADMIN,
      pack: pack as Handover | null,
      approved,
      quotes,
      tickets: rows.map(({ assignee, owner, org, ...row }) => ({
        ...row,
        canReply: manage || clientAdmin(u) || assignee === String(u._id),
        ...(manage ? { assignee, owner } : {}),
      })),
    };
  }
  async publish(id: string, u: User, raw: unknown) {
    const p = await this.access(id, u);
    assertProjectManager(p, u);
    const b = fields(raw, 'files instructions documentation contact');
    if (!Array.isArray(b.files) || !b.files.length || b.files.length > 100)
      bad('Select approved files.');
    const ids = [...new Set(b.files.map(idOf))];
    const approvals = await this.db
      .model<Approval>('Approval')
      .find({
        project: id,
        status: 'approved',
        subjectId: { $in: ids },
        fileVersion: { $exists: true },
      })
      .lean();
    const files = ids.map((ref) => {
      const a = approvals.find((row) => String(row.subjectId) === ref);
      if (!a?.fileVersion || !a.fileName)
        bad('Each version must be approved in this project.');
      return { id: ref, name: a.fileName, version: a.fileVersion };
    });
    const key = new Types.ObjectId(id);
    try {
      await this.packages.insertOne({
        _id: key,
        org: String(p.organization),
        files,
        instructions: publicText(b.instructions),
        documentation: publicText(b.documentation),
        contact: publicText(b.contact, 200),
        publishedAt: new Date(),
        publishedBy: String(u._id),
      });
    } catch (error) {
      if (error.code === 11000) conflict('A package was already published.');
      throw error;
    }
    return { ok: true };
  }
  async acknowledge(id: string, u: User, raw: unknown) {
    const p = await this.access(id, u);
    if (!clientAdmin(u) && u.role !== Role.ADMIN)
      throw new ForbiddenException();
    const b = fields(raw, 'exception');
    const signoff: Signoff = {
      name: display(u),
      by: String(u._id),
      at: new Date(),
      ...(u.role === Role.ADMIN ? { exception: str(b.exception, 500) } : {}),
    };
    const r = await this.packages.updateOne(
      {
        _id: new Types.ObjectId(id),
        org: String(p.organization),
        signoff: { $exists: false },
      },
      { $set: { signoff } },
    );
    if (!r.modifiedCount)
      conflict('This package is unavailable or already acknowledged.');
    return { ok: true };
  }
  async support(id: string, u: User, raw: unknown) {
    const p = await this.access(id, u),
      org = String(p.organization);
    const b = fields(
      raw,
      'id revision title text status assignee quote requestId',
    );
    const now = new Date(),
      client = u.role === Role.USER,
      manage = isProjectManager(p, u);
    const message: Message = {
      text: publicText(b.text),
      name: display(u),
      at: now,
      author: String(u._id),
      client,
    };
    if (!b.id) {
      if (!clientAdmin(u) && !manage) throw new ForbiddenException();
      const key = new Types.ObjectId(idOf(b.requestId));
      try {
        await this.tickets.insertOne({
          _id: key,
          project: id,
          org,
          projectName: p.name,
          owner: String(p.projectManager),
          title: publicText(b.title, 160),
          messages: [message],
          status: 'open',
          createdAt: now,
          updatedAt: now,
          revision: 0,
        });
      } catch (error) {
        if (error.code === 11000)
          conflict('Already submitted. Check your issue list.');
        throw error;
      }
      return { ok: true };
    }
    const where = {
      _id: new Types.ObjectId(idOf(b.id)),
      project: id,
      org,
      revision: revision(b.revision),
    };
    const old = await this.tickets.findOne(where);
    if (!old) conflict();
    const update: Partial<Ticket> = { updatedAt: now };
    if (manage) {
      const status = str(b.status, 25);
      if (!['open', 'in_progress', 'waiting', 'resolved'].includes(status))
        bad('Choose a support status.');
      update.status = status;
      update.owner = String(p.projectManager);
      if (b.assignee === '') update.assignee = '';
      if (b.assignee) {
        const assignee = idOf(b.assignee);
        if (![p.projectManager, ...p.team].some((v) => String(v) === assignee))
          bad('Assign this issue to a project team member.');
        update.assignee = assignee;
      }
      const quote = b.quote ? idOf(b.quote) : old.quote;
      if (quote) {
        const request = await this.db
          .model<ChangeRequest>('ChangeRequest')
          .findOne({ _id: quote, project: id })
          .lean();
        if (!request) bad('Choose a change request on this project.');
        if (
          status === 'in_progress' &&
          !['client_approved', 'invoiced'].includes(request.status)
        )
          bad(
            'Wait for the client to accept the quote before starting extra work.',
          );
        update.quote = quote;
      }
    } else if (client) {
      if (!clientAdmin(u) || b.assignee || b.quote || b.status)
        throw new ForbiddenException();
      update.status = old.status === 'in_progress' ? 'in_progress' : 'open';
    } else if (String(u._id) !== old.assignee) throw new ForbiddenException();
    const result = await this.tickets.updateOne(where, {
      $inc: { revision: 1 },
      $push: { messages: message },
      $set: update,
    });
    if (!result.modifiedCount) conflict();
    return { ok: true };
  }
  async queue(u: User) {
    if (!u.isActive || u.role !== Role.ADMIN) throw new ForbiddenException();
    const rows = await this.tickets
      .find(
        { status: { $ne: 'resolved' } },
        { projection: { messages: 0, org: 0 } },
      )
      .sort({ updatedAt: 1 })
      .toArray();
    return rows.map((row) => ({
      ...row,
      age: Math.max(
        0,
        Math.floor((Date.now() - row.updatedAt.getTime()) / 86400000),
      ),
    }));
  }
  private async confirmedPayments(id: string, u: User) {
    if (!u.isActive || ![Role.USER, Role.MANAGER, Role.ADMIN].includes(u.role))
      throw new ForbiddenException();
    const invoice = await this.invoices.findAccessibleRaw(idOf(id), u);
    if (invoice.status === 'draft') throw new NotFoundException();
    const confirmed = await this.db
      .model<Payment & { createdAt: Date }>('Payment')
      .find({
        invoice: invoice._id,
        status: 'succeeded',
        needsRefund: { $ne: true },
        currency: invoice.currency,
      })
      .sort({ createdAt: -1 })
      .select('amount currency provider settledAt createdAt')
      .lean();
    return { invoice, confirmed };
  }

  async receipt(id: string, paymentId: string, u: User) {
    const { invoice, confirmed } = await this.confirmedPayments(id, u);
    const ref = idOf(paymentId);
    const payment = confirmed.find((row) => String(row._id) === ref);
    if (!payment) throw new NotFoundException('Receipt unavailable.');
    return paymentReceipt({
      invoice: invoice.number,
      billTo: invoice.billToName,
      subject: invoice.subject,
      issueDate: invoice.issueDate,
      id: ref,
      amount: payment.amount,
      currency: payment.currency,
      provider: payment.provider,
      date: payment.settledAt ?? payment.createdAt,
    });
  }

  async history(id: string, u: User) {
    const { invoice, confirmed } = await this.confirmedPayments(id, u);
    const paid = confirmed.reduce((sum, r) => sum + r.amount, 0);
    return {
      number: invoice.number,
      currency: invoice.currency,
      total: invoice.total,
      status: invoice.status,
      paid,
      remaining:
        invoice.status === 'void' || invoice.status === 'paid'
          ? 0
          : Math.max(0, invoice.total - paid),
      payments: confirmed,
    };
  }
}
