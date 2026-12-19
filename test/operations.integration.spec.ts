import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import mongoose, { Connection, Types } from 'mongoose';
import { Role } from '../src/common/enum/user.role.enum';
import { OrgRole } from '../src/common/enum/org-role.enum';
import { ClientProjectService } from '../src/modules/client-project/client-project.service';
import { OrganizationService } from '../src/modules/organization/organization.service';
import { TaskService } from '../src/modules/task/task.service';
import { TaskStatus } from '../src/modules/task/schemas/task.schema';
import { KickoffService } from '../src/modules/dashboard/kickoff.service';
import { ConversionService } from '../src/modules/dashboard/conversion.service';
import { TodayService } from '../src/modules/dashboard/today.service';
import {
  Invoice,
  InvoiceSchema,
} from '../src/modules/invoice/schemas/invoice.schema';
import {
  Contract,
  ContractSchema,
} from '../src/modules/contract/schemas/contract.schema';
import {
  Feature,
  FeatureSchema,
} from '../src/modules/feature/schemas/feature.schema';
import {
  LeadConversion,
  LeadConversionSchema,
} from '../src/modules/dashboard/conversion.schema';
import { User, UserSchema } from '../src/modules/users/schemas/user.schema';
import {
  Organization,
  OrganizationSchema,
} from '../src/modules/organization/schemas/organization.schema';
import {
  ClientProject,
  ClientProjectSchema,
} from '../src/modules/client-project/schemas/client-project.schema';
import { Task, TaskSchema } from '../src/modules/task/schemas/task.schema';
import {
  Contact,
  ContactSchema,
} from '../src/modules/contact/schemas/contact.schema';
import {
  Estimate,
  EstimateSchema,
} from '../src/modules/estimates/schemas/estimate.schema';
import { Audit, AuditSchema } from '../src/modules/audits/schemas/audit.schema';

const dbName = 'weblaud_operations_test_' + randomUUID().replaceAll('-', '');
let db: Connection;
const audit = { record: jest.fn() };
const notify = { notify: jest.fn(), notifyMany: jest.fn() };
const admin = {
  _id: new Types.ObjectId(),
  role: Role.ADMIN,
  isActive: true,
} as User;
const pm = { ...admin, _id: new Types.ObjectId(), role: Role.MANAGER };
const other = { ...pm, _id: new Types.ObjectId() };
const employee = { ...other, role: Role.EMPLOYEE };
beforeAll(async () => {
  db = await mongoose
    .createConnection('mongodb://127.0.0.1:27018/' + dbName, {
      serverSelectionTimeoutMS: 5000,
    })
    .asPromise();
});
afterAll(async () => {
  if (
    db?.name === dbName &&
    /^weblaud_operations_test_[a-f0-9]{32}$/.test(dbName)
  )
    await db.dropDatabase();
  await db?.close();
});

it('resumes invites and project creation, scopes tasks, checks evidence and activates only once', async () => {
  const projects = db.model(ClientProject.name, ClientProjectSchema),
    tasks = db.model(Task.name, TaskSchema);
  const users = db.model(User.name, UserSchema),
    orgs = db.model(Organization.name, OrganizationSchema);
  const invoices = db.model(Invoice.name, InvoiceSchema),
    contracts = db.model(Contract.name, ContractSchema);
  db.model(Feature.name, FeatureSchema);
  const leads = db.model(Contact.name, ContactSchema),
    estimates = db.model(Estimate.name, EstimateSchema),
    audits = db.model(Audit.name, AuditSchema);
  const conversions = db.model(LeadConversion.name, LeadConversionSchema);
  const contact = await leads.create({
    firstName: 'T',
    lastName: 'Client',
    email: 'sample@example.test',
    message: 'Hello',
  });
  const dto = {
    id: String(contact._id),
    source: 'contact' as const,
    organizationName: 'Client Ltd',
    firstName: 'Test',
    lastName: 'Client',
    email: contact.email,
  };
  const invite = jest
    .fn()
    .mockRejectedValueOnce(new Error('interrupted'))
    .mockImplementation((d) => users.create(d));
  const accounts = {
    findByEmail: (email: string) => users.findOne({ email }),
    invite,
    findStaff: async () => [pm, other],
  };
  const clients = new ClientProjectService(
    projects as any,
    accounts as any,
    notify as any,
    audit as any,
  );
  const board = new TaskService(tasks as any, clients, notify as any);
  const kickoff = new KickoffService(
    projects,
    users,
    contracts,
    invoices,
    tasks,
    audit as any,
  );
  const convert = new ConversionService(
    conversions,
    projects,
    leads,
    estimates,
    audits,
    orgs,
    new OrganizationService(orgs as any, audit as any),
    accounts as any,
    clients,
  );
  const portal = {
    attentionSources: jest.fn().mockResolvedValue({
      contracts: [],
      mentions: [],
      invoices: [],
      changeRequests: [],
      approvals: [],
      staff: null,
    }),
  };
  const context = { context: async () => ({ remoteMonths: [] }) };
  const today = new TodayService(
    portal as any,
    clients,
    kickoff,
    context as any,
    {} as any,
    {} as any,
    projects,
    tasks,
    contracts,
    leads,
    estimates,
    audits,
    conversions,
    {} as any,
    {} as any,
  );
  const actor = String(admin._id);
  await expect(convert.convert(dto, actor)).rejects.toThrow('interrupted');
  const resume = await convert.resume('contact-' + dto.id);
  expect(resume.email).toBe(dto.email);
  const conversion = (await convert.convert(
    { ...dto, organization: String(resume.organization) },
    actor,
  ))!;
  await convert.convert(dto, actor);
  expect(await orgs.countDocuments()).toBe(1);
  expect(invite).toHaveBeenCalledTimes(2);
  expect((await leads.findById(contact._id))!.stage).toBe('won');
  const linked = {
    organization: String(conversion.organization),
    name: 'Site',
    projectManager: String(pm._id),
    team: [String(other._id)],
    timeline: { milestones: [{ title: 'Launch' }] },
  };
  const id = String((await convert.project(conversion._id, linked, actor))._id);
  await convert.project(conversion._id, linked, actor);
  expect(await projects.countDocuments()).toBe(1);
  const client = (await users.findOne({ email: dto.email }))!;
  const outsider = { ...client.toObject(), organization: new Types.ObjectId() };
  await expect(kickoff.read(id, outsider)).rejects.toThrow();
  await expect(
    clients.update(id, { status: 'active' } as any, actor),
  ).rejects.toThrow();
  await expect(
    kickoff.change(id, { action: 'activate', revision: 0 }, admin),
  ).rejects.toThrow();
  expect((await kickoff.read(id, client))!.items.map((i) => i.key)).toEqual([
    'agreement',
    'deposit',
    'assets',
    'access',
  ]);
  await users.create({
    ...other,
    firstName: 'Dev',
    lastName: 'User',
    email: 'dev@example.test',
  });
  const task = await tasks.create({
    title: 'Research',
    project: id,
    createdBy: pm._id,
    clientVisible: true,
    assignee: other._id,
    dueDate: new Date('2024-01-01'),
  });
  const taskId = String(task._id);
  await expect(
    board.setBlocker(taskId, 'missing file', client),
  ).rejects.toThrow();
  await board.setBlocker(taskId, 'missing file', pm);
  expect((await board.findForProject(id, client))[0].blocker).toBeUndefined();
  const queue = await today.list(pm, {});
  expect(queue.unavailable).toEqual([]);
  expect(queue.counts.blocked).toBe(1);
  expect((await today.list(other, {})).counts.blocked).toBe(1);
  expect(
    (await today.list({ ...other, _id: new Types.ObjectId() }, {})).counts
      .blocked,
  ).toBe(0);
  expect((await today.list(admin, { area: 'cpadmin' })).counts.blocked).toBe(1);
  expect(queue.counts.overdue).toBe(0);
  expect((await today.list(client, {})).items.some((r) => r.blocker)).toBe(
    false,
  );
  const viewer = {
    ...client.toObject(),
    orgRole: OrgRole.CLIENT_VIEWER,
  } as User;
  const readOnly = await today.list(viewer, { home: '1' });
  expect(readOnly.home).toBeUndefined();
  expect(readOnly.items).toEqual([]);
  expect(
    (
      await today.list(
        { ...viewer, organization: new Types.ObjectId() } as any,
        { home: '1' },
      )
    ).setupProjects,
  ).toEqual([]);
  await expect(today.list(employee, { area: 'cpadmin' })).rejects.toThrow();
  portal.attentionSources.mockClear();
  expect((await today.list(employee, {})).total).toBe(0);
  expect(portal.attentionSources).not.toHaveBeenCalled();
  await board.setBlocker(taskId, null, pm);
  expect((await today.list(pm, {})).counts.overdue).toBe(1);
  await board.setBlocker(taskId, 'waiting again', pm);
  await board.reorder(
    { positions: [{ id: taskId, status: TaskStatus.DONE, order: 0 }] },
    pm,
  );
  const finished = (await board.findForProject(id, pm))[0];
  expect(finished.blocker).toBeUndefined();
  expect(finished.blockerHistory).toHaveLength(2);
  expect(
    (await board.findForProject(id, client))[0].blockerHistory,
  ).toBeUndefined();
  expect((await today.list(pm, {})).counts.blocked).toBe(0);
  const ref = {
    project: new Types.ObjectId(id),
    organization: conversion.organization,
  };
  await contracts.collection.insertOne({
    ...ref,
    type: 'contract',
    status: 'accepted',
  });
  await invoices.collection.insertOne({
    ...ref,
    type: 'deposit',
    status: 'paid',
    organization: new Types.ObjectId(),
  });
  expect(
    (await kickoff.read(id, admin))!.items.find((i) => i.key === 'deposit')
      ?.done,
  ).toBe(false);
  await expect(
    kickoff.change(id, { revision: 0, action: 'skip', step: 'deposit' }, admin),
  ).rejects.toThrow();
  await kickoff.change(
    id,
    { revision: 0, action: 'skip', step: 'deposit', reason: 'Waived' },
    admin,
  );
  expect(JSON.stringify(await kickoff.read(id, client))).not.toContain(
    'Waived',
  );
  await expect(
    kickoff.change(
      id,
      { revision: 0, action: 'complete', step: 'assets' },
      client,
    ),
  ).rejects.toThrow();
  await expect(
    kickoff.change(
      id,
      { revision: 1, action: 'complete', step: 'assets' },
      { ...client.toObject(), orgRole: OrgRole.CLIENT_VIEWER },
    ),
  ).rejects.toThrow();
  await kickoff.change(
    id,
    { revision: 1, action: 'complete', step: 'assets' },
    client,
  );
  await kickoff.change(
    id,
    { revision: 2, action: 'complete', step: 'access' },
    client,
  );
  await kickoff.change(
    id,
    { revision: 3, action: 'complete', step: 'meeting' },
    pm,
  );
  expect((await kickoff.read(id, admin))!.ready).toBe(true);
  await expect(
    kickoff.change(id, { action: 'activate', revision: 4 }, pm),
  ).rejects.toThrow();
  await kickoff.change(id, { action: 'activate', revision: 4 }, admin);
  await expect(
    kickoff.change(id, { action: 'activate', revision: 4 }, admin),
  ).rejects.toThrow();
  expect((await projects.findById(id))!.status).toBe('active');
  expect((await today.list(admin, { area: 'cpadmin' })).unavailable).toEqual(
    [],
  );
});

it('keeps an employee’s own timesheet independent from partner finance and other staff', async () => {
  const periods = jest.fn().mockResolvedValue([]);
  const entries = { countDocuments: jest.fn().mockResolvedValue(2) };
  const settings = {
    findById: () => ({
      select: () => ({ lean: async () => ({ defaultRate: null }) }),
    }),
  };
  const context = { context: async () => ({ remoteMonths: ['2026-11'] }) };
  const paid = jest.fn().mockReturnValue({
    sort: () => ({
      select: () => ({
        lean: async () => ({
          month: '2026-11',
          paidOn: '2026-12-07',
          amount: 987654,
        }),
      }),
    }),
  });
  const mineForMonths = jest.fn().mockResolvedValue([
    {
      canEdit: true,
      days: [
        { date: '2026-11-01', status: 'returned' },
        { date: '2026-11-02', status: 'submitted' },
      ],
      totals: { missingDays: ['2026-11-03'] },
      calendar: { working: [] },
      eligibility: {},
    },
  ]);
  const unused = {} as any;
  const actions = new TodayService(
    unused,
    unused,
    unused,
    context as any,
    { mineForMonths } as any,
    { periods, model: () => ({ findOne: paid }) } as any,
    unused,
    unused,
    unused,
    unused,
    unused,
    unused,
    unused,
    entries as any,
    settings as any,
  );
  const mineOnly = await actions.list(employee, {});
  expect(mineOnly.total).toBe(2);
  expect(mineOnly.home).toBeUndefined();
  expect(paid).not.toHaveBeenCalled();
  const own = await actions.list(employee, { home: '1', limit: '1' });
  expect(own.home?.hours?.next?.kind).toBe('returned');
  expect(own.home?.company).toBeUndefined();
  expect(own.home?.pay).toEqual({ month: '2026-11', paidOn: '2026-12-07' });
  expect(paid).toHaveBeenCalledWith({ user: employee._id, status: 'paid' });
  expect(JSON.stringify(own)).not.toContain('987654');
  expect(
    mineOnly.items.every((i) => i.href.startsWith('/portal/timesheet?')),
  ).toBe(true);
  expect(mineForMonths).toHaveBeenCalledWith(String(employee._id), ['2026-11']);
  expect(entries.countDocuments).not.toHaveBeenCalled();
  expect(periods).not.toHaveBeenCalled();
  const combined = await actions.list({ ...employee, isPartner: true }, {});
  expect(combined.unavailable).toEqual([]);
  expect(combined.items.filter((i) => i.category === 'Finance')).toHaveLength(
    0,
  );
  expect(periods).toHaveBeenCalledTimes(1);
  expect(periods.mock.calls[0][0]).toHaveLength(4);
  const preview = await actions.list(
    { ...employee, isPartner: true },
    { home: '1', limit: '1' },
  );
  expect(preview.items).toHaveLength(1);
  expect(preview.home?.company?.finance).toBe(0);
  expect(entries.countDocuments).not.toHaveBeenCalled();
  expect(preview.home?.hours?.remaining).toBe(2);
  mineForMonths.mockRejectedValueOnce(new Error('unavailable'));
  expect((await actions.list(employee, {})).unavailable).toEqual([
    'Timesheets',
  ]);
});
