import {
  BadRequestException,
  ForbiddenException,
  GoneException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { FilterQuery, Model } from 'mongoose';
import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import PDFDocument from 'pdfkit';
import { PDFDocument as PdfLibDocument, StandardFonts, rgb } from 'pdf-lib';
import { UploadService } from '@weblaud/upload-pro';
import {
  Contract,
  ContractDocument,
  ContractStatus,
  ContractType,
  DOCUMENT_TYPE_LABEL,
  SignatureChannel,
} from './schemas/contract.schema';
import { CreateContractDto } from './dto/create-contract.dto';
import { UpdateContractDto } from './dto/update-contract.dto';
import { AcceptContractDto } from './dto/accept-contract.dto';
import { SendContractDto, SendMode } from './dto/send-contract.dto';
import { DeclineContractDto } from './dto/decline-contract.dto';
import { UsersService } from 'src/modules/users/users.service';
import { NotificationService } from 'src/modules/notification/notification.service';
import { MailService } from 'src/modules/mail/mail.service';
import { DashboardNotifierService } from 'src/modules/mail/dashboard-notifier.service';
import { AuditLogService } from 'src/modules/audit-log/audit-log.service';
import { ClientProjectService } from 'src/modules/client-project/client-project.service';
import { Role } from 'src/common/enum/user.role.enum';
import { OrgRole } from 'src/common/enum/org-role.enum';
import {
  hasProjectAccess,
  idsMatch,
  PortalListOptions,
} from 'src/common/utils/project-access.util';
import {
  readStoredFile,
  streamStoredFile,
} from 'src/common/utils/stored-file-streamer.util';
import {
  portalDocumentsLink,
  portalProjectLink,
} from 'src/common/utils/portal-links.util';
import { siteUrl } from 'src/common/utils/site-url.util';

interface PortalActor {
  _id: string;
  role: Role;
  organization?: string;
  orgRole?: OrgRole;
}

/** Signing identity for a link signer — nobody is logged in on that path. */
interface LinkSigner {
  via: SignatureChannel.LINK;
}

type Signer = PortalActor | LinkSigner;

function isLinkSigner(signer: Signer): signer is LinkSigner {
  return (signer as LinkSigner).via === SignatureChannel.LINK;
}

const SIGNING_LINK_TTL_DAYS = 30;

@Injectable()
export class ContractService {
  private readonly logger = new Logger(ContractService.name);

  constructor(
    @InjectModel(Contract.name) private readonly model: Model<ContractDocument>,
    private readonly uploadService: UploadService,
    private readonly users: UsersService,
    private readonly notifications: NotificationService,
    private readonly mail: MailService,
    private readonly dashboardNotifier: DashboardNotifierService,
    private readonly auditLog: AuditLogService,
    private readonly projects: ClientProjectService,
    private readonly config: ConfigService,
  ) {}

  // ================================
  //     AGENCY SIDE (admin CRUD)
  // ================================

  async create(
    dto: CreateContractDto,
    file: Express.Multer.File | undefined,
    userId: string,
  ) {
    const documentUrl = file ? await this.uploadFile(file) : undefined;
    const { recipientName, recipientEmail, ...rest } = dto;

    return this.model.create({
      ...rest,
      documentUrl,
      ...(recipientEmail
        ? { recipient: { name: recipientName, email: recipientEmail } }
        : {}),
      createdBy: userId,
    });
  }

  async findAll(type?: ContractType) {
    const query: FilterQuery<ContractDocument> = type ? { type } : {};
    return this.model
      .find(query)
      .sort({ createdAt: -1 })
      .populate('organization', 'name')
      .populate('project', 'name')
      .select('-accessTokenHash')
      .lean();
  }

  async findOne(id: string) {
    const contract = await this.model
      .findById(id)
      .populate('organization', 'name')
      .populate('project', 'name')
      .select('-accessTokenHash');
    if (!contract) throw new NotFoundException('Document not found');
    return contract;
  }

  async update(id: string, dto: UpdateContractDto, file?: Express.Multer.File) {
    const contract = await this.model.findById(id);
    if (!contract) throw new NotFoundException('Document not found');
    if (this.isSigned(contract)) {
      throw new BadRequestException(
        'This document has already been signed and cannot be edited — void it and create a new version instead',
      );
    }

    const { recipientName, recipientEmail, ...rest } = dto;
    const update: Record<string, unknown> = { ...rest };

    if (recipientEmail !== undefined) {
      update.recipient = { name: recipientName, email: recipientEmail };
    }

    const unset: Record<string, ''> = {};

    if (file) {
      if (contract.documentUrl) await this.deleteFile(contract.documentUrl);
      update.documentUrl = await this.uploadFile(file);
      update.version = contract.version + 1;
      // The old hash describes bytes that are gone, so it has to go with
      // them. $unset rather than `= undefined`: Mongoose strips undefined
      // values out of an update object, which would silently leave the
      // stale hash in place for the integrity check to compare against.
      unset.documentSha256 = '';
    }

    return this.model.findByIdAndUpdate(
      id,
      { $set: update, ...(Object.keys(unset).length ? { $unset: unset } : {}) },
      { new: true },
    );
  }

  /**
   * Draft → sent, by one of two routes.
   *
   * `portal` notifies the client org's admins, as it always has.
   * `link` mints a signing token and emails it, for a recipient who has no
   * portal account — the case an NDA or a quotation sent to a prospect hits
   * before any onboarding has happened.
   *
   * Either way the stored file's sha256 is recorded here, so every later
   * signature can be checked against the exact bytes that were sent.
   */
  async send(id: string, actorId: string, dto: SendContractDto = {}) {
    const contract = await this.model.findById(id);
    if (!contract) throw new NotFoundException('Document not found');
    if (contract.status !== ContractStatus.DRAFT) {
      throw new BadRequestException('Only a draft document can be sent');
    }
    if (!contract.documentUrl) {
      throw new BadRequestException('Upload the document before sending it');
    }
    if (this.isExpired(contract)) {
      throw new BadRequestException(
        'This document’s valid-until date has already passed — update it before sending',
      );
    }

    const mode = dto.mode ?? SendMode.PORTAL;
    const label = this.typeLabel(contract);

    if (mode === SendMode.PORTAL && !contract.organization) {
      throw new BadRequestException(
        'This document has no organization — send it as a secure link instead',
      );
    }

    contract.documentSha256 = await this.hashStoredDocument(contract);
    contract.status = ContractStatus.SENT;
    contract.sentAt = new Date();

    let rawToken: string | undefined;

    if (mode === SendMode.LINK) {
      const email = dto.recipientEmail ?? contract.recipient?.email;
      if (!email) {
        throw new BadRequestException(
          'A recipient email address is required to send a signing link',
        );
      }
      contract.recipient = {
        name: dto.recipientName ?? contract.recipient?.name,
        email,
      };
      rawToken = this.issueToken(contract);
    }

    await contract.save();

    if (mode === SendMode.LINK && rawToken) {
      await this.emailSigningLink(contract, rawToken);
    } else {
      await this.notifyClientAdmins(contract, {
        type: 'contract_sent',
        title: `New ${label} to review: ${contract.title}`,
        template: 'contract-sent',
        subject: `New ${label} to review: ${contract.title}`,
        context: { contractTitle: contract.title, documentLabel: label },
      });
    }

    await this.auditLog.record({
      actor: actorId,
      action: 'contract.sent',
      entityType: 'Contract',
      entityId: id,
      meta: { mode, type: contract.type },
    });

    return this.stripSecrets(contract.toObject());
  }

  /**
   * Issues a fresh token and re-sends the email — for a link that expired, or
   * one the recipient lost. Rotating rather than re-sending the same token
   * means a forwarded old link stops working the moment this is used.
   */
  async resendLink(id: string, actorId: string, dto: SendContractDto = {}) {
    const contract = await this.model.findById(id);
    if (!contract) throw new NotFoundException('Document not found');
    if (
      contract.status !== ContractStatus.SENT &&
      contract.status !== ContractStatus.CLIENT_SIGNED
    ) {
      throw new BadRequestException(
        'Only a sent document has a signing link to resend',
      );
    }

    const email = dto.recipientEmail ?? contract.recipient?.email;
    if (!email) {
      throw new BadRequestException(
        'A recipient email address is required to send a signing link',
      );
    }

    contract.recipient = {
      name: dto.recipientName ?? contract.recipient?.name,
      email,
    };
    const rawToken = this.issueToken(contract);
    await contract.save();
    await this.emailSigningLink(contract, rawToken);

    await this.auditLog.record({
      actor: actorId,
      action: 'contract.link_resent',
      entityType: 'Contract',
      entityId: id,
    });

    return this.stripSecrets(contract.toObject());
  }

  /**
   * Draft/sent/client-signed → void. A fully executed document cannot be
   * voided — the signature record is permanent. Voiding also burns the
   * signing token, so an already-emailed link dies with it.
   */
  async void(id: string, actorId: string) {
    const contract = await this.model.findById(id);
    if (!contract) throw new NotFoundException('Document not found');
    if (contract.status === ContractStatus.ACCEPTED) {
      throw new BadRequestException(
        'A fully executed document cannot be voided',
      );
    }

    contract.status = ContractStatus.VOID;
    contract.accessTokenHash = undefined;
    contract.tokenExpiresAt = undefined;
    await contract.save();

    await this.auditLog.record({
      actor: actorId,
      action: 'contract.voided',
      entityType: 'Contract',
      entityId: id,
    });

    return this.stripSecrets(contract.toObject());
  }

  async delete(id: string) {
    const contract = await this.model.findById(id);
    if (!contract) throw new NotFoundException('Document not found');
    if (contract.status !== ContractStatus.DRAFT) {
      throw new BadRequestException(
        'Only a draft document can be deleted — void it instead',
      );
    }
    if (contract.documentUrl) await this.deleteFile(contract.documentUrl);
    await contract.deleteOne();
    return { deleted: true };
  }

  /**
   * WebLaud's side of the sign-off block. Only reachable once the client has
   * signed: countersigning first would mean binding the agency to a document
   * the other side can still walk away from.
   */
  async countersign(
    id: string,
    dto: AcceptContractDto,
    user: PortalActor,
    ip: string,
    userAgent: string,
  ) {
    const contract = await this.model.findById(id);
    if (!contract) throw new NotFoundException('Document not found');

    if (contract.status === ContractStatus.ACCEPTED) {
      // Idempotent: a double-submitted form should not 400 after the first
      // one already succeeded.
      return this.stripSecrets(contract.toObject());
    }
    if (contract.status !== ContractStatus.CLIENT_SIGNED) {
      throw new BadRequestException(
        'This document is still waiting on the client’s signature',
      );
    }

    contract.countersignature = {
      name: dto.name,
      signerTitle: dto.signerTitle,
      signatureImage: dto.signatureImage,
      acceptedAt: new Date(),
      ip,
      userAgent,
      documentSha256: contract.documentSha256,
      consentedAt: new Date(),
      via: SignatureChannel.PORTAL,
      user: user._id as never,
    };
    contract.status = ContractStatus.ACCEPTED;
    await contract.save();

    await this.auditLog.record({
      actor: user._id,
      action: 'contract.countersigned',
      entityType: 'Contract',
      entityId: id,
      meta: { name: dto.name },
      ip,
    });

    await this.notifyExecuted(contract);

    return this.stripSecrets(contract.toObject());
  }

  // ================================
  //     PORTAL SIDE (membership-scoped)
  // ================================

  /**
   * ADMIN: always. USER (client): their own organization. MANAGER (staff):
   * only via the linked project (PM/team on it) — a document with no
   * `project` is a pure org-level document (e.g. a master agreement or an
   * NDA) staff have no reason to see; that's a client/admin-only
   * conversation.
   */
  private async assertAccess(contract: ContractDocument, user: PortalActor) {
    if (user.role === Role.ADMIN) return;
    if (
      user.role === Role.USER &&
      contract.organization &&
      idsMatch(contract.organization, user.organization)
    )
      return;
    if (user.role === Role.MANAGER && contract.project) {
      const subject = await this.projects.findAccessSubject(
        contract.project.toString(),
      );
      if (hasProjectAccess(subject, user)) return;
    }
    throw new ForbiddenException('You do not have access to this document');
  }

  /**
   * `opts.statuses` narrows in the query (the dashboard rollup only wants
   * SENT); `opts.visibleProjectIds` lets a caller that already resolved the
   * staff member's projects skip resolving them again.
   */
  async findForPortalUser(
    user: PortalActor,
    type?: ContractType,
    opts: PortalListOptions<ContractStatus> = {},
  ) {
    let query: FilterQuery<ContractDocument> = {};

    if (user.role === Role.USER) {
      query = { organization: user.organization };
    } else if (user.role !== Role.ADMIN) {
      // Staff — and any other non-admin role, e.g. EDITOR — only see their
      // own projects; never fall through to the unfiltered admin query.
      const ids =
        opts.visibleProjectIds ??
        (await this.projects.findVisibleProjectIds(user)) ??
        [];
      query = { project: { $in: ids } };
    }
    // ADMIN: no filter.

    if (type) query.type = type;
    if (opts.statuses?.length) query.status = { $in: opts.statuses };

    const contracts = await this.model
      .find(query)
      .sort({ createdAt: -1 })
      .populate('organization', 'name')
      .populate('project', 'name')
      .lean();

    return contracts.map((c) => this.toPortalShape(c));
  }

  async findForProject(projectId: string, user: PortalActor) {
    const subject = await this.projects.findAccessSubject(projectId);
    if (!hasProjectAccess(subject, user)) {
      throw new ForbiddenException('You do not have access to this project');
    }
    const contracts = await this.model
      .find({ project: projectId })
      .sort({ createdAt: -1 })
      .populate('organization', 'name')
      .lean();

    return contracts.map((c) => this.toPortalShape(c));
  }

  async findOneForPortalUser(id: string, user: PortalActor) {
    const contract = await this.model.findById(id);
    if (!contract) throw new NotFoundException('Document not found');
    await this.assertAccess(contract, user);

    const populated = await this.model
      .findById(id)
      .populate('organization', 'name')
      .populate('project', 'name');
    if (!populated) throw new NotFoundException('Document not found');

    return this.toPortalShape(populated.toObject());
  }

  /**
   * The raw storage URL (S3 or local path) is never sent to a portal
   * caller — it used to be, and the frontend rendered it as a plain
   * clickable link with no auth check, no expiry, and no audit trail on the
   * most confidential document in the system. `hasDocument` is what the UI
   * needs to know whether to show a link at all; the link itself points at
   * GET /portal/contracts/:id/document, which re-checks access and streams
   * the bytes server-side. See streamDocument below.
   *
   * `accessTokenHash` is stripped for a different reason: it is the only
   * stored secret here, and nothing in any UI needs it.
   */
  private toPortalShape<
    T extends {
      documentUrl?: string;
      accessTokenHash?: string;
      validUntil?: Date | string;
      status?: ContractStatus;
    },
  >(doc: T) {
    const { documentUrl, accessTokenHash, ...rest } = doc;
    return {
      ...rest,
      hasDocument: !!documentUrl,
      // Derived rather than stored — see the ContractStatus doc comment.
      isExpired: this.isExpired(doc),
    };
  }

  private stripSecrets<T extends { accessTokenHash?: string }>(doc: T) {
    const { accessTokenHash, ...rest } = doc;
    return rest;
  }

  /**
   * The client's signature, from the portal.
   *
   * Only a client_admin can bind their organization — client_viewer is
   * read-only by design (see OrgRole doc comment).
   */
  async accept(
    id: string,
    dto: AcceptContractDto,
    user: PortalActor,
    ip: string,
    userAgent: string,
  ) {
    const contract = await this.model.findById(id);
    if (!contract) throw new NotFoundException('Document not found');
    await this.assertAccess(contract, user);

    if (user.role !== Role.ADMIN && user.orgRole !== OrgRole.CLIENT_ADMIN) {
      throw new ForbiddenException('Only a client admin can sign a document');
    }

    return this.sign(contract, dto, user, ip, userAgent);
  }

  /**
   * The one place a client signature is recorded, shared by the portal and
   * the emailed-link paths so the two can never drift in what they check or
   * what they store.
   */
  private async sign(
    contract: ContractDocument,
    dto: AcceptContractDto,
    signer: Signer,
    ip: string,
    userAgent: string,
  ) {
    // Idempotent: a retried request (a double tap, a flaky connection) must
    // not 400 on a signature that already landed.
    if (
      contract.status === ContractStatus.CLIENT_SIGNED ||
      contract.status === ContractStatus.ACCEPTED
    ) {
      return this.stripSecrets(contract.toObject());
    }
    if (contract.status !== ContractStatus.SENT) {
      throw new BadRequestException('Only a sent document can be signed');
    }
    if (this.isExpired(contract)) {
      throw new GoneException(
        'This document expired and can no longer be signed — ask WebLaud to re-issue it',
      );
    }

    // The bytes must still be the bytes that were sent. Without this a
    // replaced file would silently inherit a signature given to the old one.
    await this.assertDocumentUnchanged(contract);

    const via = isLinkSigner(signer)
      ? SignatureChannel.LINK
      : SignatureChannel.PORTAL;

    contract.acceptance = {
      name: dto.name,
      signerTitle: dto.signerTitle,
      email: isLinkSigner(signer)
        ? (dto.email ?? contract.recipient?.email)
        : undefined,
      signatureImage: dto.signatureImage,
      acceptedAt: new Date(),
      ip,
      userAgent,
      documentSha256: contract.documentSha256,
      consentedAt: new Date(),
      via,
      user: isLinkSigner(signer) ? undefined : (signer._id as never),
    };
    contract.status = contract.requiresCountersign
      ? ContractStatus.CLIENT_SIGNED
      : ContractStatus.ACCEPTED;
    // The link stays alive, on a fresh retrieval window. A link signer has
    // no account, so this URL is the only way they can reach their own
    // signed copy — burning it here would break the "download your signed
    // copy" link the moment they used it, and the confirmation email's link
    // with it. Re-signing is already impossible: the status check at the top
    // of this method returns the existing record instead.
    this.openRetrievalWindow(contract);
    await contract.save();

    await this.auditLog.record({
      // A link signer has no account, so the trail identifies them by name
      // and address instead of by user id — see RecordAuditEntryInput.
      actor: isLinkSigner(signer) ? undefined : signer._id,
      actorLabel: isLinkSigner(signer)
        ? `${dto.name} (signing link)`
        : undefined,
      action: 'contract.accepted',
      entityType: 'Contract',
      entityId: contract._id.toString(),
      meta: { name: dto.name, email: contract.acceptance.email, ip, via },
      ip,
    });

    await this.alertAgency(contract, 'signed', dto.name);
    // Without a countersignature the client's signature alone executes the
    // document, so the "here is your signed copy" mail is owed now rather
    // than after a countersignature that will never come.
    if (contract.status === ContractStatus.ACCEPTED) {
      await this.notifyExecuted(contract);
    }

    return this.stripSecrets(contract.toObject());
  }

  /** The other answer to a sent document. Terminal — a declined document is re-issued, not revived. */
  async decline(
    id: string,
    dto: DeclineContractDto,
    user: PortalActor,
    ip: string,
  ) {
    const contract = await this.model.findById(id);
    if (!contract) throw new NotFoundException('Document not found');
    await this.assertAccess(contract, user);
    if (user.role !== Role.ADMIN && user.orgRole !== OrgRole.CLIENT_ADMIN) {
      throw new ForbiddenException(
        'Only a client admin can decline a document',
      );
    }
    return this.recordDecline(
      contract,
      dto,
      SignatureChannel.PORTAL,
      ip,
      user._id,
    );
  }

  private async recordDecline(
    contract: ContractDocument,
    dto: DeclineContractDto,
    via: SignatureChannel,
    ip: string,
    actorId?: string,
  ) {
    if (contract.status === ContractStatus.DECLINED) {
      return this.stripSecrets(contract.toObject());
    }
    if (contract.status !== ContractStatus.SENT) {
      throw new BadRequestException('Only a sent document can be declined');
    }

    contract.status = ContractStatus.DECLINED;
    contract.decline = {
      name: dto.name,
      reason: dto.reason,
      declinedAt: new Date(),
      via,
    };
    // Same reasoning as a signature: the recipient should be able to reload
    // the page and see that their decline was recorded, rather than a dead
    // link. recordDecline above makes declining again a no-op.
    this.openRetrievalWindow(contract);
    await contract.save();

    await this.auditLog.record({
      actor: actorId,
      actorLabel: actorId ? undefined : `${dto.name} (signing link)`,
      action: 'contract.declined',
      entityType: 'Contract',
      entityId: contract._id.toString(),
      meta: { name: dto.name, reason: dto.reason, via },
      ip,
    });

    await this.alertAgency(contract, 'declined', dto.name, dto.reason);

    return this.stripSecrets(contract.toObject());
  }

  // ================================
  //     SIGNING LINKS (no account)
  // ================================

  /**
   * Resolves a raw signing token to its document.
   *
   * The token is looked up by hash, so the stored value can't be replayed;
   * the hash comparison is still timing-safe because a lookup that
   * short-circuits on a prefix would leak the token a character at a time.
   * Anything the recipient can no longer act on — void, expired, superseded —
   * answers 410 rather than 404, so the page can say *why*.
   */
  async findByToken(rawToken: string) {
    const contract = await this.loadByToken(rawToken);

    if (contract.viewCount === 0) {
      contract.firstViewedAt = new Date();
      await this.alertAgency(contract, 'viewed');
    }
    contract.lastViewedAt = new Date();
    contract.viewCount += 1;
    await contract.save();

    return this.toPublicShape(contract);
  }

  async signByToken(
    rawToken: string,
    dto: AcceptContractDto,
    ip: string,
    userAgent: string,
  ) {
    const contract = await this.loadByToken(rawToken);
    await this.sign(
      contract,
      dto,
      { via: SignatureChannel.LINK },
      ip,
      userAgent,
    );
    return this.toPublicShape(contract);
  }

  async declineByToken(rawToken: string, dto: DeclineContractDto, ip: string) {
    const contract = await this.loadByToken(rawToken);
    await this.recordDecline(contract, dto, SignatureChannel.LINK, ip);
    return this.toPublicShape(contract);
  }

  /**
   * Resolves a token to its document for reading *or* acting — the state
   * machine in sign()/recordDecline() decides which of those is still
   * allowed, so this deliberately keeps resolving after a signature (see
   * openRetrievalWindow). Only a void kills a link outright.
   */
  private async loadByToken(rawToken: string): Promise<ContractDocument> {
    const hash = this.hashToken(rawToken);
    const contract = await this.model.findOne({ accessTokenHash: hash });

    if (!contract || !contract.accessTokenHash) {
      // The lookup above is already an equality match on the hash; this
      // second check keeps the comparison constant-time for a document that
      // was found by a partially-matching index scan.
      throw new GoneException(
        'This signing link is no longer valid. Ask WebLaud to send you a new one.',
      );
    }
    if (!this.tokensMatch(contract.accessTokenHash, hash)) {
      throw new GoneException('This signing link is no longer valid.');
    }
    if (contract.status === ContractStatus.VOID) {
      throw new GoneException('This document was withdrawn by WebLaud.');
    }
    if (
      contract.tokenExpiresAt &&
      contract.tokenExpiresAt.getTime() < Date.now()
    ) {
      throw new GoneException(
        'This signing link has expired. Ask WebLaud to send you a new one.',
      );
    }

    return contract;
  }

  /** What a link recipient is allowed to see: no storage URL, no ids, no secrets. */
  private toPublicShape(contract: ContractDocument) {
    return {
      _id: contract._id.toString(),
      type: contract.type,
      typeLabel: this.typeLabel(contract),
      title: contract.title,
      version: contract.version,
      status: contract.status,
      validUntil: contract.validUntil,
      requiresCountersign: contract.requiresCountersign,
      isExpired: this.isExpired(contract),
      hasDocument: !!contract.documentUrl,
      documentSha256: contract.documentSha256,
      recipientName: contract.recipient?.name,
      recipientEmail: contract.recipient?.email,
      acceptance: contract.acceptance
        ? {
            name: contract.acceptance.name,
            signerTitle: contract.acceptance.signerTitle,
            acceptedAt: contract.acceptance.acceptedAt,
          }
        : undefined,
      countersignature: contract.countersignature
        ? {
            name: contract.countersignature.name,
            signerTitle: contract.countersignature.signerTitle,
            acceptedAt: contract.countersignature.acceptedAt,
          }
        : undefined,
      decline: contract.decline
        ? {
            name: contract.decline.name,
            declinedAt: contract.decline.declinedAt,
          }
        : undefined,
    };
  }

  async streamDocumentByToken(rawToken: string, res: NodeJS.WritableStream) {
    const contract = await this.loadByToken(rawToken);
    if (!contract.documentUrl) {
      throw new NotFoundException('This document has no file attached');
    }
    await streamStoredFile(
      contract.documentUrl,
      res,
      this.config,
      this.logger,
      'Document',
    );
  }

  async streamSignedCopyByToken(rawToken: string, res: NodeJS.WritableStream) {
    const contract = await this.loadByToken(rawToken);
    await this.buildSignedCopy(contract, res);
  }

  // ================================
  //     DOCUMENT STREAMS
  // ================================

  /**
   * Streams a one-page PDF proving acceptance: who signed, when, from where.
   * This is deliberately separate from the uploaded document — it's
   * generated fresh every time from the immutable acceptance record, so it
   * can never drift from what's actually stored.
   */
  async streamAcceptanceCertificate(
    id: string,
    user: PortalActor,
    res: NodeJS.WritableStream,
  ) {
    // Access checked against the RAW (unpopulated) document first — see the
    // warning on assertProjectAccess in project-access.util.ts. Checking
    // against an already-populated `organization` compares a Mongoose
    // document's default Object.prototype toString() ("[object Object]")
    // against a real id string, which never matches: a legitimate client
    // gets a false 403 instead of their certificate.
    const raw = await this.model.findById(id);
    if (!raw) throw new NotFoundException('Document not found');
    await this.assertAccess(raw, user);

    const contract = await this.model
      .findById(id)
      .populate('organization', 'name');
    if (!contract) throw new NotFoundException('Document not found');
    if (!contract.acceptance) {
      throw new BadRequestException('This document has not been signed yet');
    }

    const org = contract.organization as unknown as { name: string };
    const doc = new PDFDocument({ size: 'A4', margin: 56 });
    doc.pipe(res);

    doc.fontSize(20).text('Certificate of Acceptance', { align: 'left' });
    doc.moveDown();
    doc
      .fontSize(11)
      .fillColor('#444')
      .text(`${this.titleCase(this.typeLabel(contract))}: ${contract.title}`);
    doc.text(`Organization: ${org?.name ?? contract.recipient?.name ?? ''}`);
    doc.text(`Version: ${contract.version}`);
    doc.moveDown();

    doc.fillColor('#000').fontSize(13).text('Acceptance record');
    doc.moveDown(0.5);
    doc.fontSize(11).fillColor('#444');
    doc.text(`Accepted by: ${contract.acceptance.name}`);
    doc.text(`Accepted at: ${contract.acceptance.acceptedAt.toUTCString()}`);
    doc.text(`IP address: ${contract.acceptance.ip}`);
    doc.text(`User agent: ${contract.acceptance.userAgent}`);

    if (contract.acceptance.signatureImage?.startsWith('data:image/')) {
      doc.moveDown();
      doc.fontSize(11).fillColor('#000').text('Signature:');
      try {
        const base64 = contract.acceptance.signatureImage.split(',')[1];
        doc.image(Buffer.from(base64, 'base64'), { fit: [240, 100] });
      } catch {
        // Malformed signature data shouldn't break certificate generation —
        // the typed name above is still legally the acceptance record.
      }
    }

    doc.moveDown(2);
    doc
      .fontSize(9)
      .fillColor('#888')
      .text(
        'This certificate was generated automatically by the WebLaud client portal from the stored acceptance record and cannot be edited.',
      );

    doc.end();
  }

  /**
   * Streams the uploaded document itself — the fix for the document being
   * served over a bare, unauthenticated storage URL. Access is checked
   * exactly like every other portal read here (RAW subject first, same
   * reasoning as streamAcceptanceCertificate above); the bytes are then
   * fetched server-side and piped through this response, so the browser only
   * ever talks to this authenticated endpoint and never receives — or can
   * bookmark, forward, or leak — a direct link to the file itself.
   */
  async streamDocument(
    id: string,
    user: PortalActor,
    res: NodeJS.WritableStream,
  ) {
    const raw = await this.model.findById(id);
    if (!raw) throw new NotFoundException('Document not found');
    await this.assertAccess(raw, user);

    if (!raw.documentUrl) {
      throw new NotFoundException('This document has no file uploaded yet');
    }

    await streamStoredFile(
      raw.documentUrl,
      res,
      this.config,
      this.logger,
      'Document',
    );
  }

  /** The signed copy, access-checked like every other portal read. */
  async streamSignedCopy(
    id: string,
    user: PortalActor,
    res: NodeJS.WritableStream,
  ) {
    const raw = await this.model.findById(id);
    if (!raw) throw new NotFoundException('Document not found');
    await this.assertAccess(raw, user);
    await this.buildSignedCopy(raw, res);
  }

  /** Admin path — no org/project membership to check against. */
  async streamSignedCopyAsAdmin(id: string, res: NodeJS.WritableStream) {
    const contract = await this.model.findById(id);
    if (!contract) throw new NotFoundException('Document not found');
    await this.buildSignedCopy(contract, res);
  }

  /**
   * The original PDF with every page stamped and a signature certificate
   * appended — the artefact both sides actually file.
   *
   * Built on demand from the immutable signature records rather than stored,
   * for the same reason as the acceptance certificate: a generated copy
   * cannot drift from what the database says happened. The original bytes
   * are verified against `documentSha256` first, so a signed copy is never
   * produced over a file that changed after it was signed.
   */
  private async buildSignedCopy(
    contract: ContractDocument,
    res: NodeJS.WritableStream,
  ) {
    if (!contract.acceptance) {
      throw new BadRequestException('This document has not been signed yet');
    }
    if (!contract.documentUrl) {
      throw new NotFoundException('This document has no file attached');
    }

    const original = await readStoredFile(
      contract.documentUrl,
      this.config,
      this.logger,
      'Document',
    );
    await this.assertDocumentUnchanged(contract, original);

    let pdf: PdfLibDocument;
    try {
      pdf = await PdfLibDocument.load(original, { ignoreEncryption: true });
    } catch (err) {
      this.logger.error(
        `Signed copy: could not parse the stored PDF for contract ${contract._id.toString()}`,
        err instanceof Error ? err.stack : String(err),
      );
      throw new BadRequestException(
        'The uploaded file could not be read as a PDF, so a signed copy cannot be produced',
      );
    }

    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
    const ref = contract._id.toString();
    const pages = pdf.getPages();

    pages.forEach((page, index) => {
      const stamp = `Electronically signed via WebLaud · ref ${ref} · page ${index + 1} of ${pages.length}`;
      page.drawText(stamp, {
        x: 36,
        y: 16,
        size: 7,
        font,
        color: rgb(0.45, 0.45, 0.45),
      });
    });

    await this.drawCertificatePage(pdf, contract, font, bold);

    res.end(Buffer.from(await pdf.save()));
  }

  private async drawCertificatePage(
    pdf: PdfLibDocument,
    contract: ContractDocument,
    font: Awaited<ReturnType<PdfLibDocument['embedFont']>>,
    bold: Awaited<ReturnType<PdfLibDocument['embedFont']>>,
  ) {
    // A4 in points, matching the acceptance certificate above.
    const page = pdf.addPage([595.28, 841.89]);
    const left = 56;
    let y = 785;

    const ink = rgb(0.07, 0.07, 0.07);
    const muted = rgb(0.42, 0.42, 0.42);

    const line = (
      text: string,
      opts: { size?: number; bold?: boolean; gap?: number; color?: typeof ink } = {},
    ) => {
      const size = opts.size ?? 10;
      page.drawText(text, {
        x: left,
        y,
        size,
        font: opts.bold ? bold : font,
        color: opts.color ?? ink,
      });
      y -= size + (opts.gap ?? 5);
    };

    const rule = () => {
      page.drawLine({
        start: { x: left, y: y + 4 },
        end: { x: 539, y: y + 4 },
        thickness: 0.5,
        color: rgb(0.85, 0.85, 0.85),
      });
      y -= 12;
    };

    line('Signature Certificate', { size: 20, bold: true, gap: 10 });
    line(
      `${this.titleCase(this.typeLabel(contract))} · ${contract.title}`,
      { size: 11, color: muted, gap: 4 },
    );
    line(`Version ${contract.version} · Reference ${contract._id.toString()}`, {
      size: 9,
      color: muted,
      gap: 10,
    });
    if (contract.documentSha256) {
      line(`SHA-256 of the signed file: ${contract.documentSha256}`, {
        size: 7.5,
        color: muted,
        gap: 12,
      });
    }
    rule();

    const signatureBlock = async (
      heading: string,
      record: Contract['acceptance'],
    ) => {
      line(heading, { size: 12, bold: true, gap: 8 });
      if (!record) {
        line('Not yet signed.', { size: 10, color: muted, gap: 14 });
        return;
      }
      line(`Name: ${record.name}`);
      if (record.signerTitle) line(`Title: ${record.signerTitle}`);
      if (record.email) line(`Email: ${record.email}`);
      line(`Signed at: ${record.acceptedAt.toUTCString()}`);
      line(`IP address: ${record.ip}`);
      line(`Signed via: ${record.via === SignatureChannel.LINK ? 'secure email link' : 'client portal'}`);
      line(this.truncate(`Device: ${record.userAgent}`, 110), {
        size: 8,
        color: muted,
        gap: 8,
      });

      // The drawn signature is decoration on top of the record above: a
      // malformed or unsupported data URL must never be what stops a signed
      // copy being produced, so every failure here falls through to the
      // typed name, which is the signature of record either way.
      if (record.signatureImage?.startsWith('data:image/png')) {
        try {
          const bytes = Buffer.from(
            record.signatureImage.split(',')[1] ?? '',
            'base64',
          );
          const image = await pdf.embedPng(bytes);
          const scaled = image.scale(Math.min(1, 180 / image.width));
          page.drawImage(image, {
            x: left,
            y: y - scaled.height,
            width: scaled.width,
            height: scaled.height,
          });
          y -= scaled.height + 10;
        } catch {
          this.logger.warn(
            `Signed copy: skipped an unreadable signature image on contract ${contract._id.toString()}`,
          );
        }
      }
      y -= 8;
    };

    await signatureBlock('Signed by the client', contract.acceptance);
    rule();
    if (contract.requiresCountersign || contract.countersignature) {
      await signatureBlock(
        'Countersigned for WebLaud LLC',
        contract.countersignature,
      );
      rule();
    }

    line('Audit trail', { size: 12, bold: true, gap: 8 });
    const trail: [string, Date | undefined][] = [
      ['Created', (contract as unknown as { createdAt?: Date }).createdAt],
      ['Sent', contract.sentAt],
      ['First opened', contract.firstViewedAt],
      ['Signed by client', contract.acceptance?.acceptedAt],
      ['Countersigned', contract.countersignature?.acceptedAt],
    ];
    for (const [label, at] of trail) {
      if (!at) continue;
      line(`${label}: ${at.toUTCString()}`, { size: 9, color: muted, gap: 3 });
    }
    if (contract.viewCount) {
      line(`Opened ${contract.viewCount} time(s) before signing`, {
        size: 9,
        color: muted,
        gap: 3,
      });
    }

    y -= 14;
    line(
      'This certificate was generated by WebLaud from the stored signature records and cannot be edited.',
      { size: 8, color: muted, gap: 2 },
    );
    line(
      'The SHA-256 above identifies the exact file that was signed; any change to it invalidates this certificate.',
      { size: 8, color: muted },
    );
  }

  // ================================
  //     HELPERS
  // ================================

  private typeLabel(contract: Pick<Contract, 'type'>): string {
    return DOCUMENT_TYPE_LABEL[contract.type] ?? 'document';
  }

  private titleCase(value: string): string {
    return value.charAt(0).toUpperCase() + value.slice(1);
  }

  private truncate(value: string, max: number): string {
    return value.length > max ? `${value.slice(0, max - 1)}…` : value;
  }

  private isSigned(contract: Pick<Contract, 'status'>): boolean {
    return (
      contract.status === ContractStatus.ACCEPTED ||
      contract.status === ContractStatus.CLIENT_SIGNED
    );
  }

  /** Expiry only matters while a document is still awaiting a signature. */
  private isExpired(
    contract: Pick<Contract, 'validUntil' | 'status'> | Record<string, unknown>,
  ): boolean {
    const validUntil = (contract as Contract).validUntil;
    const status = (contract as Contract).status;
    if (!validUntil) return false;
    if (status && status !== ContractStatus.SENT && status !== ContractStatus.DRAFT) {
      return false;
    }
    return new Date(validUntil).getTime() < Date.now();
  }

  private async hashStoredDocument(
    contract: ContractDocument,
  ): Promise<string> {
    const bytes = await readStoredFile(
      contract.documentUrl as string,
      this.config,
      this.logger,
      'Document',
    );
    return createHash('sha256').update(bytes).digest('hex');
  }

  /**
   * Refuses to go further if the stored file no longer matches the hash
   * recorded when the document was sent. Documents created before hashing
   * existed have no stored hash and are let through — there is nothing to
   * compare them against, and failing them would lock their owners out of
   * their own signed records.
   */
  private async assertDocumentUnchanged(
    contract: ContractDocument,
    bytes?: Buffer,
  ): Promise<void> {
    if (!contract.documentSha256 || !contract.documentUrl) return;

    const actual = createHash('sha256')
      .update(
        bytes ??
          (await readStoredFile(
            contract.documentUrl,
            this.config,
            this.logger,
            'Document',
          )),
      )
      .digest('hex');

    if (actual !== contract.documentSha256) {
      this.logger.error(
        `Document ${contract._id.toString()} changed after it was sent (expected ${contract.documentSha256}, found ${actual})`,
      );
      throw new BadRequestException(
        'This document’s file has changed since it was sent, so it cannot be signed. Contact WebLaud to have it re-issued.',
      );
    }
  }

  /** Mints a signing token, stores only its hash, and returns the raw value for the email. */
  private issueToken(contract: ContractDocument): string {
    const rawToken = randomBytes(32).toString('base64url');
    contract.accessTokenHash = this.hashToken(rawToken);
    const ttl = new Date(
      Date.now() + SIGNING_LINK_TTL_DAYS * 24 * 60 * 60 * 1000,
    );
    // The link should never outlive the document's own validity.
    contract.tokenExpiresAt =
      contract.validUntil && contract.validUntil < ttl
        ? contract.validUntil
        : ttl;
    return rawToken;
  }

  /**
   * Re-dates a signing link to a fixed window after the act it recorded, so
   * a signer keeps access to their own document for a while regardless of
   * when the original link was due to expire — a quotation valid until
   * tomorrow would otherwise strand its signer a day later. A no-op for
   * portal signatures, which carry no token.
   */
  private openRetrievalWindow(contract: ContractDocument) {
    if (!contract.accessTokenHash) return;
    contract.tokenExpiresAt = new Date(
      Date.now() + SIGNING_LINK_TTL_DAYS * 24 * 60 * 60 * 1000,
    );
  }

  private hashToken(rawToken: string): string {
    return createHash('sha256').update(rawToken).digest('hex');
  }

  private tokensMatch(a: string, b: string): boolean {
    const left = Buffer.from(a);
    const right = Buffer.from(b);
    return left.length === right.length && timingSafeEqual(left, right);
  }

  private signedCopyUrl(rawToken: string): string | undefined {
    return siteUrl(
      this.config.get<string>('portal.baseUrl'),
      `/sign/${rawToken}`,
    );
  }

  private signingUrl(rawToken: string): string | undefined {
    return siteUrl(
      this.config.get<string>('portal.baseUrl'),
      `/sign/${rawToken}`,
    );
  }

  private async notifyClientAdmins(
    contract: ContractDocument,
    input: {
      type: string;
      title: string;
      template: string;
      subject: string;
      context: Record<string, unknown>;
    },
  ) {
    if (!contract.organization) return;

    const clientAdmins = await this.users.findClientAdmins(
      contract.organization.toString(),
    );
    await this.notifications.notifyMany(
      clientAdmins.map((u) => u._id),
      {
        type: input.type,
        title: input.title,
        // A document tied to a project is reviewed on that project's
        // Documents tab; an org-level one (an NDA, a master agreement) has
        // no project to sit under, so it goes to the portal's own documents
        // page rather than the portal home.
        link: contract.project
          ? portalProjectLink(contract.project.toString(), 'contract')
          : portalDocumentsLink(),
        email: {
          category: 'contracts',
          subject: input.subject,
          template: input.template,
          context: input.context,
        },
      },
    );
  }

  /**
   * Email to someone with no user record — the link recipient. Sent in the
   * background: the state it describes is already committed, and an SMTP
   * hiccup must not fail the request that produced it.
   */
  private emailRecipient(
    contract: ContractDocument,
    input: {
      subject: string;
      template: string;
      context: Record<string, unknown>;
    },
  ) {
    const to = contract.recipient?.email;
    if (!to) return;
    this.mail.sendEmailInBackground({
      to,
      subject: input.subject,
      template: input.template,
      context: input.context,
    });
  }

  private async emailSigningLink(contract: ContractDocument, rawToken: string) {
    const to = contract.recipient?.email;
    if (!to) return;

    const label = this.typeLabel(contract);
    const signUrl = this.signingUrl(rawToken);

    if (!signUrl) {
      this.logger.error(
        `PORTAL_URL is not configured — cannot build a signing link for contract ${contract._id.toString()}`,
      );
      throw new BadRequestException(
        'Signing links are not configured on this server yet (PORTAL_URL is unset)',
      );
    }

    // Awaited, not backgrounded: the admin is told "link sent", so the send
    // has to have actually happened before that claim is made.
    await this.mail.sendEmail({
      to,
      subject: `${this.titleCase(label)} for your signature: ${contract.title}`,
      template: 'document-sign-link',
      context: {
        firstName: contract.recipient?.name ?? 'there',
        documentLabel: label,
        documentTitle: contract.title,
        signUrl,
        validUntil: contract.validUntil?.toDateString(),
        expiresAt: contract.tokenExpiresAt?.toDateString(),
      },
    });
  }

  /**
   * "It's done" — to the client admins in the portal and, when the document
   * went out as a link, to the recipient who has no account to be notified
   * in. One method for both routes into ACCEPTED (a countersignature, or a
   * client signature on a document that needs none), so neither can quietly
   * skip telling the other side.
   */
  private async notifyExecuted(contract: ContractDocument) {
    const label = this.typeLabel(contract);
    await this.notifyClientAdmins(contract, {
      type: 'contract_executed',
      title: `Fully executed: ${contract.title}`,
      template: 'document-executed',
      subject: `Signed: ${contract.title}`,
      context: { contractTitle: contract.title, documentLabel: label },
    });
    if (!contract.recipient?.email) return;

    // Only the hash of a signing token is ever stored, so the link from the
    // original email cannot be reconstructed here. Issuing a fresh one is
    // what makes the "download your signed copy" button in this email work
    // at all — and it supersedes the older link rather than adding a second
    // live one, so there is still only ever one way in.
    const rawToken = contract.accessTokenHash
      ? this.issueToken(contract)
      : undefined;
    if (rawToken) await contract.save();

    this.emailRecipient(contract, {
      subject: `Signed: ${contract.title}`,
      template: 'document-executed',
      context: {
        contractTitle: contract.title,
        documentLabel: label,
        firstName: contract.recipient?.name ?? 'there',
        actionUrl: rawToken ? this.signedCopyUrl(rawToken) : undefined,
      },
    });
  }

  /** "Something happened on a document" → the agency inbox. Never rejects (see DashboardNotifierService). */
  private async alertAgency(
    contract: ContractDocument,
    event: 'viewed' | 'signed' | 'declined',
    who?: string,
    reason?: string,
  ) {
    const label = this.typeLabel(contract);
    const heading = {
      viewed: `${this.titleCase(label)} opened: ${contract.title}`,
      signed: `${this.titleCase(label)} signed: ${contract.title}`,
      declined: `${this.titleCase(label)} declined: ${contract.title}`,
    }[event];

    const intro =
      event === 'signed' && contract.status === ContractStatus.CLIENT_SIGNED
        ? 'The client has signed. It now needs your countersignature before it is fully executed.'
        : undefined;

    await this.dashboardNotifier.notifyNew({
      kind: `${label} ${event}`,
      heading,
      intro,
      rows: [
        { label: 'Document', value: contract.title },
        { label: 'Type', value: this.titleCase(label) },
        { label: 'Signed by', value: who },
        { label: 'Reason', value: reason },
        { label: 'Status', value: contract.status },
        { label: 'Recipient', value: contract.recipient?.email },
      ],
      dashboardPath: `/contracts/${contract._id.toString()}`,
      recordId: contract._id.toString(),
    });
  }

  // ================================
  //     FILE HELPERS
  // ================================

  private async uploadFile(file: Express.Multer.File): Promise<string> {
    const uploaded = await this.uploadService.upload(file, {
      folder: 'contracts',
    });
    return uploaded.url ?? uploaded.path ?? '';
  }

  private async deleteFile(urlOrPath: string) {
    if (!urlOrPath) return;
    const identifier = urlOrPath.includes('amazonaws.com')
      ? urlOrPath.split('.com/')[1]
      : urlOrPath;
    if (identifier) await this.uploadService.delete(identifier);
  }
}
