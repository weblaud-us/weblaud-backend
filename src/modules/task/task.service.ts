import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Task, TaskDocument, TaskStatus } from './schemas/task.schema';
import { CreateTaskDto } from './dto/create-task.dto';
import { UpdateTaskDto } from './dto/update-task.dto';
import { ReorderTasksDto } from './dto/reorder-tasks.dto';
import { ClientProjectService } from 'src/modules/client-project/client-project.service';
import { NotificationService } from 'src/modules/notification/notification.service';
import {
  assertProjectAccess,
  ProjectAccessActor,
} from 'src/common/utils/project-access.util';
import { Role } from 'src/common/enum/user.role.enum';
import { portalProjectLink } from 'src/common/utils/portal-links.util';

const ASSIGNEE_PICK = 'firstName lastName avatar title role';

// The history append and removal are one database operation, also on drag to Done.
export function clearBlocker(userId: string) {
  return {
    blockerHistory: {
      $cond: [
        { $ifNull: ['$blocker', false] },
        {
          $concatArrays: [
            { $ifNull: ['$blockerHistory', []] },
            [
              {
                $mergeObjects: [
                  '$blocker',
                  { resolvedAt: '$$NOW', resolvedBy: userId },
                ],
              },
            ],
          ],
        },
        '$blockerHistory',
      ],
    },
    blocker: '$$REMOVE',
  };
}

@Injectable()
export class TaskService {
  constructor(
    @InjectModel(Task.name) private readonly model: Model<TaskDocument>,
    private readonly projects: ClientProjectService,
    private readonly notifications: NotificationService,
  ) {}

  /**
   * A client is a project "member" for read purposes but the task board is a
   * staff coordination tool, not a client-facing form — collaborative among
   * the whole team, not gated to the PM the way approvals/change-requests
   * (formal, money-adjacent decisions) are. See assertProjectAccess's own
   * per-role rules for the membership half of this check.
   */
  private async assertStaffOnProject(
    projectId: string,
    actor: ProjectAccessActor,
  ) {
    const subject = await this.projects.findAccessSubject(projectId);
    assertProjectAccess(subject, actor);
    if (actor.role === Role.USER) {
      throw new ForbiddenException('Only staff can manage the task board');
    }
    return subject;
  }

  async create(
    projectId: string,
    dto: CreateTaskDto,
    actor: ProjectAccessActor & { role: Role },
  ) {
    await this.assertStaffOnProject(projectId, actor);

    const status = dto.status ?? TaskStatus.BACKLOG;
    const order = await this.nextOrder(projectId, status);

    const task = await this.model.create({
      project: projectId,
      feature: dto.feature,
      title: dto.title,
      description: dto.description,
      status,
      assignee: dto.assignee,
      dueDate: dto.dueDate,
      estimateHours: dto.estimateHours,
      clientVisible: dto.clientVisible,
      order,
      createdBy: actor._id,
      completedAt: status === TaskStatus.DONE ? new Date() : undefined,
    });

    return this.afterSave(task, true, dto.assignee);
  }

  async findForProject(projectId: string, actor: ProjectAccessActor) {
    const subject = await this.projects.findAccessSubject(projectId);
    assertProjectAccess(subject, actor);

    const query: Record<string, unknown> = { project: projectId };
    // Clients only ever see the filtered, read-only board — see the schema
    // comment on Task.clientVisible.
    if (actor.role === Role.USER) query.clientVisible = true;

    const tasks = this.model.find(query);
    if (actor.role !== Role.USER) tasks.select('+blocker +blockerHistory');
    return tasks
      .sort({ status: 1, order: 1 })
      .populate('assignee', ASSIGNEE_PICK)
      .populate('feature', 'title')
      .lean();
  }

  private async afterSave(
    task: TaskDocument,
    progressChanged: boolean,
    newAssignee?: string | null,
  ) {
    const projectId = task.project.toString();
    // The write already returned the task. Resolve only its references, and
    // finish all independent work before acknowledging the save.
    await Promise.all([
      task.populate([
        { path: 'assignee', select: ASSIGNEE_PICK },
        { path: 'feature', select: 'title' },
      ]),
      progressChanged ? this.recomputeProgress(projectId) : undefined,
      newAssignee
        ? this.notifications.notify({
            user: newAssignee,
            type: 'task_assigned',
            title: `You were assigned: ${task.title}`,
            link: portalProjectLink(projectId, 'tasks'),
          })
        : undefined,
    ]);
    return task;
  }

  private async findAccessible(id: string, actor: ProjectAccessActor) {
    const task = await this.model.findById(id);
    if (!task) throw new NotFoundException('Task not found');
    await this.assertStaffOnProject(task.project.toString(), actor);
    return task;
  }

  async setBlocker(id: string, reason: unknown, actor: ProjectAccessActor) {
    if (
      reason !== null &&
      (typeof reason !== 'string' ||
        !reason.trim() ||
        reason.trim().length > 500)
    )
      throw new BadRequestException('Give a reason of up to 500 characters.');
    const task = await this.findAccessible(id, actor);
    const by = String(actor._id);
    const result =
      reason === null
        ? await this.model.updateOne(
            { _id: task._id, blocker: { $ne: null } },
            [{ $set: clearBlocker(by) }],
          )
        : await this.model.updateOne(
            { _id: task._id, status: { $ne: TaskStatus.DONE }, blocker: null },
            {
              $set: {
                blocker: {
                  reason: String(reason).trim(),
                  raisedBy: by,
                  raisedAt: new Date(),
                },
              },
            },
          );
    if (!result.matchedCount)
      throw new ConflictException(
        'The task has changed. Refresh and try again.',
      );
    return { ok: true };
  }

  async update(
    id: string,
    dto: UpdateTaskDto,
    actor: ProjectAccessActor & { role: Role },
  ) {
    const task = await this.findAccessible(id, actor);
    const previousAssignee = task.assignee?.toString();
    const previousStatus = task.status;
    const previousEstimate = task.estimateHours;

    Object.assign(task, dto);
    // completedAt marks when the task *entered* done — the weekly digest's
    // "completed this week" — so it's only stamped on the transition, and
    // cleared if the task is reopened.
    if (task.status === TaskStatus.DONE && previousStatus !== TaskStatus.DONE) {
      task.completedAt = new Date();
    } else if (task.status !== TaskStatus.DONE) {
      task.completedAt = undefined;
    }
    await task.save();
    const resolved =
      task.status === TaskStatus.DONE
        ? await this.model.findOneAndUpdate(
            { _id: task._id, status: TaskStatus.DONE, blocker: { $ne: null } },
            [{ $set: clearBlocker(String(actor._id)) }],
            { new: true },
          )
        : null;

    const progressChanged =
      previousEstimate !== task.estimateHours ||
      (previousStatus === TaskStatus.DONE) !==
        (task.status === TaskStatus.DONE);
    return this.afterSave(
      resolved ?? task,
      progressChanged,
      dto.assignee !== previousAssignee ? dto.assignee : undefined,
    );
  }

  async remove(id: string, actor: ProjectAccessActor & { role: Role }) {
    const task = await this.findAccessible(id, actor);
    const projectId = task.project.toString();
    await task.deleteOne();
    await this.recomputeProgress(projectId);
    return { deleted: true };
  }

  /**
   * One bulk write covering everything a single drag-and-drop move touched
   * — see the doc comment on ReorderTasksDto for why the frontend computes
   * the full resulting position list instead of the backend inferring it
   * from a single (id, index) pair. Every task referenced must belong to
   * the same project and that project must pass the same staff check as
   * every other write here — validated up front so a partially-authorized
   * batch can't apply some positions and reject others.
   */
  async reorder(
    dto: ReorderTasksDto,
    actor: ProjectAccessActor & { role: Role },
  ) {
    if (dto.positions.length === 0) return { updated: 0 };

    const tasks = await this.model
      .find({ _id: { $in: dto.positions.map((p) => p.id) } })
      .select('project');
    if (tasks.length !== dto.positions.length) {
      throw new NotFoundException('One or more tasks not found');
    }

    const projectIds = new Set(tasks.map((t) => t.project.toString()));
    if (projectIds.size !== 1) {
      throw new ForbiddenException(
        'All tasks in a reorder must belong to the same project',
      );
    }
    const [projectId] = projectIds;
    await this.assertStaffOnProject(projectId, actor);

    // A drag into Done stamps completedAt unless the task was already done
    // (a reorder within the column keeps the original time); a drag out of
    // Done clears it. Same rule as update().
    await this.model.bulkWrite(
      dto.positions.map((p) => ({
        updateOne: {
          filter: { _id: p.id, project: projectId },
          update:
            p.status === TaskStatus.DONE
              ? [
                  {
                    $set: {
                      status: p.status,
                      order: p.order,
                      completedAt: { $ifNull: ['$completedAt', '$$NOW'] },
                      ...clearBlocker(String(actor._id)),
                    },
                  },
                ]
              : {
                  $set: { status: p.status, order: p.order },
                  $unset: { completedAt: 1 },
                },
        },
      })),
    );

    await this.recomputeProgress(projectId);
    return { updated: dto.positions.length };
  }

  private async nextOrder(
    projectId: string,
    status: TaskStatus,
  ): Promise<number> {
    const count = await this.model.countDocuments({
      project: projectId,
      status,
    });
    return count;
  }

  /**
   * `progress` on ClientProject used to be hand-entered by the PM (see the
   * schema comment). It's derived here when the set of tasks, their
   * estimates, or their completion changes.
   * Weighted by estimateHours where set; a task with no estimate counts as
   * weight 1 rather than 0, so a project's progress isn't stuck at 0 just
   * because nobody's estimated anything yet. A project with zero tasks is
   * left alone (nothing to derive from).
   */
  private async recomputeProgress(projectId: string): Promise<void> {
    const tasks = await this.model
      .find({ project: projectId })
      .select('status estimateHours')
      .lean();
    if (tasks.length === 0) return;

    let totalWeight = 0;
    let doneWeight = 0;
    for (const task of tasks) {
      const weight =
        task.estimateHours && task.estimateHours > 0 ? task.estimateHours : 1;
      totalWeight += weight;
      if (task.status === TaskStatus.DONE) doneWeight += weight;
    }

    const progress =
      totalWeight > 0 ? Math.round((doneWeight / totalWeight) * 100) : 0;
    await this.projects.applyProgress(projectId, progress);
  }
}
