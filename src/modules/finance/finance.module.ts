import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { User, UserSchema } from 'src/modules/users/schemas/user.schema';
import { FinanceHistoryService } from './finance-history.service';
import { FinanceSetupService } from './finance-setup.service';
import {
  FinanceAccessController,
  FinanceController,
} from './finance.controller';
import { FinanceService } from './finance.service';
import {
  FinanceAudit,
  FinanceAuditSchema,
} from './schemas/finance-audit.schema';
import {
  FinanceEntry,
  FinanceEntrySchema,
} from './schemas/finance-entry.schema';
import {
  FinancePerson,
  FinancePersonSchema,
} from './schemas/finance-person.schema';
import {
  FinanceSettings,
  FinanceSettingsSchema,
} from './schemas/finance-settings.schema';

import {
  FinanceMonth,
  FinanceMonthSchema,
  FinancePublication,
  FinancePublicationSchema,
} from './schemas/monthly-report.schema';
import {
  FinanceObligation,
  FinanceObligationSchema,
} from './schemas/finance-obligation.schema';
import { FinanceFundService } from './finance-fund.service';
import { FinanceFundController } from './finance-fund.controller';
import { MonthlyReportController } from './monthly-report.controller';
import { MonthlyReportService } from './monthly-report.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: FinanceMonth.name, schema: FinanceMonthSchema },
      { name: FinancePublication.name, schema: FinancePublicationSchema },
      { name: FinanceObligation.name, schema: FinanceObligationSchema },
      { name: FinanceEntry.name, schema: FinanceEntrySchema },
      { name: FinancePerson.name, schema: FinancePersonSchema },
      { name: FinanceSettings.name, schema: FinanceSettingsSchema },
      { name: FinanceAudit.name, schema: FinanceAuditSchema },
      // Recheck live partner and admin status before committing a change.
      { name: User.name, schema: UserSchema },
    ]),
  ],
  controllers: [
    MonthlyReportController,
    FinanceFundController,
    FinanceController,
    FinanceAccessController,
  ],
  exports: [
    FinanceService,
    FinanceSetupService,
    FinanceHistoryService,
    MongooseModule,
  ],
  providers: [
    MonthlyReportService,
    FinanceFundService,
    FinanceService,
    FinanceSetupService,
    FinanceHistoryService,
  ],
})
export class FinanceModule {}
