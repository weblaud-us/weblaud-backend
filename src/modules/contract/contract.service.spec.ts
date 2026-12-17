import {
  BadRequestException,
  ForbiddenException,
  GoneException,
} from '@nestjs/common';
import { createHash } from 'crypto';
import { PDFDocument } from 'pdf-lib';
import { Writable } from 'node:stream';

// Sibling services are stubbed before the real ones load — several
// transitively import the User schema, which SchemaFactory can't build under
// ts-jest's isolated per-file compilation (see invoice.service.spec.ts). All
// behaviour comes from the mocks built in makeService below.
jest.mock('src/modules/users/users.service', () => ({
  UsersService: class UsersService {},
}));
jest.mock('src/modules/notification/notification.service', () => ({
  NotificationService: class NotificationService {},
}));
jest.mock('src/modules/mail/mail.service', () => ({
  MailService: class MailService {},
}));
jest.mock('src/modules/mail/dashboard-notifier.service', () => ({
  DashboardNotifierService: class DashboardNotifierService {},
}));
jest.mock('src/modules/audit-log/audit-log.service', () => ({
  AuditLogService: class AuditLogService {},
}));
jest.mock('src/modules/client-project/client-project.service', () => ({
  ClientProjectService: class ClientProjectService {},
}));

const readStoredFile = jest.fn();
jest.mock('src/common/utils/stored-file-streamer.util', () => ({
  readStoredFile: (...args: unknown[]) => readStoredFile(...args),
  streamStoredFile: jest.fn(),
}));

import { ContractService } from './contract.service';
import { ContractStatus, ContractType } from './schemas/contract.schema';
import { Role } from 'src/common/enum/user.role.enum';
import { OrgRole } from 'src/common/enum/org-role.enum';

const ORG = 'cccccccccccccccccccccccc';
const DOC_ID = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const USER = 'dddddddddddddddddddddddd';

const FILE = Buffer.from('%PDF-1.4 the agreed bytes');
const FILE_SHA = createHash('sha256').update(FILE).digest('hex');

const clientAdmin = {
  _id: USER,
  role: Role.USER,
  organization: ORG,
  orgRole: OrgRole.CLIENT_ADMIN,
};
const clientViewer = { ...clientAdmin, orgRole: OrgRole.CLIENT_VIEWER };
const admin = { _id: USER, role: Role.ADMIN };

const signDto = { name: 'Cole Patton', consent: true };

/**
 * A stand-in for a Mongoose document: the fields the service reads plus a
 * save()/toObject() pair, so the tests exercise the real state machine
 * rather than a mock of it.
 */
function makeDoc(overrides: Record<string, any> = {}) {
  const doc: any = {
    _id: { toString: () => DOC_ID },
    organization: ORG,
    type: ContractType.CONTRACT,
    title: 'Master Service Agreement',
    documentUrl: '/tmp/msa.pdf',
    documentSha256: FILE_SHA,
    version: 1,
    status: ContractStatus.SENT,
    requiresCountersign: false,
    viewCount: 0,
    createdBy: USER,
    ...overrides,
  };
  doc.save = jest.fn().mockResolvedValue(doc);
  doc.toObject = () => ({ ...doc });
  return doc;
}

function makeService(doc: any = makeDoc(), modelOverrides: any = {}) {
  const model: any = {
    findById: jest.fn().mockResolvedValue(doc),
    findOne: jest.fn().mockResolvedValue(doc),
    create: jest.fn().mockImplementation((input: any) => ({ ...input })),
    ...modelOverrides,
  };

  const deps = {
    uploadService: { upload: jest.fn(), delete: jest.fn() },
    users: { findClientAdmins: jest.fn().mockResolvedValue([]) },
    notifications: { notifyMany: jest.fn().mockResolvedValue(undefined) },
    mail: {
      sendEmail: jest.fn().mockResolvedValue(undefined),
      sendEmailInBackground: jest.fn(),
    },
    dashboardNotifier: { notifyNew: jest.fn().mockResolvedValue(undefined) },
    auditLog: { record: jest.fn().mockResolvedValue(undefined) },
    projects: {
      findAccessSubject: jest.fn().mockResolvedValue({}),
      findForPortalUser: jest.fn().mockResolvedValue([]),
    },
    config: { get: jest.fn().mockReturnValue('https://weblaud.com/portal') },
  };

  const service = new ContractService(
    model,
    deps.uploadService as any,
    deps.users as any,
    deps.notifications as any,
    deps.mail as any,
    deps.dashboardNotifier as any,
    deps.auditLog as any,
    deps.projects as any,
    deps.config as any,
  );

  return { service, model, deps, doc };
}

beforeEach(() => {
  jest.clearAllMocks();
  readStoredFile.mockResolvedValue(FILE);
});

describe('create', () => {
  it('keeps the local storage location so the signed copy can read the original', async () => {
    const { service, deps } = makeService();
    deps.uploadService.upload.mockResolvedValue({
      location: '/uploads/msa.pdf',
    });
    const saved = await service.create(
      { organization: ORG, title: 'MSA' },
      { buffer: FILE } as Express.Multer.File,
      USER,
    );
    expect(saved.documentUrl).toBe('/uploads/msa.pdf');
  });
  it('keeps the previous draft when its replacement has no storage location', async () => {
    const { service, deps } = makeService(
      makeDoc({ status: ContractStatus.DRAFT }),
    );
    deps.uploadService.upload.mockResolvedValue({});
    await expect(
      service.update(DOC_ID, {}, { buffer: FILE } as Express.Multer.File),
    ).rejects.toThrow(BadRequestException);
    expect(deps.uploadService.delete).not.toHaveBeenCalled();
  });
  it('defaults to a contract so existing callers keep their meaning', async () => {
    const { service, model } = makeService();
    await service.create({ organization: ORG, title: 'MSA' }, undefined, USER);
    expect(model.create).toHaveBeenCalledWith(
      expect.objectContaining({ organization: ORG, createdBy: USER }),
    );
    // No `type` is forced here — the schema default supplies `contract`.
    expect(model.create.mock.calls[0][0].type).toBeUndefined();
  });

  it('folds the recipient fields into a recipient subdocument', async () => {
    const { service, model } = makeService();
    await service.create(
      {
        title: 'NDA',
        type: ContractType.NDA,
        recipientName: 'Cole Patton',
        recipientEmail: 'cole@example.com',
      },
      undefined,
      USER,
    );
    expect(model.create.mock.calls[0][0].recipient).toEqual({
      name: 'Cole Patton',
      email: 'cole@example.com',
    });
  });
});

describe('send', () => {
  it('records the sha256 of the file being sent', async () => {
    const doc = makeDoc({ status: ContractStatus.DRAFT, documentSha256: undefined });
    const { service } = makeService(doc);

    await service.send(DOC_ID, USER);

    expect(doc.documentSha256).toBe(FILE_SHA);
    expect(doc.status).toBe(ContractStatus.SENT);
    expect(doc.sentAt).toBeInstanceOf(Date);
  });

  it('refuses a portal send for a document with no organization', async () => {
    const doc = makeDoc({
      status: ContractStatus.DRAFT,
      organization: undefined,
      recipient: { email: 'cole@example.com' },
    });
    const { service } = makeService(doc);

    await expect(service.send(DOC_ID, USER)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('stores only the hash of the signing token and emails the raw one', async () => {
    const doc = makeDoc({
      status: ContractStatus.DRAFT,
      recipient: { email: 'cole@example.com' },
    });
    const { service, deps } = makeService(doc);

    await service.send(DOC_ID, USER, {
      mode: 'link' as never,
      recipientEmail: 'cole@example.com',
    });

    const { signUrl } = deps.mail.sendEmail.mock.calls[0][0].context;
    const rawToken = signUrl.split('/sign/')[1];
    expect(rawToken).toBeTruthy();
    expect(doc.accessTokenHash).toBe(
      createHash('sha256').update(rawToken).digest('hex'),
    );
    // The raw token must never be what's persisted.
    expect(doc.accessTokenHash).not.toBe(rawToken);
    expect(doc.tokenExpiresAt).toBeInstanceOf(Date);
  });

  it('refuses to send a document whose valid-until date has passed', async () => {
    const doc = makeDoc({
      status: ContractStatus.DRAFT,
      validUntil: new Date(Date.now() - 86_400_000),
    });
    const { service } = makeService(doc);

    await expect(service.send(DOC_ID, USER)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});

describe('accept (client signature)', () => {
  it('completes immediately when no countersignature is required', async () => {
    const doc = makeDoc({ requiresCountersign: false });
    const { service } = makeService(doc);

    await service.accept(DOC_ID, signDto, clientAdmin, '1.2.3.4', 'UA');

    expect(doc.status).toBe(ContractStatus.ACCEPTED);
    expect(doc.acceptance.name).toBe('Cole Patton');
    expect(doc.acceptance.documentSha256).toBe(FILE_SHA);
    expect(doc.acceptance.ip).toBe('1.2.3.4');
  });

  it('waits for WebLaud when the document is countersigned', async () => {
    const doc = makeDoc({ requiresCountersign: true });
    const { service } = makeService(doc);

    await service.accept(DOC_ID, signDto, clientAdmin, '1.2.3.4', 'UA');

    expect(doc.status).toBe(ContractStatus.CLIENT_SIGNED);
  });

  it('refuses a client_viewer', async () => {
    const { service } = makeService();
    await expect(
      service.accept(DOC_ID, signDto, clientViewer, '1.2.3.4', 'UA'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses when the stored file no longer matches the hash that was sent', async () => {
    readStoredFile.mockResolvedValue(Buffer.from('%PDF-1.4 swapped bytes'));
    const doc = makeDoc();
    const { service } = makeService(doc);

    await expect(
      service.accept(DOC_ID, signDto, clientAdmin, '1.2.3.4', 'UA'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(doc.status).toBe(ContractStatus.SENT);
  });

  it('refuses after the valid-until date', async () => {
    const doc = makeDoc({ validUntil: new Date(Date.now() - 86_400_000) });
    const { service } = makeService(doc);

    await expect(
      service.accept(DOC_ID, signDto, clientAdmin, '1.2.3.4', 'UA'),
    ).rejects.toBeInstanceOf(GoneException);
  });

  it('is idempotent — a retried signature returns rather than throwing', async () => {
    const doc = makeDoc({ requiresCountersign: true });
    const { service } = makeService(doc);

    await service.accept(DOC_ID, signDto, clientAdmin, '1.2.3.4', 'UA');
    const first = doc.acceptance.acceptedAt;
    await service.accept(
      DOC_ID,
      { name: 'Someone Else', consent: true },
      clientAdmin,
      '9.9.9.9',
      'UA',
    );

    expect(doc.acceptance.acceptedAt).toBe(first);
    expect(doc.acceptance.name).toBe('Cole Patton');
  });

  /**
   * A link signer has no account, so their link is the only route to their
   * own signed copy. Burning it on signature would break the "download your
   * signed copy" link the moment they used it.
   */
  it('keeps the signing link alive on a fresh window so the signer can fetch their copy', async () => {
    const soon = new Date(Date.now() + 60_000);
    const doc = makeDoc({ accessTokenHash: 'abc', tokenExpiresAt: soon });
    const { service } = makeService(doc);

    await service.accept(DOC_ID, signDto, clientAdmin, '1.2.3.4', 'UA');

    expect(doc.accessTokenHash).toBe('abc');
    expect(doc.tokenExpiresAt.getTime()).toBeGreaterThan(soon.getTime());
  });
});

describe('telling the recipient it is done', () => {
  const HASH = createHash('sha256').update('tok').digest('hex');

  it('emails the signed copy when no countersignature is required', async () => {
    const doc = makeDoc({
      requiresCountersign: false,
      accessTokenHash: HASH,
      recipient: { email: 'cole@example.com', name: 'Cole' },
    });
    const { service, deps } = makeService(doc);

    await service.accept(DOC_ID, signDto, clientAdmin, '1.2.3.4', 'UA');

    const sent = deps.mail.sendEmailInBackground.mock.calls[0][0];
    expect(sent.to).toBe('cole@example.com');
    expect(sent.template).toBe('document-executed');
    // Only the hash is stored, so a fresh token is minted to make the
    // download link in that email work at all.
    expect(sent.context.actionUrl).toContain('/sign/');
    expect(doc.accessTokenHash).not.toBe(HASH);
  });

  it('says nothing to the recipient until the countersignature lands', async () => {
    const doc = makeDoc({
      requiresCountersign: true,
      accessTokenHash: HASH,
      recipient: { email: 'cole@example.com' },
    });
    const { service, deps } = makeService(doc);

    await service.accept(DOC_ID, signDto, clientAdmin, '1.2.3.4', 'UA');

    expect(doc.status).toBe(ContractStatus.CLIENT_SIGNED);
    expect(deps.mail.sendEmailInBackground).not.toHaveBeenCalled();
  });
});

describe('countersign', () => {
  it('only runs once the client has signed', async () => {
    const doc = makeDoc({ status: ContractStatus.SENT });
    const { service } = makeService(doc);

    await expect(
      service.countersign(DOC_ID, signDto, admin as never, '1.2.3.4', 'UA'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('fully executes the document', async () => {
    const doc = makeDoc({
      status: ContractStatus.CLIENT_SIGNED,
      requiresCountersign: true,
      acceptance: { name: 'Cole Patton', acceptedAt: new Date() },
    });
    const { service } = makeService(doc);

    await service.countersign(
      DOC_ID,
      { name: 'Sakib', signerTitle: 'Director', consent: true },
      admin as never,
      '1.2.3.4',
      'UA',
    );

    expect(doc.status).toBe(ContractStatus.ACCEPTED);
    expect(doc.countersignature.name).toBe('Sakib');
    expect(doc.countersignature.signerTitle).toBe('Director');
  });
});

describe('decline', () => {
  it('records who declined and why', async () => {
    const doc = makeDoc({ accessTokenHash: 'abc' });
    const { service } = makeService(doc);

    await service.decline(
      DOC_ID,
      { name: 'Cole Patton', reason: 'Price too high' },
      clientAdmin,
      '1.2.3.4',
    );

    expect(doc.status).toBe(ContractStatus.DECLINED);
    expect(doc.decline.reason).toBe('Price too high');
    // The link still resolves, so a reload shows the decline rather than a
    // dead end; declining again is a no-op.
    expect(doc.accessTokenHash).toBe('abc');
  });

  it('cannot decline an already-signed document', async () => {
    const doc = makeDoc({ status: ContractStatus.ACCEPTED });
    const { service } = makeService(doc);

    await expect(
      service.decline(DOC_ID, { name: 'Cole' }, clientAdmin, '1.2.3.4'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('signing links', () => {
  const RAW = 'a-raw-token';
  const HASH = createHash('sha256').update(RAW).digest('hex');

  it('looks the document up by the hash of the token, never the token', async () => {
    const doc = makeDoc({ accessTokenHash: HASH });
    const { service, model } = makeService(doc);

    await service.findByToken(RAW);

    expect(model.findOne).toHaveBeenCalledWith({ accessTokenHash: HASH });
  });

  it('counts the first view and alerts the agency once', async () => {
    const doc = makeDoc({ accessTokenHash: HASH });
    const { service, deps } = makeService(doc);

    await service.findByToken(RAW);
    expect(doc.firstViewedAt).toBeInstanceOf(Date);
    expect(doc.viewCount).toBe(1);
    expect(deps.dashboardNotifier.notifyNew).toHaveBeenCalledTimes(1);

    await service.findByToken(RAW);
    expect(doc.viewCount).toBe(2);
    // Still one alert: "opened" fires on the first view only.
    expect(deps.dashboardNotifier.notifyNew).toHaveBeenCalledTimes(1);
  });

  it('still resolves after signing, so the signer can fetch their copy', async () => {
    const doc = makeDoc({
      accessTokenHash: HASH,
      status: ContractStatus.CLIENT_SIGNED,
      acceptance: { name: 'Cole Patton', acceptedAt: new Date() },
    });
    const { service } = makeService(doc);

    const result: any = await service.findByToken(RAW);
    expect(result.status).toBe(ContractStatus.CLIENT_SIGNED);
    expect(result.acceptance.name).toBe('Cole Patton');
  });

  it('is gone for a voided document', async () => {
    const doc = makeDoc({ accessTokenHash: HASH, status: ContractStatus.VOID });
    const { service } = makeService(doc);

    await expect(service.findByToken(RAW)).rejects.toBeInstanceOf(
      GoneException,
    );
  });

  it('is gone for an expired token', async () => {
    const doc = makeDoc({
      accessTokenHash: HASH,
      tokenExpiresAt: new Date(Date.now() - 1000),
    });
    const { service } = makeService(doc);

    await expect(service.findByToken(RAW)).rejects.toBeInstanceOf(
      GoneException,
    );
  });

  it('is gone for an unknown token', async () => {
    const { service } = makeService(makeDoc(), {
      findOne: jest.fn().mockResolvedValue(null),
    });

    await expect(service.findByToken(RAW)).rejects.toBeInstanceOf(
      GoneException,
    );
  });

  it('records a link signature without a user id', async () => {
    const doc = makeDoc({ accessTokenHash: HASH, requiresCountersign: true });
    const { service, deps } = makeService(doc);

    await service.signByToken(
      RAW,
      { ...signDto, email: 'cole@example.com' },
      '5.6.7.8',
      'Mobile Safari',
    );

    expect(doc.status).toBe(ContractStatus.CLIENT_SIGNED);
    expect(doc.acceptance.via).toBe('link');
    expect(doc.acceptance.email).toBe('cole@example.com');
    expect(doc.acceptance.user).toBeUndefined();
    // No account means no actor id — the trail names them instead.
    const entry = deps.auditLog.record.mock.calls[0][0];
    expect(entry.actor).toBeUndefined();
    expect(entry.actorLabel).toContain('Cole Patton');
  });

  it('never exposes the storage URL or the token hash to a link recipient', async () => {
    const doc = makeDoc({ accessTokenHash: HASH });
    const { service } = makeService(doc);

    const result: any = await service.findByToken(RAW);

    expect(result.documentUrl).toBeUndefined();
    expect(result.accessTokenHash).toBeUndefined();
    expect(result.hasDocument).toBe(true);
  });
});

describe('void', () => {
  it('cannot void a fully executed document', async () => {
    const doc = makeDoc({ status: ContractStatus.ACCEPTED });
    const { service } = makeService(doc);

    await expect(service.void(DOC_ID, USER)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('can void one the client has signed but WebLaud has not', async () => {
    const doc = makeDoc({
      status: ContractStatus.CLIENT_SIGNED,
      accessTokenHash: 'abc',
    });
    const { service } = makeService(doc);

    await service.void(DOC_ID, USER);

    expect(doc.status).toBe(ContractStatus.VOID);
    expect(doc.accessTokenHash).toBeUndefined();
  });
});

describe('update', () => {
  it('clears the stored hash when the file is replaced', async () => {
    const doc = makeDoc({ status: ContractStatus.DRAFT });
    const { service, model, deps } = makeService(doc);
    model.findByIdAndUpdate = jest.fn().mockResolvedValue(doc);
    deps.uploadService.upload.mockResolvedValue({ url: '/tmp/new.pdf' });

    await service.update(DOC_ID, {}, { originalname: 'new.pdf' } as never);

    const update = model.findByIdAndUpdate.mock.calls[0][1];
    expect(update.$set.documentUrl).toBe('/tmp/new.pdf');
    expect(update.$set.version).toBe(2);
    // Actually removed, not just absent from the object: Mongoose would
    // drop an `undefined` and leave the stale hash behind.
    expect(update.$unset).toEqual({ documentSha256: '' });
  });

  it('refuses to edit a signed document', async () => {
    const doc = makeDoc({ status: ContractStatus.CLIENT_SIGNED });
    const { service } = makeService(doc);

    await expect(service.update(DOC_ID, {})).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});

describe('WebLaud signature PDFs', () => {
  const signer = {
    name: 'M. García',
    signerTitle: 'Director',
    acceptedAt: new Date('2026-12-15T10:00:00Z'),
    ip: '192.0.2.1',
    userAgent: 'Example browser',
    signatureImage: 'data:image/png;base64,broken',
  };

  it('appends a branded certificate while keeping the original intact', async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage([400, 550]);
    pdf.addPage([540, 750]);
    const bytes = Buffer.from(await pdf.save());
    const documentSha256 = createHash('sha256').update(bytes).digest('hex');
    readStoredFile.mockResolvedValue(bytes);
    const doc = makeDoc({
      acceptance: signer,
      countersignature: { ...signer, name: 'J. Rossi' },
      documentSha256,
      status: ContractStatus.ACCEPTED,
    });
    const { service } = makeService(doc);
    const stream = new Writable();
    const end = jest.spyOn(stream, 'end').mockReturnValue(stream);
    await service.streamSignedCopy(DOC_ID, clientAdmin, stream);
    const signed = await PDFDocument.load(end.mock.calls[0][0] as Buffer);
    expect(signed.getTitle()).toContain('WebLaud');
    expect(signed.getPageCount()).toBe(3);
    expect(signed.getPage(0).getWidth()).toBe(400);
    expect(signed.getPage(1).getWidth()).toBe(540);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(
      documentSha256,
    );
    expect(doc.save).not.toHaveBeenCalled();
  });

  it('refuses to sign a changed file before writing any PDF data', async () => {
    const { service } = makeService(makeDoc({ acceptance: signer }));
    readStoredFile.mockResolvedValue(Buffer.from('changed'));
    const stream = new Writable();
    const end = jest.spyOn(stream, 'end');
    await expect(
      service.streamSignedCopy(DOC_ID, clientAdmin, stream),
    ).rejects.toThrow(BadRequestException);
    expect(end).not.toHaveBeenCalled();
  });

  it('renders a private acceptance certificate even with long fields', async () => {
    const doc = makeDoc({
      title: 'Long title '.repeat(30),
      acceptance: {
        ...signer,
        userAgent: 'Long device descriptor '.repeat(200),
      },
    });
    const { service, model } = makeService(doc);
    model.findById.mockResolvedValueOnce(doc).mockReturnValueOnce({
      populate: async () => ({ ...doc, organization: { name: 'Northwind' } }),
    });
    const stream = new Writable();
    const end = jest.spyOn(stream, 'end').mockReturnValue(stream);
    await service.streamAcceptanceCertificate(DOC_ID, clientAdmin, stream);
    const result = await PDFDocument.load(end.mock.calls[0][0] as Buffer);
    expect(result.getTitle()).toBe('Certificate of acceptance');
    expect(result.getAuthor()).toBe('WebLaud LLC');
    expect(result.getPageCount()).toBeGreaterThan(1);
  });
});
