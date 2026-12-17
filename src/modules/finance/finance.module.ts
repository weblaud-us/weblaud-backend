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

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: FinanceEntry.name, schema: FinanceEntrySchema },
      { name: FinancePerson.name, schema: FinancePersonSchema },
      { name: FinanceSettings.name, schema: FinanceSettingsSchema },
      { name: FinanceAudit.name, schema: FinanceAuditSchema },
      // Only for User.financeAccess — see FinanceSetupService.setAccess.
      { name: User.name, schema: UserSchema },
    ]),
  ],
  controllers: [FinanceController, FinanceAccessController],
  exports: [
    FinanceService,
    FinanceSetupService,
    FinanceHistoryService,
    MongooseModule,
  ],
  providers: [FinanceService, FinanceSetupService, FinanceHistoryService],
})
export class FinanceModule {}
