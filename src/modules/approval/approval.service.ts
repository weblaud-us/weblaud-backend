import {
  ConflictException,
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import {
  ProjectFile,
  FileVisibility,
} from '../file/schemas/project-file.schema';
import { Task } from '../task/schemas/task.schema';
import { Model, Types } from 'mongoose';
import {
  Approval,
  ApprovalDocument,
  ApprovalStatus,
} from './schemas/approval.schema';
import { CreateApprovalDto } from './dto/create-approval.dto';
import { DecideApprovalDto } from './dto/decide-approval.dto';
import { ClientProjectService } from 'src/modules/client-project/client-project.service';
import { NotificationService } from 'src/modules/notification/notification.service';
import { AuditLogService } from 'src/modules/audit-log/audit-log.service';
import {
  assertProjectAccess,
  assertProjectManager,
  PortalListOptions,
  ProjectAccessActor,
} from 'src/common/utils/project-access.util';
import { Role } from 'src/common/enum/user.role.enum';
import { OrgRole } from 'src/common/enum/org-role.enum';
import { portalProjectLink } from 'src/common/utils/portal-links.util';

interface Actor extends ProjectAccessActor {
  orgRole?: OrgRole;
}

@Injectable()
export class ApprovalService {
  constructor(
    @InjectModel(Approval.name) private readonly model: Model<ApprovalDocument>,
    private readonly projects: ClientProjectService,
    private readonly notifications: NotificationService,
    private readonly auditLog: AuditLogService,
  ) {}

  /** PM (or admin) requests a sign-off — staff decide what needs client approval, not the reverse. */
  async create(projectId: string, dto: CreateApprovalDto, actor: Actor) {
    const subject = await this.projects.findAccessSubject(projectId);
    assertProjectAccess(subject, actor);
    assertProjectManager(subject, actor);

    if (!dto.title.trim())
      throw new BadRequestException('Enter the decision needed.');
    const snapshot: Partial<Approval> & { _id?: Types.ObjectId } = {};
    if (dto.subjectType === 'deliverable') {
      if (!dto.subjectId)
        throw new BadRequestException('Choose a client-visible file version.');
      const files = this.model.db.model<ProjectFile>('ProjectFile');
      const file = await files
        .findOne({
          _id: dto.subjectId,
          project: projectId,
          visibility: FileVisibility.CLIENT,
        })
        .lean();
      if (!file)
        throw new BadRequestException(
          'Choose a client-visible file from this project.',
        );
      // An intermediate upload may never have been sent for review. Follow
      // the same project's version chain to the nearest recorded decision.
      let previous: { _id: Types.ObjectId; status: ApprovalStatus } | null =
        null;
      let parent = file.supersedes;
      const seen = new Set<string>();
      while (parent && !seen.has(String(parent))) {
        seen.add(String(parent));
        previous = await this.model
          .findOne({
            project: projectId,
            subjectId: parent,
            subjectType: 'deliverable',
          })
          .select('_id status')
          .sort({ createdAt: -1 })
          .lean();
        if (previous) break;
        const preceding = await files
          .findOne({
            _id: parent,
            project: projectId,
            visibility: FileVisibility.CLIENT,
          })
          .select('supersedes')
          .lean();
        parent = preceding?.supersedes;
      }
      if (previous?.status === ApprovalStatus.PENDING)
        throw new ConflictException('Finish the previous review first.');
      if (
        await files.exists({
          project: projectId,
          supersedes: file._id,
          visibility: FileVisibility.CLIENT,
        })
      )
        throw new ConflictException('Select the latest file version.');
      if (file.supersedes && !dto.description?.trim())
        throw new BadRequestException('Describe what changed in this version.');
      const pinned = await files
        .findOneAndUpdate(
          {
            _id: file._id,
            project: projectId,
            visibility: FileVisibility.CLIENT,
            version: file.version,
          },
          { $set: { reviewPinned: true } },
          { new: true },
        )
        .lean();
      if (!pinned)
        throw new ConflictException('The file changed. Refresh and try again.');
      // The file id is unique in the approval collection too. Concurrent sends cannot duplicate it.
      Object.assign(snapshot, {
        _id: file._id,
        fileName: pinned.name,
        fileVersion: pinned.version,
        previousReview: previous?._id,
      });
    }
    const approval = await this.model
      .create({
        ...dto,
        ...snapshot,
        project: projectId,
        requestedBy: actor._id,
      })
      .catch((error) => {
        if (error.code === 11000)
          throw new ConflictException(
            'This version already has a review. Open its history or upload a revision.',
          );
        throw error;
      });

    const clientIds = await this.projects.getClientAdminIds(
      subject.organization.toString(),
    );
    await this.notifications.notifyMany(clientIds, {
      type: 'approval_requested',
      title: `Approval needed: ${approval.title}`,
      link:
        portalProjectLink(projectId, 'approvals') + '#record-' + approval._id,
      email: {
        category: 'approvals',
        subject: `Approval needed: ${approval.title}`,
        template: 'approval-requested',
        context: { approvalTitle: approval.title, projectName: subject.name },
      },
    });

    return approval;
  }

  /**
   * Flat, cross-project list scoped to what `actor` can see — mirrors
   * ContractService/InvoiceService's findForPortalUser. Unlike those two,
   * Approval has no `organization` field of its own (only `project`), so
   * every role (including a client) is scoped via their visible project ids
   * rather than a direct org filter. Powers GET /portal/approvals and the
   * portal dashboard's "needs your attention" rollup.
   */
  async findForPortalUser(
    actor: Actor,
    opts: PortalListOptions<ApprovalStatus> = {},
  ) {
    const query: Record<string, unknown> = {};
    if (opts.statuses?.length) query.status = { $in: opts.statuses };
    if (actor.role !== Role.ADMIN) {
      const ids =
        opts.visibleProjectIds ??
        (await this.projects.findVisibleProjectIds(actor)) ??
        [];
      query.project = { $in: ids };
    }

    return this.model
      .find(query)
      .sort({ createdAt: -1 })
      .populate({
        path: 'project',
        select: 'name organization',
        populate: { path: 'organization', select: 'name' },
      })
      .populate('requestedBy', 'firstName lastName')
      .populate('decidedBy', 'firstName lastName')
      .lean();
  }

  async findForProject(projectId: string, actor: Actor) {
    const subject = await this.projects.findAccessSubject(projectId);
    assertProjectAccess(subject, actor);
    return this.model
      .find({ project: projectId })
      .select(actor.role === Role.USER ? '-revisionTask' : '+revisionTask')
      .sort({ createdAt: -1 })
      .populate('requestedBy', 'firstName lastName')
      .populate('decidedBy', 'firstName lastName')
      .lean();
  }

  /**
   * Cross-project admin view — every approval, regardless of project. Only
   * a client_admin can act on one (see assertCanDecide); this is read-only
   * visibility for the agency into what's sitting in a client's queue.
   */
  async findAllForAdmin() {
    return this.model
      .find()
      .sort({ createdAt: -1 })
      .populate({
        path: 'project',
        select: 'name organization',
        populate: { path: 'organization', select: 'name' },
      })
      .populate('requestedBy', 'firstName lastName')
      .populate('decidedBy', 'firstName lastName')
      .lean();
  }

  /** Single approval for the admin detail view (AdminApprovalController). */
  async findOneForAdmin(id: string) {
    const approval = await this.model
      .findById(id)
      .populate({
        path: 'project',
        select: 'name organization',
        populate: { path: 'organization', select: 'name' },
      })
      .populate('requestedBy', 'firstName lastName')
      .populate('decidedBy', 'firstName lastName')
      .lean();
    if (!approval) {
      throw new NotFoundException('Approval not found');
    }
    return approval;
  }

  private async findAccessible(
    id: string,
    actor: Actor,
  ): Promise<ApprovalDocument> {
    const approval = await this.model.findById(id);
    if (!approval) throw new NotFoundException('Approval not found');
    const subject = await this.projects.findAccessSubject(
      approval.project.toString(),
    );
    assertProjectAccess(subject, actor);
    return approval;
  }

  /** Only a client_admin can sign off on the agency's behalf-facing decisions. */
  private assertCanDecide(actor: Actor) {
    if (actor.role === Role.ADMIN) return;
    if (actor.role === Role.USER && actor.orgRole === OrgRole.CLIENT_ADMIN)
      return;
    throw new ForbiddenException(
      'Only a client admin can decide on an approval',
    );
  }

  async linkTask(id: string, taskId: string, actor: Actor) {
    const approval = await this.findAccessible(id, actor);
    const project = await this.projects.findAccessSubject(
      String(approval.project),
    );
    assertProjectManager(project, actor);
    if (
      !Types.ObjectId.isValid(taskId) ||
      !(await this.model.db.model<Task>('Task').exists({
        _id: taskId,
        project: approval.project,
        assignee: { $in: [project.projectManager, ...project.team] },
        dueDate: { $ne: null },
      }))
    )
      throw new BadRequestException(
        'Choose a project task with an assignee and due date.',
      );
    const linked = await this.model.updateOne(
      { _id: id, status: ApprovalStatus.REJECTED, revisionTask: null },
      { $set: { revisionTask: taskId } },
    );
    if (!linked.matchedCount)
      throw new ConflictException('This decision cannot be linked again.');
    return { ok: true };
  }

  approve(id: string, dto: DecideApprovalDto, actor: Actor) {
    return this.decide(id, dto, actor, ApprovalStatus.APPROVED);
  }
  reject(id: string, dto: DecideApprovalDto, actor: Actor) {
    return this.decide(id, dto, actor, ApprovalStatus.REJECTED);
  }
  private async decide(
    id: string,
    dto: DecideApprovalDto,
    actor: Actor,
    status: ApprovalStatus,
  ) {
    const current = await this.findAccessible(id, actor);
    this.assertCanDecide(actor);
    if (current.fileVersion && actor.role !== Role.USER)
      throw new ForbiddenException(
        'A client administrator must decide this version.',
      );
    const change = status === ApprovalStatus.REJECTED;
    if (change && !dto.comment?.trim())
      throw new BadRequestException('Describe the changes needed.');
    const approval = await this.model.findOneAndUpdate(
      { _id: id, project: current.project, status: ApprovalStatus.PENDING },
      {
        $set: {
          status,
          decidedBy: actor._id,
          decidedAt: new Date(),
          comment: dto.comment?.trim() || '',
        },
      },
      { new: true },
    );
    if (!approval)
      throw new ConflictException(
        'This review has already been decided. Refresh to see the result.',
      );
    const project = await this.projects.findAccessSubject(
      String(approval.project),
    );
    await this.notifications.notify({
      user: project.projectManager || approval.requestedBy,
      type: change ? 'approval_rejected' : 'approval_approved',
      title: (change ? 'Changes requested: ' : 'Approved: ') + approval.title,
      body: dto.comment,
      link: portalProjectLink(approval.project, 'approvals') + '#record-' + id,
    });
    await this.auditLog.record({
      actor: String(actor._id),
      action: change ? 'approval.rejected' : 'approval.approved',
      entityType: 'Approval',
      entityId: id,
    });
    return approval;
  }
}
