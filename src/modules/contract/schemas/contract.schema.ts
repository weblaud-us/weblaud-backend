import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';

export type ContractDocument = Contract & Document;

/**
 * What kind of document this is. The collection started life as contracts
 * only; everything else the agency sends a client for signature (a quotation,
 * an NDA, a proposal) is the same object with the same send → sign →
 * countersign lifecycle, so it lives here rather than in a parallel module.
 * `CONTRACT` is the default so every pre-existing record keeps its meaning.
 */
export enum ContractType {
  CONTRACT = 'contract',
  QUOTATION = 'quotation',
  NDA = 'nda',
  PROPOSAL = 'proposal',
  SOW = 'sow',
  OTHER = 'other',
}

/**
 * Reader-facing names, lower-case because they read mid-sentence ("a new
 * quotation is waiting"). Lives here rather than in ContractService so that
 * anything holding a ContractType can name it without importing the service
 * — the portal dashboard does exactly that.
 */
export const DOCUMENT_TYPE_LABEL: Record<ContractType, string> = {
  [ContractType.CONTRACT]: 'contract',
  [ContractType.QUOTATION]: 'quotation',
  [ContractType.NDA]: 'NDA',
  [ContractType.PROPOSAL]: 'proposal',
  [ContractType.SOW]: 'statement of work',
  [ContractType.OTHER]: 'document',
};

/**
 * `ACCEPTED` means *fully executed* — it has meant that since the first
 * version and the dashboard, the portal and the acceptance certificate all
 * read it that way, so countersigning adds a state *before* it
 * (`CLIENT_SIGNED`) instead of after. There is no `expired` member: expiry is
 * derived from `validUntil` at read time, so a document cannot sit in a stale
 * "expired" row that a later date change fails to clear.
 */
export enum ContractStatus {
  DRAFT = 'draft',
  SENT = 'sent',
  CLIENT_SIGNED = 'client_signed',
  ACCEPTED = 'accepted',
  DECLINED = 'declined',
  VOID = 'void',
}

/** How a signature reached us: through the portal, or through an emailed link. */
export enum SignatureChannel {
  PORTAL = 'portal',
  LINK = 'link',
}

/**
 * Immutable once set — signing is a legal event, not an edit.
 * `signatureImage` is a data URL (drawn on a canvas client-side) rather than
 * an uploaded file: it's small, never needs to be served standalone, and
 * embedding it straight into the signature PDFs (see
 * ContractService.streamAcceptanceCertificate and streamSignedCopy) needs
 * exactly this shape.
 */
@Schema({ _id: false })
export class ContractAcceptance {
  @Prop({ required: true, trim: true })
  name: string;

  /** "Name and title" is what the sign-off block on a real document asks for. */
  @Prop({ trim: true })
  signerTitle?: string;

  /** Captured for link signers, who have no user record to look it up from. */
  @Prop({ trim: true, lowercase: true })
  email?: string;

  @Prop()
  signatureImage?: string;

  @Prop({ required: true })
  acceptedAt: Date;

  @Prop({ required: true })
  ip: string;

  @Prop({ required: true })
  userAgent: string;

  /**
   * The hash of the exact bytes that were signed. Printed on the signature
   * certificate, so "this is the document I signed" is checkable rather than
   * assertable.
   */
  @Prop()
  documentSha256?: string;

  /** When the signer ticked the electronic-signature consent box. */
  @Prop()
  consentedAt?: Date;

  @Prop({ enum: SignatureChannel, default: SignatureChannel.PORTAL })
  via?: SignatureChannel;

  /** Set for portal/admin signers; absent for an emailed-link signer. */
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User' })
  user?: Types.ObjectId;
}
export const ContractAcceptanceSchema =
  SchemaFactory.createForClass(ContractAcceptance);

/** Why the other side said no. Terminal, like acceptance — a declined document is re-issued, not revived. */
@Schema({ _id: false })
export class ContractDecline {
  @Prop({ required: true, trim: true })
  name: string;

  @Prop({ trim: true })
  reason?: string;

  @Prop({ required: true })
  declinedAt: Date;

  @Prop({ enum: SignatureChannel, default: SignatureChannel.PORTAL })
  via?: SignatureChannel;
}
export const ContractDeclineSchema =
  SchemaFactory.createForClass(ContractDecline);

/** The recipient of an emailed signing link — someone who has no portal account (yet). */
@Schema({ _id: false })
export class ContractRecipient {
  @Prop({ trim: true })
  name?: string;

  @Prop({ required: true, trim: true, lowercase: true })
  email: string;
}
export const ContractRecipientSchema =
  SchemaFactory.createForClass(ContractRecipient);

@Schema({ timestamps: true })
export class Contract {
  /**
   * Optional since documents can be sent to a prospect who has no
   * organization yet (an NDA or a quotation that *precedes* onboarding).
   * A pre-save hook requires either this or `recipient.email`, so a document
   * can never exist with nobody able to receive it.
   */
  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: 'Organization',
  })
  organization?: Types.ObjectId;

  // Optional — a master services agreement can predate any specific project.
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'ClientProject' })
  project?: Types.ObjectId;

  @Prop({ enum: ContractType, default: ContractType.CONTRACT })
  type: ContractType;

  @Prop({ required: true, trim: true })
  title: string;

  // The uploaded SOW/contract PDF the client reads before signing.
  @Prop()
  documentUrl?: string;

  /**
   * sha256 of the stored file, taken when the document is sent. Re-checked
   * before every signature and when building the signed copy: if the bytes
   * behind the URL ever change, the signature would otherwise attach to a
   * document nobody agreed to.
   */
  @Prop()
  documentSha256?: string;

  @Prop({ default: 1 })
  version: number;

  @Prop({ enum: ContractStatus, default: ContractStatus.DRAFT })
  status: ContractStatus;

  /** After this date the document can be read but not signed. */
  @Prop()
  validUntil?: Date;

  /**
   * Whether WebLaud countersigns after the client signs. Defaults to false so
   * contracts created before countersigning existed keep completing on the
   * client's signature alone; the admin form defaults it to true.
   */
  @Prop({ default: false })
  requiresCountersign: boolean;

  @Prop({ type: ContractAcceptanceSchema })
  acceptance?: ContractAcceptance;

  @Prop({ type: ContractAcceptanceSchema })
  countersignature?: ContractAcceptance;

  @Prop({ type: ContractDeclineSchema })
  decline?: ContractDecline;

  @Prop({ type: ContractRecipientSchema })
  recipient?: ContractRecipient;

  /**
   * sha256 of the signing-link token. The raw token exists only in the
   * emailed URL, so a database read cannot be turned into the power to sign.
   */
  @Prop()
  accessTokenHash?: string;

  @Prop()
  tokenExpiresAt?: Date;

  @Prop()
  sentAt?: Date;

  @Prop()
  firstViewedAt?: Date;

  @Prop()
  lastViewedAt?: Date;

  @Prop({ default: 0 })
  viewCount: number;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true })
  createdBy: Types.ObjectId;
}

export const ContractSchema = SchemaFactory.createForClass(Contract);

ContractSchema.index({ organization: 1, createdAt: -1 });
// Dashboard query indexes. autoIndex is off in production
// (config/database.config.ts), so run `pnpm sync:indexes` after deploying.
ContractSchema.index({ project: 1, createdAt: -1 });
ContractSchema.index({ status: 1, createdAt: -1 });
// Signing-link lookups hit this on every view of /sign/:token.
ContractSchema.index({ accessTokenHash: 1 }, { sparse: true });

/**
 * A document with no organization *and* no recipient email has nobody who can
 * open it — it would be a draft that can never be sent. Enforced here rather
 * than only in the DTO so the invariant survives scripts and seeds too.
 */
ContractSchema.pre('validate', function (next) {
  const doc = this as unknown as Contract;
  if (!doc.organization && !doc.recipient?.email) {
    next(
      new Error(
        'A document needs either an organization or a recipient email address',
      ),
    );
    return;
  }
  next();
});
