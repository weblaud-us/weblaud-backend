import { DeliveryService } from './delivery.service';
import { AdminCountsController } from './admin-counts.controller';
import {
  Application,
  ApplicationSchema,
} from '../career/schemas/application.schema';
import { Career, CareerSchema } from '../career/schemas/career.schema';
import { Insight, InsightSchema } from '../insights/schemas/insight.schema';
import { Project, ProjectSchema } from '../project/schema/project.schema';
import { Service, ServiceSchema } from '../services/schemas/service.schema';
import {
  TeamMember,
  TeamMemberSchema,
} from '../team/schemas/team-member.schema';
import {
  Testimonial,
  TestimonialSchema,
} from '../testimonial/schemas/testimonial.schema';
import { DeliveryController } from './delivery.controller';
import { LeadConversion, LeadConversionSchema } from './conversion.schema';
import { User, UserSchema } from '../users/schemas/user.schema';
import {
  Organization,
  OrganizationSchema,
} from '../organization/schemas/organization.schema';
import {
  ClientProject,
  ClientProjectSchema,
} from '../client-project/schemas/client-project.schema';
import { Task, TaskSchema } from '../task/schemas/task.schema';
import { Contact, ContactSchema } from '../contact/schemas/contact.schema';
import { Estimate, EstimateSchema } from '../estimates/schemas/estimate.schema';
import { Audit, AuditSchema } from '../audits/schemas/audit.schema';
import { FinanceModule } from '../finance/finance.module';
import { WorkModule } from '../work/work.module';
import { UsersModule } from '../users/users.module';
import { AuditLogModule } from '../audit-log/audit-log.module';
import { OrganizationModule } from '../organization/organization.module';
import { OperationsController } from './operations.controller';
import { TodayService } from './today.service';
import { KickoffService } from './kickoff.service';
import { ConversionService } from './conversion.service';
import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { PortalDashboardController } from './portal-dashboard.controller';
import { PortalDashboardService } from './portal-dashboard.service';
import { ProjectActivityService } from './project-activity.service';
import {
  ProjectUpdate,
  ProjectUpdateSchema,
} from 'src/modules/project-update/schemas/project-update.schema';
import {
  ProjectFile,
  ProjectFileSchema,
} from 'src/modules/file/schemas/project-file.schema';
import {
  Approval,
  ApprovalSchema,
} from 'src/modules/approval/schemas/approval.schema';
import {
  Invoice,
  InvoiceSchema,
} from 'src/modules/invoice/schemas/invoice.schema';
import {
  Comment,
  CommentSchema,
} from 'src/modules/comment/schemas/comment.schema';
import {
  Contract,
  ContractSchema,
} from 'src/modules/contract/schemas/contract.schema';
import {
  ChangeRequest,
  ChangeRequestSchema,
} from 'src/modules/change-request/schemas/change-request.schema';
import { ContractModule } from 'src/modules/contract/contract.module';
import { ApprovalModule } from 'src/modules/approval/approval.module';
import { InvoiceModule } from 'src/modules/invoice/invoice.module';
import { ChangeRequestModule } from 'src/modules/change-request/change-request.module';
import { UpdateRequestModule } from 'src/modules/update-request/update-request.module';
import { ProjectUpdateModule } from 'src/modules/project-update/project-update.module';
import { NotificationModule } from 'src/modules/notification/notification.module';
import { ClientProjectModule } from 'src/modules/client-project/client-project.module';

@Module({
  imports: [
    FinanceModule,
    WorkModule,
    UsersModule,
    AuditLogModule,
    OrganizationModule,
    MongooseModule.forFeature([
      { name: LeadConversion.name, schema: LeadConversionSchema },
      { name: User.name, schema: UserSchema },
      { name: Organization.name, schema: OrganizationSchema },
      { name: ClientProject.name, schema: ClientProjectSchema },
      { name: Task.name, schema: TaskSchema },
      { name: Contact.name, schema: ContactSchema },
      { name: Estimate.name, schema: EstimateSchema },
      { name: Audit.name, schema: AuditSchema },
      { name: Application.name, schema: ApplicationSchema },
      { name: Career.name, schema: CareerSchema },
      { name: Insight.name, schema: InsightSchema },
      { name: Project.name, schema: ProjectSchema },
      { name: Service.name, schema: ServiceSchema },
      { name: TeamMember.name, schema: TeamMemberSchema },
      { name: Testimonial.name, schema: TestimonialSchema },

      { name: ProjectUpdate.name, schema: ProjectUpdateSchema },
      { name: ProjectFile.name, schema: ProjectFileSchema },
      { name: Approval.name, schema: ApprovalSchema },
      { name: Invoice.name, schema: InvoiceSchema },
      { name: Comment.name, schema: CommentSchema },
      { name: Contract.name, schema: ContractSchema },
      { name: ChangeRequest.name, schema: ChangeRequestSchema },
    ]),
    ContractModule,
    ApprovalModule,
    InvoiceModule,
    ChangeRequestModule,
    UpdateRequestModule,
    ProjectUpdateModule,
    NotificationModule,
    ClientProjectModule,
  ],
  controllers: [
    AdminCountsController,
    PortalDashboardController,
    OperationsController,
    DeliveryController,
  ],
  providers: [
    DeliveryService,
    TodayService,
    KickoffService,
    ConversionService,
    PortalDashboardService,
    ProjectActivityService,
  ],
  exports: [PortalDashboardService],
})
export class DashboardModule {}
