import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  Organization,
  OrganizationDocument,
} from './schemas/organization.schema';
import { CreateOrganizationDto } from './dto/create-organization.dto';
import { UpdateOrganizationDto } from './dto/update-organization.dto';
import { AuditLogService } from 'src/modules/audit-log/audit-log.service';
import { deriveInvoiceCode } from './invoice-code.util';

@Injectable()
export class OrganizationService {
  constructor(
    @InjectModel(Organization.name)
    private readonly orgModel: Model<OrganizationDocument>,
    private readonly auditLog: AuditLogService,
  ) {}

  private async isInvoiceCodeTaken(code: string, exceptId?: string) {
    const other = await this.orgModel.exists({
      invoiceCode: code,
      ...(exceptId ? { _id: { $ne: exceptId } } : {}),
    });
    return other !== null;
  }

  private async assertInvoiceCodeFree(code?: string, exceptId?: string) {
    if (!code) return;
    if (await this.isInvoiceCodeTaken(code.toUpperCase(), exceptId)) {
      throw new BadRequestException(
        `Invoice code ${code.toUpperCase()} is already used by another organization`,
      );
    }
  }

  /**
   * The organization's invoice code, choosing and saving one if it has none:
   * `preferred` when that is free, otherwise one derived from the name with a
   * digit added until it is unique.
   *
   * The unique partial index arbitrates concurrent claims by different organizations.
   */
  async ensureInvoiceCode(id: string, preferred?: string): Promise<string> {
    const org = await this.orgModel.findById(id).select('name invoiceCode');
    if (!org) throw new NotFoundException('Organization not found');
    if (org.invoiceCode) return org.invoiceCode;

    const base = deriveInvoiceCode(org.name);
    for (let n = 1; ; n++) {
      const suffix = n === 1 ? '' : String(n);
      const code =
        n === 1 && preferred
          ? preferred
          : `${base.slice(0, 6 - suffix.length)}${suffix}`;
      if (await this.isInvoiceCodeTaken(code, id)) continue;
      try {
        const result = await this.orgModel.updateOne(
          {
            _id: id,
            $or: [{ invoiceCode: '' }, { invoiceCode: { $exists: false } }],
          },
          { invoiceCode: code },
        );
        if (result.matchedCount) return code;
        const updated = await this.orgModel.findById(id).select('invoiceCode');
        if (!updated) throw new NotFoundException('Organization not found');
        if (updated.invoiceCode) return updated.invoiceCode;
      } catch (error) {
        if ((error as { code?: number }).code !== 11000) throw error;
      }
    }
  }

  async create(dto: CreateOrganizationDto, actorId: string, reservedId?: string) {
    await this.assertInvoiceCodeFree(dto.invoiceCode);
    const org = await this.orgModel.create(reservedId ? {...dto, _id: reservedId} : dto).catch(this.rethrowCodeConflict);
    await this.auditLog.record({
      actor: actorId,
      action: 'organization.create',
      entityType: 'Organization',
      entityId: String(org._id),
      meta: { name: org.name },
    });
    return org;
  }

  async findAll() {
    return this.orgModel.find().sort({ createdAt: -1 }).lean();
  }

  async findOne(id: string) {
    const org = await this.orgModel.findById(id).lean();
    if (!org) throw new NotFoundException('Organization not found');
    return org;
  }

  async update(id: string, dto: UpdateOrganizationDto, actorId: string) {
    await this.assertInvoiceCodeFree(dto.invoiceCode, id);
    const updated = await this.orgModel
      .findByIdAndUpdate(id, dto, {
        new: true,
      })
      .catch(this.rethrowCodeConflict);
    if (!updated) throw new NotFoundException('Organization not found');
    await this.auditLog.record({
      actor: actorId,
      action: 'organization.update',
      entityType: 'Organization',
      entityId: id,
      meta: { fields: Object.keys(dto) },
    });
    return updated;
  }

  private rethrowCodeConflict(error: unknown): never {
    if ((error as { code?: number }).code === 11000) {
      throw new ConflictException(
        'This invoice code is already used by another organization',
      );
    }
    throw error;
  }

  async delete(id: string, actorId: string) {
    const deleted = await this.orgModel.findByIdAndDelete(id);
    if (!deleted) throw new NotFoundException('Organization not found');
    await this.auditLog.record({
      actor: actorId,
      action: 'organization.delete',
      entityType: 'Organization',
      entityId: id,
      meta: { name: deleted.name },
    });
    return { deleted: true };
  }
}
