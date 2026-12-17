import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { FinanceModule } from '../finance/finance.module';
import { NotificationModule } from '../notification/notification.module';
import { AuditLogModule } from '../audit-log/audit-log.module';
import { workModels } from './models';
import {
  EmploymentController,
  MyWorkController,
  PayrollController,
  TeamController,
} from './work.controller';
import { ReviewsService } from './reviews.service';
import { SelfService } from './self-service';
import { SelfServiceController } from './self-service.controller';
import { WorkStore } from './store';
import { EmploymentService } from './employment.service';
import { TimesheetService } from './timesheet.service';
import { PayrollService } from './payroll.service';
export const workControllers = [
  SelfServiceController,
  EmploymentController,
  MyWorkController,
  TeamController,
  PayrollController,
];
export const workProviders = [
  ReviewsService,
  SelfService,
  WorkStore,
  EmploymentService,
  TimesheetService,
  PayrollService,
];
@Module({
  imports: [
    MongooseModule.forFeature(workModels),
    FinanceModule,
    NotificationModule,
    AuditLogModule,
  ],
  controllers: workControllers,
  providers: workProviders,
  exports: [
    ReviewsService,
    SelfService,
    EmploymentService,
    TimesheetService,
    WorkStore,
  ],
})
export class WorkModule {}
