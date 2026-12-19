import { DeliveryService } from './delivery.service';
import { ReviewsService } from '../work/reviews.service';
import {
  ForbiddenException,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { followUpDueFilter } from '../leads/lead.constants';
import { FinanceEntry } from '../finance/schemas/finance-entry.schema';
import {
  FinanceSettings,
  FINANCE_SETTINGS_ID,
} from '../finance/schemas/finance-settings.schema';
import { Role } from 'src/common/enum/user.role.enum';
import { OrgRole } from 'src/common/enum/org-role.enum';
import { isProjectManager } from 'src/common/utils/project-access.util';
import { ClientProject } from '../client-project/schemas/client-project.schema';
import { ClientProjectService } from '../client-project/client-project.service';
import { Contract } from '../contract/schemas/contract.schema';
import { Task } from '../task/schemas/task.schema';
import { User } from '../users/schemas/user.schema';
import { Contact } from '../contact/schemas/contact.schema';
import { Estimate } from '../estimates/schemas/estimate.schema';
import { Audit } from '../audits/schemas/audit.schema';
import { LeadConversion } from './conversion.schema';
import { EmploymentService } from '../work/employment.service';
import { TimesheetService, approvalBlock } from '../work/timesheet.service';
import { blocked } from '../work/payroll.service';
import { WorkStore, nameOf } from '../work/store';
import { partner } from '../work/access';
import { todayIn } from '../work/calendar';
import { KickoffService } from './kickoff.service';
import { PortalDashboardService } from './portal-dashboard.service';
import { personalHours, EmployeeHome } from './employee-home';
import { actionPage, ActionRow, dateOnly, localDay } from './today';

@Injectable()
export class TodayService {
  private log = new Logger(TodayService.name);
  constructor(
    private portal: PortalDashboardService,
    private clients: ClientProjectService,
    private kickoff: KickoffService,
    private employment: EmploymentService,
    private times: TimesheetService,
    private work: WorkStore,
    @InjectModel(ClientProject.name) private projects: Model<ClientProject>,
    @InjectModel(Task.name) private tasks: Model<Task>,
    @InjectModel(Contract.name) private contracts: Model<Contract>,
    @InjectModel(Contact.name) private contacts: Model<Contact>,
    @InjectModel(Estimate.name) private estimates: Model<Estimate>,
    @InjectModel(Audit.name) private audits: Model<Audit>,
    @InjectModel(LeadConversion.name)
    private conversions: Model<LeadConversion>,
    @InjectModel(FinanceEntry.name) private entries: Model<FinanceEntry>,
    @InjectModel(FinanceSettings.name) private settings: Model<FinanceSettings>,
    @Optional() private reviews?: ReviewsService,
    @Optional() private clientDelivery?: DeliveryService,
  ) {}

  async list(actor: User, query: Record<string, string>) {
    const admin = query.area === 'cpadmin',
      base = admin ? '/cpadmin' : '/portal';
    if (
      !actor.isActive ||
      (admin && actor.role !== Role.ADMIN) ||
      ![Role.USER, Role.ADMIN, Role.MANAGER, Role.EMPLOYEE].includes(
        actor.role,
      ) ||
      (actor.role === Role.USER && !actor.organization)
    )
      throw new ForbiddenException('Unavailable for this account.');
    const home: EmployeeHome | undefined =
      actor.role === Role.EMPLOYEE && query.home === '1' ? {} : undefined;
    const setup =
      actor.role === Role.USER && query.home === '1'
        ? new Map<string, string[]>()
        : undefined;
    const sources: Record<string, Promise<ActionRow[]>> = {};
    const today = todayIn();
    if (actor.role !== Role.EMPLOYEE) {
      sources['Client requests'] = this.requests(actor, admin, today);
      sources['Projects'] = this.delivery(actor, admin, today, setup);
      if (this.clientDelivery)
        sources['Handover and support'] = this.clientDelivery.actions(
          actor,
          admin,
        );
    }
    if (admin) sources['Leads'] = this.sales();
    if (actor.role !== Role.USER)
      sources['Timesheets'] = this.personal(actor, base, today, home);
    if (this.reviews && actor.role !== Role.USER)
      sources['Staff reviews'] = this.reviews.reminders(actor, base, today);
    if (home) sources['My pay'] = this.latestPayment(actor, home);
    if (partner(actor)) {
      sources['Payroll'] = this.company(actor, base, today);
      if (actor.role === Role.ADMIN) sources['Finance'] = this.finance(base);
    }
    const rows: ActionRow[] = [],
      unavailable: string[] = [];
    const results = await Promise.allSettled(Object.values(sources));
    results.forEach((r, i) => {
      const source = Object.keys(sources)[i];
      if (r.status === 'fulfilled') rows.push(...r.value);
      else {
        unavailable.push(source);
        this.log.warn('Today could not load ' + source + ': ' + r.reason?.name);
      }
    });
    if (home && partner(actor)) {
      const count = (category: string) =>
        rows.filter((row) => row.category === category).length;
      home.company = {
        team: count('Team hours'),
        payroll: count('Payroll'),
        finance: count('Finance'),
      };
    }
    const page = actionPage(rows, query, today, setup);
    return {
      ...page,
      unavailable,
      ...(home && { home }),
      ...(setup && {
        setupProjects: [...setup.keys()],
        globalAlerts: query.project
          ? actionPage(rows, {}, today).alerts
          : page.alerts,
      }),
    };
  }

  private async requests(actor: User, admin: boolean, today: string) {
    const rows: ActionRow[] = [];
    const src = await this.portal.attentionSources(actor);
    const client = actor.role === Role.USER;
    const signer = client && actor.orgRole === OrgRole.CLIENT_ADMIN;
    const add = (
      r: any,
      category: string,
      title: string,
      action: string,
      section: string,
      adminPage?: string,
      due?: string,
    ) => {
      const project = r.project
        ? String(r.project._id ?? r.project)
        : undefined;
      const href =
        admin && adminPage
          ? '/cpadmin/' + adminPage + '/' + r._id
          : admin && project
            ? '/cpadmin/client-projects/' +
              project +
              '/' +
              (section === 'updates' ? 'updates' : 'questions')
            : project
              ? '/portal/projects/' + project + '/' + section
              : section === 'billing/contract'
                ? '/portal/documents'
                : '/portal/billing';
      rows.push({
        key: category + '-' + r._id,
        ...(signer &&
          category === 'Documents' &&
          ['contract', 'proposal', 'sow', null, undefined].includes(r.type) && {
            setupStep: 'agreement',
          }),
        ...(signer &&
          category === 'Invoices' &&
          r.type === 'deposit' && { setupStep: 'deposit' }),
        category,
        title,
        action,
        project,
        projectName: r.project?.name,
        owner: client
          ? 'Client administrator'
          : admin
            ? 'Admin'
            : 'Project manager',
        due,
        href: href + '#record-' + r._id,
        since: localDay(r.sentAt ?? r.createdAt),
      });
    };
    if (signer) {
      for (const r of src.contracts)
        if (!r.validUntil || new Date(r.validUntil).valueOf() >= Date.now())
          add(
            r,
            'Documents',
            r.title,
            'Review & sign',
            'billing/contract',
            undefined,
            dateOnly(r.validUntil),
          );
      for (const r of src.approvals)
        add(
          r,
          'Approvals',
          r.title,
          'Review',
          'decisions/approvals',
          undefined,
          dateOnly(r.dueDate),
        );
      for (const r of src.changeRequests)
        if (r.status === 'quoted')
          add(r, 'Changes', r.title, 'Decide', 'decisions/change-requests');
    }
    if (admin) {
      for (const r of src.approvals)
        add(
          r,
          'Approvals',
          r.title,
          'Check decision',
          'decisions/approvals',
          'approvals',
          dateOnly(r.dueDate),
        );
      for (const r of src.changeRequests)
        if (r.status === 'quoted')
          add(
            r,
            'Changes',
            r.title,
            'Check quote',
            'decisions/change-requests',
            'change-requests',
          );
      for (const r of src.contracts)
        add(
          r,
          'Documents',
          r.title,
          r.validUntil && new Date(r.validUntil).valueOf() < Date.now()
            ? 'Check expiry'
            : 'Check signature',
          'billing/contract',
          'contracts',
          dateOnly(r.validUntil),
        );
    }
    if (signer || admin)
      for (const r of src.invoices) {
        const due = dateOnly(r.dueDate);
        if (signer || r.status === 'overdue' || (due && due <= today))
          add(
            r,
            'Invoices',
            'Invoice ' + r.number,
            admin ? 'Follow up' : 'View invoice',
            'billing/invoices',
            'invoices',
            due,
          );
      }
    if (src.staff) {
      for (const r of src.changeRequests)
        if (r.status === 'requested')
          add(
            r,
            'Changes',
            r.title,
            'Prepare quote',
            'decisions/change-requests',
            'change-requests',
          );
      for (const r of src.staff.updateRequests)
        if (r.status === 'open')
          add(
            r,
            'Questions',
            String(r.message || 'Project question').slice(0, 100),
            'Reply',
            'decisions/questions',
          );
      for (const r of src.staff.pendingUpdates)
        add(r, 'Updates', r.title, 'Review', 'updates');
    }
    if (admin) {
      const signed = await this.contracts
        .find({ status: 'client_signed' })
        .select('title project createdAt')
        .populate('project', 'name')
        .lean();
      for (const r of signed)
        add(
          r,
          'Documents',
          r.title,
          'Countersign',
          'billing/contract',
          'contracts',
        );
    }
    for (const r of src.mentions) {
      if (typeof r.link !== 'string' || !r.link.startsWith('/portal/'))
        continue;
      const project = r.link.match(/^\/portal\/projects\/([\da-f]{24})/i)?.[1];
      rows.push({
        key: 'mention-' + r._id,
        mention: String(r._id),
        category: 'Mentions',
        title: r.body || r.title,
        owner: 'Me',
        action: 'Read',
        href: r.link,
        project,
        since: localDay(r.createdAt),
      });
    }
    return rows;
  }

  private async delivery(
    actor: User,
    admin: boolean,
    today: string,
    setup?: Map<string, string[]>,
  ) {
    const ids = await this.clients.findVisibleProjectIds(actor);
    const projects = await this.projects
      .find({
        ...(ids ? { _id: { $in: ids } } : {}),
        status: { $nin: ['completed', 'cancelled'] },
      })
      .select(
        'name organization team projectManager timeline createdAt status +kickoff',
      )
      .lean();
    const rows: ActionRow[] = [];
    const active = projects.filter((p) => p.kickoff && !p.kickoff.activatedAt);
    const client = actor.role === Role.USER;
    const [checklists, tasks] = await Promise.all([
      this.kickoff.views(active, actor),
      client
        ? []
        : this.tasks
            .find({
              project: { $in: projects.map((p) => p._id) },
              status: { $ne: 'done' },
            })
            .select('title project assignee dueDate createdAt +blocker')
            .populate<{
              assignee?: Pick<User, '_id' | 'firstName' | 'lastName'>;
            }>('assignee', 'firstName lastName')
            .lean(),
    ]);
    const byId = new Map(projects.map((p) => [String(p._id), p]));
    const url = (id: string) =>
      (admin ? '/cpadmin/client-projects/' : '/portal/projects/') + id;
    for (const view of checklists) {
      setup?.set(
        view.projectId,
        view.items.filter((i) => !i.done).map((i) => i.key),
      );
      const item = view.items.find(
        (i) =>
          !i.done &&
          (view.admin ||
            i.canEdit ||
            (view.canManage && i.owner === 'Project manager')),
      );
      if (!view.ready && !item) continue;
      const project = view.projectId;
      rows.push({
        key: 'onboarding-' + project,
        category: 'Onboarding',
        ...(client && item && { setupStep: item.key }),
        title: view.ready ? 'Ready to activate' : item!.title,
        project,
        projectName: view.name,
        action: 'Open checklist',
        owner: item?.owner ?? 'Admin',
        href: url(project) + '/onboarding',
        since: localDay(byId.get(project)?.createdAt),
      });
    }
    if (client) return rows;
    const horizon = dateOnly(new Date(Date.parse(today) + 7 * 86400000))!;
    for (const t of tasks) {
      const project = String(t.project),
        p = byId.get(project);
      if (!p) continue;
      const own = String(t.assignee?._id) === String(actor._id);
      const due = dateOnly(t.dueDate);
      if (
        !own &&
        !(
          isProjectManager(p, actor) &&
          (!t.assignee || t.blocker || (due && due <= horizon))
        )
      )
        continue;
      rows.push({
        key: 'task-' + t._id,
        category: 'Tasks',
        title: t.title,
        project,
        projectName: p.name,
        action: t.blocker
          ? 'Review blocker'
          : !t.assignee
            ? 'Assign'
            : 'Open task',
        owner: own ? 'Me' : t.assignee ? nameOf(t.assignee) : 'Unassigned',
        due,
        since: localDay(t.blocker?.raisedAt ?? t.createdAt),
        blocker: t.blocker?.reason,
        href:
          url(project) + (admin ? '/tasks' : '/work/tasks') + '?task=' + t._id,
      });
    }
    for (const p of projects) {
      if (!isProjectManager(p, actor)) continue;
      const project = String(p._id);
      const deadlines = [
        ...(p.timeline?.milestones ?? []),
        {
          title: 'Project deadline',
          dueDate: p.timeline?.endDate,
          status: 'pending',
        },
      ];
      deadlines.forEach((m, i) => {
        const due = dateOnly(m.dueDate);
        if (m.status === 'done' || !due || due > horizon) return;
        rows.push({
          key: 'deadline-' + project + '-' + i,
          category: 'Milestones',
          title: m.title,
          project,
          projectName: p.name,
          due,
          owner: 'Project manager',
          action: 'Check timeline',
          href: url(project) + (admin ? '/edit' : '/work/timeline'),
        });
      });
    }
    return rows;
  }

  private async sales() {
    const rows: ActionRow[] = [];
    const pending = await this.conversions
      .find({ completedAt: { $exists: false } })
      .lean();
    const paths = {
      contact: 'contact',
      estimates: 'estimate',
      audits: 'audit',
    };
    const reserved = new Set(pending.map((r) => r._id));
    for (const c of pending) {
      const [src, id] = c._id.split('-');
      rows.push({
        key: c._id,
        owner: 'Admin',
        category: 'Onboarding',
        title: c.organizationName,
        action: c.invitedAt ? 'Set up project' : 'Resume conversion',
        since: localDay(c.createdAt),
        href: c.invitedAt
          ? '/cpadmin/client-projects/new?organization=' +
            c.organization +
            '&conversion=' +
            c._id
          : '/cpadmin/' + paths[src] + '-submissions/' + id + '?resume=1',
      });
    }
    const models: Record<string, Model<any>> = {
      contact: this.contacts,
      estimates: this.estimates,
      audits: this.audits,
    };
    await Promise.all(
      Object.entries(models).map(async ([source, model]) => {
        const now = new Date();
        const due = followUpDueFilter(now);
        const leads = await model
          .find({
            status: { $ne: 'spam' },
            stage: due.stage,
            ...(source === 'audits'
              ? { email: { $exists: true, $nin: [null, ''] } }
              : {}),
            $or: [...due.$or, { nextFollowUpAt: { $gt: now } }],
          })
          .select(
            'name firstName lastName company email nextFollowUpAt createdAt',
          )
          .lean();
        for (const r of leads) {
          const key = source + '-' + r._id;
          if (reserved.has(key)) continue;
          rows.push({
            key,
            category: 'Leads',
            title:
              r.company ||
              r.name ||
              [r.firstName, r.lastName].filter(Boolean).join(' ') ||
              r.email,
            owner: 'Admin',
            action: r.nextFollowUpAt ? 'Follow up' : 'Review lead',
            due: dateOnly(r.nextFollowUpAt),
            since: localDay(r.createdAt),
            href: '/cpadmin/' + paths[source] + '-submissions/' + r._id,
          });
        }
      }),
    );
    return rows;
  }

  private async latestPayment(
    actor: User,
    home: EmployeeHome,
  ): Promise<ActionRow[]> {
    const payment = await this.work
      .model('PayrollPayment')
      .findOne({ user: actor._id, status: 'paid' })
      .sort({ month: -1 })
      .select('month paidOn')
      .lean();
    home.pay = payment
      ? { month: payment.month!, paidOn: payment.paidOn! }
      : null;
    return [];
  }

  private async personal(
    actor: User,
    base: string,
    today: string,
    home?: EmployeeHome,
  ) {
    const ctx = await this.employment.context(actor);
    const rows: ActionRow[] = [];
    const months = ctx.remoteMonths.slice(-3);
    // Keep older corrections reachable without reading every historical month.
    if (ctx.remoteMonths.length > 3) {
      const corrections = await this.work
        .model('TimesheetDay')
        .distinct('month', {
          user: actor._id,
          status: { $in: ['returned', 'draft'] },
          month: { $in: ctx.remoteMonths.slice(0, -3) },
        });
      months.push(...corrections);
    }
    const sheets = months.length
      ? await this.times.mineForMonths(String(actor._id), months)
      : [];
    const { pending, summary } = personalHours(sheets, today);
    if (home) home.hours = summary;
    const labels = {
      returned: 'Correct returned hours',
      draft: 'Submit draft hours',
      missing: 'Log missing hours',
      today: 'Log today’s hours',
    };
    for (const { date, kind } of pending) {
      rows.push({
        key: 'time-' + date,
        title: labels[kind],
        category: 'Timesheets',
        owner: 'Me',
        action: 'Edit day',
        due: date,
        href:
          base +
          '/timesheet?month=' +
          date.slice(0, 7) +
          '&day=' +
          date +
          '#day-editor',
      });
    }
    return rows;
  }

  private async finance(base: string) {
    const rows: ActionRow[] = [];
    const [undated, settings] = await Promise.all([
      this.entries.countDocuments({ deletedAt: null, month: null }),
      this.settings.findById(FINANCE_SETTINGS_ID).select('defaultRate').lean(),
    ]);
    const href = base + '/finance/transactions';
    if (undated)
      rows.push({
        key: 'finance-undated',
        owner: 'Partner',
        category: 'Finance',
        title:
          undated === 1
            ? 'One transaction needs a date'
            : undated + ' transactions need dates',
        action: 'Review entries',
        href: href + '?show=undated',
      });
    if (!settings?.defaultRate)
      rows.push({
        key: 'finance-rate',
        owner: 'Partner',
        category: 'Finance',
        title: 'Set a default exchange rate',
        action: 'Open transactions',
        href,
      });
    return rows;
  }

  private async company(actor: User, base: string, today: string) {
    const rows: ActionRow[] = [];
    const current = today.slice(0, 7);
    const months = [0, 1, 2, 3].map((offset) =>
      new Date(
        Date.UTC(+current.slice(0, 4), +current.slice(5) - 1 - offset, 1),
      )
        .toISOString()
        .slice(0, 7),
    );
    for (const data of await this.work.periods(months)) {
      const month = data.calendar.month;
      for (const r of data.rows) {
        const id = r.member._id;
        if (id === String(actor._id) || r.paid) continue;
        const reason = blocked(r);
        const review =
          reason === 'not-approved' &&
          !approvalBlock(r, false) &&
          r.totals.submittedDays;
        const setup = reason === 'no-salary' || reason === 'invalid-calendar';
        if (!review && actor.role !== Role.ADMIN) continue;
        if (!review && !setup && (reason || month === current)) continue;
        const href = review ? '/team-hours/' + id : '/payroll';
        rows.push({
          key: 'pay-' + month + '-' + id,
          owner: 'Partner',
          category: review ? 'Team hours' : 'Payroll',
          title: nameOf(r.member) + ' · ' + month,
          action: review
            ? 'Review hours'
            : setup
              ? 'Check setup'
              : 'Review payroll',
          since: month + '-01',
          href: base + href + '?month=' + month + '#record-' + id,
        });
      }
    }
    return rows;
  }
}
