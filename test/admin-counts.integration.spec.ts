import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { getConnectionToken, MongooseModule } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Connection, Types } from 'mongoose';
import request from 'supertest';
import { AdminCountsController } from '../src/modules/dashboard/admin-counts.controller';
import { AuditSchema } from '../src/modules/audits/schemas/audit.schema';
import { ApplicationSchema } from '../src/modules/career/schemas/application.schema';
import { CareerSchema } from '../src/modules/career/schemas/career.schema';
import { ContactSchema } from '../src/modules/contact/schemas/contact.schema';
import { EstimateSchema } from '../src/modules/estimates/schemas/estimate.schema';
import { InsightSchema } from '../src/modules/insights/schemas/insight.schema';
import { ProjectSchema } from '../src/modules/project/schema/project.schema';
import { ServiceSchema } from '../src/modules/services/schemas/service.schema';
import { TeamMemberSchema } from '../src/modules/team/schemas/team-member.schema';
import { TestimonialSchema } from '../src/modules/testimonial/schemas/testimonial.schema';
import { LeadsService } from '../src/modules/leads/leads.service';
import { ClientProjectController } from '../src/modules/client-project/client-project.controller';
import { ClientProjectService } from '../src/modules/client-project/client-project.service';
import { ClientProjectSchema } from '../src/modules/client-project/schemas/client-project.schema';
import { ContractController } from '../src/modules/contract/contract.controller';
import { ContractService } from '../src/modules/contract/contract.service';
import { ContractSchema } from '../src/modules/contract/schemas/contract.schema';
import { InvoiceController } from '../src/modules/invoice/invoice.controller';
import { InvoiceService } from '../src/modules/invoice/invoice.service';
import { InvoiceSchema } from '../src/modules/invoice/schemas/invoice.schema';
import { OrganizationSchema } from '../src/modules/organization/schemas/organization.schema';
import { UserSchema } from '../src/modules/users/schemas/user.schema';
import { Role } from '../src/common/enum/user.role.enum';

const dbName = 'weblaud_counts_test_' + randomUUID().replaceAll('-', '');
let app: INestApplication;
let db: Connection;

beforeAll(async () => {
  const mod = await Test.createTestingModule({
    imports: [
      MongooseModule.forRoot('mongodb://127.0.0.1:27018', {
        dbName,
        serverSelectionTimeoutMS: 5000,
      }),
      MongooseModule.forFeature([
        { name: 'Contact', schema: ContactSchema },
        { name: 'Estimate', schema: EstimateSchema },
        { name: 'Audit', schema: AuditSchema },
        { name: 'Application', schema: ApplicationSchema },
        { name: 'Project', schema: ProjectSchema },
        { name: 'Insight', schema: InsightSchema },
        { name: 'Service', schema: ServiceSchema },
        { name: 'TeamMember', schema: TeamMemberSchema },
        { name: 'Testimonial', schema: TestimonialSchema },
        { name: 'Career', schema: CareerSchema },
        { name: 'Organization', schema: OrganizationSchema },
        { name: 'User', schema: UserSchema },
        { name: 'ClientProject', schema: ClientProjectSchema },
        { name: 'Invoice', schema: InvoiceSchema },
        { name: 'Contract', schema: ContractSchema },
      ]),
    ],
    controllers: [
      AdminCountsController,
      ClientProjectController,
      InvoiceController,
      ContractController,
    ],
    providers: [
      ClientProjectService,
      InvoiceService,
      ContractService,
      LeadsService,
    ],
  })
    .useMocker(() => ({}))
    .compile();
  app = mod.createNestApplication();
  db = mod.get(getConnectionToken());
  app.use((req, _res, next) => {
    req.user = { role: req.headers['x-test-role'] };
    next();
  });
  await app.init();
  await Promise.all(Object.values(db.models).map((m) => m.init()));
});

afterAll(async () => {
  if (db?.name === dbName && /^weblaud_counts_test_[a-f0-9]{32}$/.test(dbName))
    await db.dropDatabase();
  await app?.close();
});

it('returns only admin counts with the same filters as the lists', async () => {
  const get = (path: string, role = 'admin') =>
    request(app.getHttpServer())
      .get('/dashboard/admin/' + path)
      .set('x-test-role', role);
  for (const path of ['unread', 'content-counts'])
    await get(path, 'manager').expect(403);
  await db
    .model('Contact')
    .collection.insertMany([{ status: 'new' }, { status: 'spam' }]);
  await db
    .model('Audit')
    .collection.insertMany([
      { status: 'new' },
      { status: 'new', email: 'claimed@example.test' },
      { status: 'read', email: 'read@example.test' },
    ]);
  await db
    .model('Application')
    .collection.insertMany([{ status: 'new' }, { status: 'new' }]);
  await db
    .model('Project')
    .collection.insertMany([
      { publicationStatus: 'draft' },
      { publicationStatus: 'illustrative' },
      { publicationStatus: 'verified' },
      { name: 'Legacy' },
    ]);
  await db.model('TeamMember').collection.insertOne({ isActive: false });
  await get('unread')
    .expect('Cache-Control', /no-store/)
    .expect(200, {
      newSubmissions: 1,
      newEstimates: 0,
      newAudits: 1,
      newApplicants: 2,
    });
  await get('content-counts')
    .expect('Cache-Control', /no-store/)
    .expect(200, {
      projects: 2,
      insights: 0,
      services: 0,
      team: 1,
      testimonials: 0,
      careers: 0,
    });
});

it('keeps the admin lists small, searchable and restricted to administrators', async () => {
  const org = new Types.ObjectId();
  const staff = new Types.ObjectId();
  const project = new Types.ObjectId();
  const name = 'Example';
  const get = (path: string, role = 'admin') =>
    request(app.getHttpServer()).get(path).set('x-test-role', role);
  for (const path of ['client-projects', 'contracts', 'invoices'])
    await get('/' + path + '?view=list', 'manager').expect(403);

  await db
    .model('Organization')
    .collection.insertOne({ _id: org, name, logo: 'large' });
  await db.model('User').collection.insertOne({
    _id: staff,
    firstName: 'Sam',
    lastName: 'Jones',
    email: 'sam@example.test',
  });
  await db.model('ClientProject').collection.insertOne({
    _id: project,
    organization: org,
    projectManager: staff,
    name: 'App',
    progress: 25,
    status: 'active',
    description: 'large',
    budget: { amount: 50 },
  });
  await db.model('Invoice').collection.insertOne({
    organization: org,
    project,
    number: 'INV-1',
    total: 100,
    currency: 'USD',
    status: 'sent',
    billToName: 'Sam',
    lineItems: [{ description: 'large' }],
  });
  await db.model('Contract').collection.insertMany([
    {
      title: 'NDA',
      type: 'nda',
      status: 'sent',
      recipient: { email: 'a@example.test' },
      acceptance: { signatureImage: 'large' },
      accessTokenHash: 'secret',
    },
    {
      title: 'Agreement',
      type: 'contract',
      status: 'sent',
      organization: org,
      project,
    },
  ]);
  const organization = { _id: String(org), name };
  const ref = { _id: String(project), name: 'App' };
  expect((await get('/client-projects?view=list').expect(200)).body).toEqual([
    {
      ...ref,
      organization,
      status: 'active',
      progress: 25,
      projectManager: {
        _id: String(staff),
        firstName: 'Sam',
        lastName: 'Jones',
      },
    },
  ]);
  expect((await get('/invoices?view=list').expect(200)).body).toEqual([
    {
      _id: expect.any(String),
      organization,
      project: ref,
      number: 'INV-1',
      billToName: 'Sam',
      total: 100,
      currency: 'USD',
      status: 'sent',
    },
  ]);
  expect((await get('/contracts?view=list&type=nda').expect(200)).body).toEqual(
    [
      {
        _id: expect.any(String),
        title: 'NDA',
        type: 'nda',
        status: 'sent',
        organization: null,
        recipient: { email: 'a@example.test' },
      },
    ],
  );
  expect((await get('/invoices').expect(200)).body[0].lineItems).toHaveLength(
    1,
  );
  const actor = { role: Role.ADMIN, _id: staff };
  const [bill] = await app
    .get(InvoiceService)
    .findForPortalUser(actor, { attentionOnly: true });
  expect(bill.lineItems).toBeUndefined();
  expect(bill.project).toMatchObject({ name: 'App' });
  const docs = await app
    .get(ContractService)
    .findForPortalUser(actor, undefined, { attentionOnly: true });
  expect(docs).toHaveLength(2);
  expect(docs.every((doc) => !doc.acceptance && !doc.recipient)).toBe(true);
});

it('preserves the lead time window, eligibility and follow-up filters in grouped reads', async () => {
  const now = new Date('2026-10-05T00:00:00Z');
  const recent = {
    createdAt: now,
    nextFollowUpAt: now,
    attribution: { utmSource: 'search' },
  };
  const models = ['Contact', 'Estimate', 'Audit'].map((source) =>
    db.model('TestLead' + source, db.model(source).schema),
  );
  await models[0].collection.insertMany([
    { ...recent, status: 'spam' },
    { ...recent, stage: 'contacted', heardAbout: 'other' },
  ]);
  await models[1].collection.insertOne({
    createdAt: new Date('2025-01-01'),
    stage: 'won',
  });
  await models[2].collection.insertMany([
    { ...recent },
    { ...recent, email: 'a@example.test', stage: 'lost' },
  ]);
  const summary = await new LeadsService(
    models[0],
    models[1],
    models[2],
  ).summary(now);
  expect(summary.stages).toMatchObject({
    new: 0,
    contacted: 1,
    won: 1,
    lost: 1,
  });
  expect(summary.followUpsDue).toBe(1);
  expect(summary.sources).toMatchObject({
    total: 2,
    heardAbout: { other: 1, unknown: 1 },
    auditsRunUnclaimed: 1,
    utmSources: [{ source: 'search', count: 2 }],
  });
});
