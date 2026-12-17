import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Role } from 'src/common/enum/user.role.enum';
import { OrgRole } from 'src/common/enum/org-role.enum';
import {
  assertProjectAccess,
  isProjectManager,
} from 'src/common/utils/project-access.util';
import { ClientProject } from '../client-project/schemas/client-project.schema';
import { Contract } from '../contract/schemas/contract.schema';
import { Invoice } from '../invoice/schemas/invoice.schema';
import { Task } from '../task/schemas/task.schema';
import { User } from '../users/schemas/user.schema';
import { AuditLogService } from '../audit-log/audit-log.service';
import { KickoffDto } from './operations.dto';

type Project = ClientProject & { _id: Types.ObjectId };
export type Evidence = {
  invited: boolean;
  agreement: boolean;
  deposit: boolean;
  tasks: boolean;
  agreementId?: string;
  depositId?: string;
};
const steps = [
  ['organization', 'Client organization', 'Admin'],
  ['invitation', 'Client administrator invited', 'Admin'],
  ['team', 'Project manager and team confirmed', 'Admin'],
  ['agreement', 'Agreement signed', 'Client'],
  ['deposit', 'Deposit paid', 'Client'],
  ['assets', 'Share brand assets and content', 'Client'],
  ['access', 'Confirm access has been granted', 'Client'],
  ['plan', 'Milestones and initial tasks', 'Project manager'],
  ['meeting', 'Confirm kickoff meeting', 'Project manager'],
] as const;

export function kickoffView(p: Project, e: Evidence, actor: User) {
  const admin = actor.role === Role.ADMIN;
  const client = actor.role === Role.USER;
  const canManage = isProjectManager(p, actor);
  const clientAdmin = client && actor.orgRole === OrgRole.CLIENT_ADMIN;
  const state = p.kickoff!;
  const auto: Record<string, boolean> = {
    organization: !!p.organization,
    invitation: e.invited,
    team: !!p.projectManager && !!p.team?.length,
    agreement: e.agreement,
    deposit: e.deposit,
    plan: !!p.timeline?.milestones?.length && e.tasks,
  };
  const items = steps.flatMap(([key, title, owner]) => {
    if (client && owner !== 'Client') return [];
    const mark = state.marks?.[key];
    const skipped = !!mark?.skip;
    if (client && skipped) return [];
    const automatic = !!auto[key] || (!!state.activatedAt && !mark);
    const manual = ['assets', 'access', 'meeting'].includes(key);
    const editable =
      manual && (canManage || (clientAdmin && owner === 'Client'));
    return [
      {
        key,
        title,
        owner,
        done: automatic || !!mark,
        automatic,
        skipped,
        canEdit: editable && !skipped && !state.activatedAt,
        canSkip:
          admin && !automatic && !state.activatedAt && key !== 'organization',
        ...(admin && skipped ? { reason: mark.skip } : {}),
        ...(admin && key === 'agreement' && e.agreementId
          ? { linked: e.agreementId }
          : {}),
        ...(admin && key === 'deposit' && e.depositId
          ? { linked: e.depositId }
          : {}),
      },
    ];
  });
  return {
    projectId: String(p._id),
    name: p.name,
    organization: String(p.organization),
    revision: state.revision,
    activated: !!state.activatedAt,
    admin,
    client,
    canManage,
    items,
    ready: admin && !state.activatedAt && items.every((i) => i.done),
  };
}

@Injectable()
export class KickoffService {
  constructor(
    @InjectModel(ClientProject.name) private projects: Model<ClientProject>,
    @InjectModel(User.name) private users: Model<User>,
    @InjectModel(Contract.name) private contracts: Model<Contract>,
    @InjectModel(Invoice.name) private invoices: Model<Invoice>,
    @InjectModel(Task.name) private tasks: Model<Task>,
    private audit: AuditLogService,
  ) {}

  async views(projects: Project[], actor: User) {
    const targets = projects.filter((p) => p.kickoff);
    if (!targets.length) return [];
    for (const p of targets) assertProjectAccess(p, actor);
    const ids = targets.map((p) => p._id);
    const [users, contracts, invoices, tasks] = await Promise.all([
      this.users.distinct('organization', {
        organization: { $in: targets.map((p) => p.organization) },
        role: Role.USER,
        orgRole: OrgRole.CLIENT_ADMIN,
        $or: [{ isActive: true }, { inviteTokenExpires: { $gt: new Date() } }],
      }),
      this.contracts
        .find({
          project: { $in: ids },
          status: { $in: ['accepted', 'draft', 'sent', 'client_signed'] },
          type: { $in: ['contract', 'sow', 'proposal', null] },
        })
        .select('project organization status')
        .sort({ createdAt: -1 })
        .lean(),
      this.invoices
        .find({
          project: { $in: ids },
          type: 'deposit',
          status: { $ne: 'void' },
        })
        .select('project organization status')
        .sort({ createdAt: -1 })
        .lean(),
      this.tasks.distinct('project', { project: { $in: ids } }),
    ]);
    return targets.map((p) => {
      const linked = (row: { project?: unknown; organization?: unknown }) =>
        String(row.project) === String(p._id) &&
        String(row.organization) === String(p.organization);
      return kickoffView(
        p,
        {
          invited: users.some((id) => String(id) === String(p.organization)),
          agreement: contracts.some(
            (r) => linked(r) && r.status === 'accepted',
          ),
          agreementId: contracts.find(linked)?._id.toString(),
          deposit: invoices.some((r) => linked(r) && r.status === 'paid'),
          depositId: invoices.find(linked)?._id.toString(),
          tasks: tasks.some((id) => String(id) === String(p._id)),
        },
        actor,
      );
    });
  }

  async read(id: string, actor: User) {
    if (!Types.ObjectId.isValid(id))
      throw new NotFoundException('Invalid project.');
    const p = await this.projects
      .findById(id)
      .select('name team organization projectManager timeline status +kickoff')
      .lean();
    if (!p) throw new NotFoundException('Project not found.');
    assertProjectAccess(p, actor);
    if (!p.kickoff) return null;
    return (await this.views([p], actor))[0];
  }

  async change(id: string, dto: KickoffDto, actor: User) {
    const v = await this.read(id, actor);
    if (!v || v.activated || dto.revision !== v.revision)
      throw new ConflictException(
        'This checklist changed. Refresh and try again.',
      );
    const by = String(actor._id),
      at = new Date();
    const update: Record<string, unknown> = { $inc: { 'kickoff.revision': 1 } };
    if (dto.action === 'activate') {
      if (!v.admin)
        throw new ForbiddenException('Only an admin may activate delivery.');
      if (!v.ready)
        throw new BadRequestException('Complete or skip each open step first.');
      update.$set = {
        status: 'active',
        'kickoff.activatedAt': at,
        'kickoff.activatedBy': by,
      };
    } else {
      const item = v.items.find((i) => i.key === dto.step);
      if (!item) throw new BadRequestException('Unknown onboarding step.');
      const field = 'kickoff.marks.' + item.key;
      if (dto.action === 'skip') {
        if (!item.canSkip || item.done)
          throw new ForbiddenException('This step cannot be skipped.');
        if (!dto.reason?.trim())
          throw new BadRequestException('Explain why this step is optional.');
        update.$set = { [field]: { at, by, skip: dto.reason.trim() } };
      } else if (dto.action === 'reopen') {
        if (
          !item.done ||
          item.automatic ||
          !(item.canEdit || (v.admin && item.skipped))
        )
          throw new ForbiddenException('This step cannot be reopened.');
        update.$unset = { [field]: 1 };
      } else {
        if (!item.canEdit || item.done)
          throw new ForbiddenException(
            'This step needs linked evidence or another person.',
          );
        update.$set = { [field]: { at, by } };
      }
    }
    const result = await this.projects.updateOne(
      {
        _id: id,
        organization: v.organization,
        'kickoff.revision': v.revision,
        status: { $in: ['planning', 'on_hold'] },
        'kickoff.activatedAt': { $exists: false },
      },
      update,
    );
    if (!result.matchedCount)
      throw new ConflictException(
        'This project changed. Refresh its onboarding checklist.',
      );
    await this.audit.record({
      actor: by,
      action: 'onboarding.' + dto.action,
      entityType: 'ClientProject',
      entityId: id,
      meta: {
        step: dto.step,
        ...(dto.action === 'skip' ? { reason: dto.reason } : {}),
      },
    });
    return { ok: true };
  }
}
