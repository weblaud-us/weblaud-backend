import { Test } from '@nestjs/testing';
import { PDFDocument } from 'pdf-lib';
import request from 'supertest';
import { SelfServiceController } from '../src/modules/work/self-service.controller';
import { FileService } from '../src/modules/file/file.service';
import { ReviewsService } from '../src/modules/work/reviews.service';
import { SelfService } from '../src/modules/work/self-service';
import { todayIn } from '../src/modules/work/calendar';
import { WorkStore } from '../src/modules/work/store';
import { workModels } from '../src/modules/work/models';
import { DeliveryService } from '../src/modules/dashboard/delivery.service';
import { PaymentSchema } from '../src/modules/payment/schemas/payment.schema';
import { ChangeRequestService } from '../src/modules/change-request/change-request.service';
import { ChangeRequestSchema } from '../src/modules/change-request/schemas/change-request.schema';
import mongoose, { Connection, Types } from 'mongoose';
import { randomUUID } from 'node:crypto';
import { Role } from '../src/common/enum/user.role.enum';
import { OrgRole } from '../src/common/enum/org-role.enum';
import {
  ApprovalSchema,
  ApprovalSubjectType,
} from '../src/modules/approval/schemas/approval.schema';
import { ApprovalService } from '../src/modules/approval/approval.service';
import { ProjectFileSchema } from '../src/modules/file/schemas/project-file.schema';
import { TaskSchema } from '../src/modules/task/schemas/task.schema';
const name = 'weblaud_portal_test_' + randomUUID().replaceAll('-', '');
let db: Connection;
const oid = () => new Types.ObjectId();
const org = oid(),
  project = oid(),
  manager = {
    role: Role.MANAGER,
    _id: oid(),
    isActive: true,
    firstName: 'Manager',
    lastName: 'A',
  };
const client = {
  role: Role.USER,
  _id: oid(),
  organization: org,
  orgRole: OrgRole.CLIENT_ADMIN,
  isActive: true,
  firstName: 'Client',
  lastName: 'A',
};
const viewer = { ...client, _id: oid(), orgRole: OrgRole.CLIENT_VIEWER };
const admin = {
  role: Role.ADMIN,
  _id: oid(),
  isActive: true,
  firstName: 'Admin',
  lastName: 'A',
};
const projects = {
  findAccessSubject: async () => ({
    organization: org,
    projectManager: manager._id,
    team: [manager._id],
    name: 'Sample',
  }),
  getClientUserIds: async () => [String(client._id), String(viewer._id)],
  getClientAdminIds: async () => [String(client._id)],
};
const notice = { notify: jest.fn(), notifyMany: jest.fn() },
  audit = { record: jest.fn() };
beforeAll(async () => {
  db = await mongoose
    .createConnection('mongodb://127.0.0.1:27018/' + name, {
      serverSelectionTimeoutMS: 5000,
    })
    .asPromise();
  db.model('ProjectFile', ProjectFileSchema);
  db.model('Approval', ApprovalSchema);
  db.model('Task', TaskSchema);
});
afterAll(async () => {
  if (db?.name === name && /^weblaud_portal_test_[a-f0-9]{32}$/.test(name))
    await db.dropDatabase();
  await db?.close();
});
const file = (options = {}) =>
  db.model('ProjectFile').create({
    project,
    name: 'Asset',
    visibility: 'client',
    uploadedBy: manager._id,
    size: 100,
    storageKey: 'hidden',
    mimeType: 'text/plain',
    ...options,
  });
it('pins the version, rejects private and cross-project files and settles simultaneous decisions once', async () => {
  const service = new ApprovalService(
    db.model('Approval'),
    projects as any,
    notice as any,
    audit as any,
  );
  const send = (ref: unknown) =>
    service.create(
      String(project),
      {
        subjectId: String(ref),
        title: 'Review',
        description: 'Updated layout',
        subjectType: ApprovalSubjectType.DELIVERABLE,
      },
      manager,
    );
  for (const options of [{ visibility: 'internal' }, { project: oid() }])
    await expect(send((await file(options))._id)).rejects.toThrow();
  const f = await file(),
    id = String(f._id);
  const requests = await Promise.allSettled([send(id), send(id)]);
  expect(requests.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect(notice.notifyMany).toHaveBeenCalledTimes(1);
  expect(notice.notifyMany).toHaveBeenCalledWith(
    [String(client._id)],
    expect.objectContaining({ type: 'approval_requested' }),
  );
  await expect(service.approve(id, {}, viewer)).rejects.toThrow();
  await expect(service.approve(id, {}, admin)).rejects.toThrow();
  await expect(
    service.approve(id, {}, { ...client, organization: oid() }),
  ).rejects.toThrow();
  await expect(
    service.reject(id, { comment: '   ' }, client),
  ).rejects.toThrow();
  const decisions = await Promise.allSettled([
    service.reject(id, { comment: 'Change color' }, client),
    service.reject(id, { comment: 'Change layout' }, client),
  ]);
  expect(decisions.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect(notice.notify).toHaveBeenCalledTimes(1);
  const task = await db.model('Task').create({
    project,
    title: 'Fix layout',
    assignee: oid(),
    dueDate: new Date(),
    createdBy: manager._id,
  });
  await expect(
    service.linkTask(id, String(task._id), manager),
  ).rejects.toThrow();
  await db
    .model('Task')
    .updateOne({ _id: task._id }, { $set: { assignee: manager._id } });
  await service.linkTask(id, String(task._id), manager);
  await expect(
    service.linkTask(id, String(task._id), manager),
  ).rejects.toThrow();
  const next = await send((await file({ supersedes: f._id, version: 2 }))._id);
  expect(String(next.previousReview)).toBe(id);
  expect(next.fileVersion).toBe(2);
  const skipped = await file({ supersedes: next.subjectId, version: 3 });
  const latest = await file({ supersedes: skipped._id, version: 4 });
  await expect(send(latest._id)).rejects.toThrow(
    'Finish the previous review first',
  );
  await service.reject(
    String(next._id),
    { comment: 'Please adjust the icon' },
    client,
  );
  expect(String((await send(latest._id)).previousReview)).toBe(
    String(next._id),
  );
  expect(
    (await db.model('ProjectFile').findById(id).select('+reviewPinned'))
      .reviewPinned,
  ).toBe(true);
  await expect(service.approve(id, {}, client)).rejects.toThrow();
});

it('protects delivery sign-off and keeps archived versions available', async () => {
  const svc = new DeliveryService(db, projects as any, {} as any);
  if (!db.models.ChangeRequest) db.model('ChangeRequest', ChangeRequestSchema);
  const f = await file();
  const content = {
    files: [String(f._id)],
    instructions: 'Invite via vault',
    documentation: 'Manual',
    contact: 'Support',
  };
  await expect(
    svc.publish(String(project), manager as any, content),
  ).rejects.toThrow();
  await db.model('Approval').create({
    title: 'Done',
    subjectType: 'deliverable',
    subjectId: f._id,
    project,
    status: 'approved',
    fileName: 'Guide',
    fileVersion: 1,
    requestedBy: manager._id,
  });
  await expect(
    svc.publish(String(project), manager as any, {
      ...content,
      instructions: 'password: hidden',
    }),
  ).rejects.toThrow();
  await svc.publish(String(project), manager as any, content);
  await expect(
    svc.acknowledge(String(project), viewer as any, {}),
  ).rejects.toThrow();
  await svc.acknowledge(String(project), client as any, {});
  await expect(
    svc.acknowledge(String(project), admin as any, { exception: 'Override' }),
  ).rejects.toThrow();
  expect(
    (await svc.overview(String(project), client as any)).pack?.signoff?.by,
  ).toBe(String(client._id));
  await expect(
    svc.overview(String(project), { ...client, organization: oid() } as any),
  ).rejects.toThrow();
});
it('routes issues, prevents duplicate replies and lets the client reopen', async () => {
  const svc = new DeliveryService(db, projects as any, {} as any),
    id = String(oid()),
    p = String(project);
  await svc.support(p, client as any, {
    title: 'Checkout',
    text: 'Issue',
    requestId: id,
  });
  await expect(
    svc.support(p, client as any, {
      id,
      revision: 0,
      text: 'Test',
      status: 'resolved',
    }),
  ).rejects.toThrow();
  await svc.support(p, manager as any, {
    id,
    revision: 0,
    status: 'resolved',
    text: 'Fixed',
    assignee: String(manager._id),
  });
  await expect(
    svc.support(p, client as any, { id, revision: 0, text: 'Stale' }),
  ).rejects.toThrow();
  await svc.support(p, client as any, {
    id,
    revision: 1,
    text: 'Still broken',
  });
  expect((await svc.queue(admin as any))[0].status).toBe('open');
  await expect(svc.queue(manager as any)).rejects.toThrow();
});
it('counts only matching confirmed, non-refund payments', async () => {
  const invoice = oid(),
    payments = db.model('Payment', PaymentSchema);
  const svc = new DeliveryService(
    db,
    projects as any,
    {
      findAccessibleRaw: async () => ({
        _id: invoice,
        number: 'WL-TEST-002',
        total: 100,
        currency: 'USD',
        status: 'partially_paid',
      }),
    } as any,
  );
  for (const fields of [
    {},
    { needsRefund: true },
    { status: 'failed' },
    { status: 'pending' },
    { currency: 'EUR' },
  ])
    await payments.create({
      invoice,
      amount: 15,
      currency: 'USD',
      provider: 'manual',
      status: 'succeeded',
      ...fields,
    });
  const history = await svc.history(String(invoice), client as any);
  expect(history).toMatchObject({ paid: 15, remaining: 85 });
  const reference = String(history.payments[0]._id);
  const receipt = await PDFDocument.load(
    await svc.receipt(String(invoice), reference, client as any),
  );
  expect(receipt.getAuthor()).toBe('WebLaud LLC');
  expect(receipt.getTitle()).toBe('Payment receipt');
  expect(receipt.getPageCount()).toBe(1);
  for (const invalid of await payments.find({
    invoice,
    _id: { $ne: reference },
  }))
    await expect(
      svc.receipt(String(invoice), String(invalid._id), client as any),
    ).rejects.toThrow('Receipt unavailable');
  await expect(
    svc.receipt(String(invoice), String(oid()), client as any),
  ).rejects.toThrow('Receipt unavailable');
  await expect(
    svc.receipt(String(invoice), reference, employee as any),
  ).rejects.toThrow();
});

const employee = {
  role: Role.EMPLOYEE,
  isActive: true,
  firstName: 'First',
  lastName: 'Employee',
  _id: oid(),
};
const outsider = { ...admin, _id: oid() };
function staffFixture() {
  const store = new WorkStore(db, audit as any, notice as any);
  const service = new SelfService(store, {
    context: async () => ({ employmentType: 'remote' }),
  } as any);
  return { service, store };
}
beforeAll(async () => {
  for (const model of workModels)
    db.model(model.name, model.schema as mongoose.Schema);
  db.model(
    'User',
    new mongoose.Schema({
      firstName: String,
      lastName: String,
      role: String,
      isActive: Boolean,
    }),
  );
  await db.model('User').insertMany([employee, admin, outsider, manager]);
});
it('atomically rejects overlapping leave and shares only availability', async () => {
  const { service } = staffFixture(),
    today = todayIn();
  const body = {
    from: today,
    through: today,
    reason: 'Personal appointment',
    reviewer: String(admin._id),
  };
  await expect(
    service.requestLeave(employee as any, {
      ...body,
      reviewer: String(manager._id),
    }),
  ).rejects.toThrow();
  const results = await Promise.allSettled([
    service.requestLeave(employee as any, body),
    service.requestLeave(employee as any, body),
  ]);
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  const page = await service.leavePage(admin as any);
  expect(page.review).toHaveLength(1);
  expect((await service.leavePage(outsider as any)).review).toHaveLength(0);
  const change = {
    owner: String(employee._id),
    id: page.review[0].id,
    state: 'approved',
    decision: 'Covered',
  };
  await expect(service.decideLeave(outsider as any, change)).rejects.toThrow();
  await service.decideLeave(admin as any, change);
  await expect(
    service.decideLeave(employee as any, { ...change, state: 'cancelled' }),
  ).rejects.toThrow();
  const calendar = await service.calendarPage(manager as any);
  expect(calendar.availability).toEqual([
    { name: 'First Employee', from: today, through: today },
  ]);
  expect(JSON.stringify(calendar)).not.toContain(body.reason);
  expect(await db.model('WorkMonth').countDocuments()).toBe(0);
});
it('filters announcements and keeps employment versions private and audited', async () => {
  const { service } = staffFixture();
  const n = {
    title: 'Staff',
    body: 'Message',
    expires: todayIn(),
    target: 'partners',
  };
  await expect(service.announce(employee as any, n)).rejects.toThrow();
  await service.announce(admin as any, n);
  await service.announce(admin as any, {
    ...n,
    target: 'remote',
    title: 'Remote',
  });
  expect(
    (await service.calendarPage(employee as any)).notices.map((v) => v.title),
  ).toEqual(['Remote']);
  const data = {
    buffer: Buffer.from('%PDF-1.5\\nprivate pdf\\n%%EOF'),
  } as Express.Multer.File;
  const b = { owner: String(employee._id), title: 'Letter' };
  await expect(service.publishFile(manager as any, b, data)).rejects.toThrow();
  await service.publishFile(admin as any, b, data);
  const doc = (await service.documentsPage(employee as any)).files[0];
  expect(doc).not.toHaveProperty('payload');
  const id = String(doc._id);
  await expect(service.download(outsider as any, id)).rejects.toThrow();
  expect(await service.download(employee as any, id)).toEqual(data.buffer);
  await service.publishFile(admin as any, { previous: id }, data);
  await expect(
    service.publishFile(admin as any, { previous: id }, data),
  ).rejects.toThrow();
  const files = (await service.documentsPage(employee as any)).files;
  expect(files).toHaveLength(2);
  expect(files.find((v) => v.version === 1)?.access).toHaveLength(1);
  expect(
    await service.documentsPage(client as any).catch(() => null),
  ).toBeNull();
});

it('keeps goal content between participants, snoozes reminders, and closes them on resolution', async () => {
  const { store, service } = staffFixture(),
    reviews = new ReviewsService(store, service),
    id = String(oid()),
    today = todayIn();
  const input = {
    requestId: id,
    due: today,
    title: 'Private plan',
    reviewer: String(admin._id),
    text: 'Confidential objective',
    reminder: 'on',
  };
  await reviews.create(employee as any, input);
  await expect(reviews.create(employee as any, input)).rejects.toThrow();
  expect((await reviews.list(outsider as any)).goals).toHaveLength(0);
  expect(
    await reviews.reminders(employee as any, '/portal', today),
  ).toHaveLength(1);
  await reviews.change(employee as any, { id, revision: 0, days: '3' });
  expect(
    await reviews.reminders(employee as any, '/portal', today),
  ).toHaveLength(0);
  expect(
    await reviews.reminders(employee as any, '/portal', '2099-12-31'),
  ).toHaveLength(1);
  await reviews.change(employee as any, {
    id,
    revision: 1,
    state: 'submitted',
    text: 'Done',
  });
  const messages = await reviews.reminders(admin as any, '/cpadmin', today);
  expect(messages).toHaveLength(1);
  expect(JSON.stringify(messages)).not.toContain('Confidential');
  const response = { id, revision: 2, state: 'completed', text: 'Excellent' };
  await expect(reviews.change(outsider as any, response)).rejects.toThrow();
  await expect(reviews.change(employee as any, response)).rejects.toThrow();
  await reviews.change(admin as any, response);
  expect(await reviews.reminders(admin as any, '/cpadmin', today)).toHaveLength(
    0,
  );
  expect((await reviews.list(employee as any)).goals[0].notes).toHaveLength(3);
});

it('routes support reminders by current project and organization without exposing message content', async () => {
  const projectsModel = db.model(
    'ClientProject',
    new mongoose.Schema({
      name: String,
      organization: mongoose.Schema.Types.ObjectId,
      projectManager: mongoose.Schema.Types.ObjectId,
      team: [mongoose.Schema.Types.ObjectId],
    }),
  );
  const p = oid(),
    id = String(oid()),
    projectId = String(p);
  await projectsModel.create({
    _id: p,
    name: 'Sample',
    organization: org,
    projectManager: manager._id,
    team: [],
  });
  const svc = new DeliveryService(
    db,
    { ...projects, findVisibleProjectIds: async () => [p] } as any,
    {} as any,
  );
  await svc.support(projectId, client as any, {
    requestId: id,
    title: 'Mobile layout',
    text: 'Confidential comment',
  });
  const rows = await svc.actions(manager as any, false);
  expect(rows).toHaveLength(1);
  expect(rows[0].href).toBe(
    '/portal/projects/' + projectId + '/delivery#record-' + id,
  );
  expect(JSON.stringify(rows)).not.toContain('Confidential');
  await projectsModel.updateOne(
    { _id: p },
    { $set: { projectManager: outsider._id } },
  );
  expect(await svc.actions(manager as any, false)).toHaveLength(0);
  expect(
    await svc.actions({ ...manager, _id: outsider._id } as any, false),
  ).toHaveLength(1);
  await projectsModel.updateOne(
    { _id: p },
    { $set: { projectManager: manager._id } },
  );
  await svc.support(projectId, manager as any, {
    id,
    revision: 0,
    status: 'waiting',
    text: 'Please confirm.',
  });
  expect((await svc.actions(client as any, false)).map((r) => r.key)).toContain(
    'support-' + id,
  );
  expect(await svc.actions(viewer as any, false)).toHaveLength(0);
  await expect(
    svc.support(projectId, viewer as any, { id, revision: 1, text: 'Answer' }),
  ).rejects.toThrow();
  await projectsModel.updateOne({ _id: p }, { $set: { organization: oid() } });
  expect(await svc.actions(client as any, false)).toHaveLength(0);
});

it('retains the local upload location for authenticated downloads and blocks viewer file changes', async () => {
  const upload = jest
    .fn()
    .mockResolvedValue({ key: 'local/guide.pdf', location: 'local/guide.pdf' });
  const svc = new FileService(
    db.model('ProjectFile'),
    { upload } as any,
    projects as any,
    {} as any,
  );
  const pdf = {
    originalname: 'guide.pdf',
    size: 140,
    mimetype: 'application/pdf',
  } as Express.Multer.File;
  await expect(svc.upload(String(project), pdf, {}, viewer)).rejects.toThrow(
    'client administrator',
  );
  expect(upload).not.toHaveBeenCalled();
  const result = await svc.upload(String(project), pdf, {}, client);
  expect(result).not.toHaveProperty('storageKey');
  const doc = await db
    .model('ProjectFile')
    .findOne({ storageKey: 'local/guide.pdf' });
  expect(doc.name).toBe('guide.pdf');
  const demoted = { ...viewer, _id: client._id };
  await expect(svc.remove(String(doc._id), demoted)).rejects.toThrow(
    'client administrator',
  );
  await expect(
    svc.update(String(doc._id), { name: 'other' }, demoted),
  ).rejects.toThrow('client administrator');
});

it('accepts a full 4 MiB employment PDF through multipart and rejects one extra byte', async () => {
  const { service } = staffFixture();
  const mod = await Test.createTestingModule({
    controllers: [SelfServiceController],
    providers: [
      { provide: SelfService, useValue: service },
      { provide: ReviewsService, useValue: {} },
      {
        provide: WorkStore,
        useValue: {
          model: () => ({ exists: async () => true }),
          ready: async () => undefined,
        },
      },
    ],
  }).compile();
  const app = mod.createNestApplication();
  app.use((req, _res, next) => {
    req.user = admin;
    next();
  });
  await app.init();
  try {
    const file = Buffer.alloc(4 * 1024 * 1024, 32);
    file.write('%PDF-1.5');
    file.write('%%EOF', file.length - 5);
    const publish = (bytes: Buffer) =>
      request(app.getHttpServer())
        .post('/work/services/publish')
        .field('owner', String(employee._id))
        .field('title', 'Maximum size')
        .attach('file', bytes, 'confirmation.pdf');
    await publish(file).expect(201);
    await publish(Buffer.concat([file, Buffer.from(' ')])).expect(413);
    const docs = await service.documentsPage(employee as any);
    const doc = docs.files.find((row) => row.title === 'Maximum size');
    expect(doc).toBeDefined();
    const result = await service.download(employee as any, String(doc!._id));
    expect(result.equals(file)).toBe(true);
  } finally {
    await app.close();
  }
});

it('sends priced changes only to current approvers, including after a requester loses access', async () => {
  const changes = db.model('ChangeRequest', ChangeRequestSchema);
  const notifyMany = jest.fn();
  const service = new ChangeRequestService(
    changes,
    { ...projects, getBudgetCurrency: async () => 'USD' } as any,
    { notifyMany } as any,
    audit as any,
    {} as any,
  );
  await service.create(
    String(project),
    { title: 'Extra work', priceAmount: 40 },
    manager,
  );
  const pending = await changes.create({
    project,
    title: 'Earlier request',
    requestedBy: viewer._id,
    priceAmount: 0,
    status: 'requested',
  });
  await service.quote(String(pending._id), { priceAmount: 50 }, manager);
  expect(notifyMany).toHaveBeenCalledTimes(2);
  for (const [recipients] of notifyMany.mock.calls)
    expect(recipients).toEqual([String(client._id)]);
});
