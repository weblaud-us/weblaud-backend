import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Role } from 'src/common/enum/user.role.enum';
import { OrgRole } from 'src/common/enum/org-role.enum';
import { Organization } from '../organization/schemas/organization.schema';
import { OrganizationService } from '../organization/organization.service';
import { UsersService } from '../users/users.service';
import { ClientProjectService } from '../client-project/client-project.service';
import { ClientProject } from '../client-project/schemas/client-project.schema';
import { CreateClientProjectDto } from '../client-project/dto/create-client-project.dto';
import { Contact } from '../contact/schemas/contact.schema';
import { Estimate } from '../estimates/schemas/estimate.schema';
import { Audit } from '../audits/schemas/audit.schema';
import { buildPipelineUpdate } from '../leads/lead-pipeline.util';
import { LeadConversion } from './conversion.schema';
import { ConversionDto } from './operations.dto';

@Injectable()
export class ConversionService {
  constructor(
    @InjectModel(LeadConversion.name)
    private conversions: Model<LeadConversion>,
    @InjectModel(ClientProject.name) private projects: Model<ClientProject>,
    @InjectModel(Contact.name) private contacts: Model<Contact>,
    @InjectModel(Estimate.name) private estimates: Model<Estimate>,
    @InjectModel(Audit.name) private audits: Model<Audit>,
    @InjectModel(Organization.name) private organizations: Model<Organization>,
    private orgs: OrganizationService,
    private users: UsersService,
    private clients: ClientProjectService,
  ) {}

  async resume(key: string) {
    const row = await this.conversions
      .findById(key)
      .select('organization organizationName email')
      .lean();
    if (!row) throw new NotFoundException('Conversion not found.');
    return row;
  }

  async convert(dto: ConversionDto, actorId: string) {
    const { source, id } = dto;
    const key = source + '-' + id.toLowerCase();
    const lead: Model<any> = {
      contact: this.contacts,
      estimates: this.estimates,
      audits: this.audits,
    }[source];
    if (
      !(await lead.exists({
        _id: id,
        ...(source === 'contact'
          ? { status: { $ne: 'spam' } }
          : source === 'audits'
            ? { email: { $exists: true } }
            : {}),
      }))
    )
      throw new NotFoundException('Lead not found.');
    const email = dto.email.trim().toLowerCase();
    const existing = await this.users.findByEmail(email);
    const saved = await this.conversions.findById(key);
    if (saved?.invitedAt) return saved;
    const orgId = saved?.organization.toString() ?? dto.organization;
    if (existing?.hasActivated && !existing.isActive)
      throw new ConflictException(
        'This account is disabled. Review it in People before continuing.',
      );
    if (
      existing &&
      (existing.role !== Role.USER ||
        existing.orgRole !== OrgRole.CLIENT_ADMIN ||
        !orgId ||
        String(existing.organization) !== orgId)
    )
      throw new ConflictException(
        'This email is already in use. Select the matching organization and an existing client admin or use another email.',
      );
    const org =
      orgId && !saved?.createOrganization
        ? await this.orgs.findOne(orgId)
        : null;
    if (org && !org.isActive)
      throw new ConflictException('Choose an active organization.');
    const row = await this.conversions.findOneAndUpdate(
      { _id: key },
      {
        $setOnInsert: {
          organization: orgId
            ? new Types.ObjectId(orgId)
            : new Types.ObjectId(),
          project: new Types.ObjectId(),
          organizationName: org?.name ?? dto.organizationName.trim(),
          email,
          createOrganization: !orgId,
        },
      },
      { upsert: true, new: true },
    );
    if (
      row.email !== email ||
      (dto.organization && String(row.organization) !== dto.organization)
    )
      throw new ConflictException(
        'This lead already has a conversion in progress. Resume with the original client details.',
      );
    if (row.createOrganization) {
      const found = await this.organizations.exists({ _id: row.organization });
      if (!found)
        await this.orgs.create(
          { name: row.organizationName, billingEmail: email },
          actorId,
          String(row.organization),
        );
    }
    if (!existing) {
      await this.users.invite(
        {
          email,
          firstName: dto.firstName.trim(),
          lastName: dto.lastName.trim(),
          role: Role.USER,
          organization: String(row.organization),
          orgRole: OrgRole.CLIENT_ADMIN,
        },
        actorId,
      );
    }
    await lead.updateOne(
      { _id: id },
      buildPipelineUpdate({ stage: 'won', nextFollowUpAt: null }),
    );
    return this.conversions.findByIdAndUpdate(
      key,
      { $set: { invitedAt: new Date() } },
      { new: true },
    );
  }

  async project(key: string, dto: CreateClientProjectDto, actorId: string) {
    const row = await this.conversions.findById(key);
    if (!row?.invitedAt || String(row.organization) !== dto.organization)
      throw new BadRequestException(
        'Select the organization from the original invitation.',
      );
    const prior = await this.projects.findById(row.project);
    if (!prior && row.completedAt)
      throw new ConflictException(
        'This project was removed. Create a new project separately.',
      );
    if (!prior) await this.clients.create(dto, actorId, row.project);
    await this.conversions.updateOne(
      { _id: key },
      { $set: { completedAt: new Date() } },
    );
    return { _id: row.project };
  }
}
