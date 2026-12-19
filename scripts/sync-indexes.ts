/**
 * Builds the schema-declared indexes that production is missing.
 *
 * Production runs with `autoIndex: false` (src/config/database.config.ts), so
 * an index added to a schema is never built there on boot. Without these the
 * portal and admin dashboard queries scan whole collections.
 *
 *   Dry run (default; lists the missing indexes, changes nothing):
 *     pnpm sync:indexes
 *   Build them:
 *     pnpm sync:indexes --apply
 *   Local database (.env.local):
 *     pnpm sync:indexes:local [--apply]
 *
 * Only ever CREATES indexes (Model.createIndexes). It never drops one, unlike
 * Model.syncIndexes, so an index someone added by hand is left alone.
 *
 * Talks to MongoDB directly. The Nest app is not booted, so schedulers, mail
 * and SeedModule do not run.
 */
import 'reflect-metadata';
import * as fs from 'fs';
import mongoose, { Schema } from 'mongoose';
import { Audit, AuditSchema } from '../src/modules/audits/schemas/audit.schema';
import {
  Application,
  ApplicationSchema,
} from '../src/modules/career/schemas/application.schema';
import {
  Contact,
  ContactSchema,
} from '../src/modules/contact/schemas/contact.schema';
import {
  Estimate,
  EstimateSchema,
} from '../src/modules/estimates/schemas/estimate.schema';
import {
  Approval,
  ApprovalSchema,
} from '../src/modules/approval/schemas/approval.schema';
import {
  AuditLog,
  AuditLogSchema,
} from '../src/modules/audit-log/schemas/audit-log.schema';
import {
  ChangeRequest,
  ChangeRequestSchema,
} from '../src/modules/change-request/schemas/change-request.schema';
import {
  ClientProject,
  ClientProjectSchema,
} from '../src/modules/client-project/schemas/client-project.schema';
import {
  Comment,
  CommentSchema,
} from '../src/modules/comment/schemas/comment.schema';
import {
  Contract,
  ContractSchema,
} from '../src/modules/contract/schemas/contract.schema';
import {
  Feature,
  FeatureSchema,
} from '../src/modules/feature/schemas/feature.schema';
import {
  ProjectFile,
  ProjectFileSchema,
} from '../src/modules/file/schemas/project-file.schema';
import {
  FinanceAudit,
  FinanceAuditSchema,
} from '../src/modules/finance/schemas/finance-audit.schema';
import {
  FinanceEntry,
  FinanceEntrySchema,
} from '../src/modules/finance/schemas/finance-entry.schema';
import {
  FinancePerson,
  FinancePersonSchema,
} from '../src/modules/finance/schemas/finance-person.schema';
import {
  Invoice,
  InvoiceSchema,
} from '../src/modules/invoice/schemas/invoice.schema';
import {
  Organization,
  OrganizationSchema,
} from '../src/modules/organization/schemas/organization.schema';
import {
  Notification,
  NotificationSchema,
} from '../src/modules/notification/schemas/notification.schema';
import {
  Payment,
  PaymentSchema,
} from '../src/modules/payment/schemas/payment.schema';
import {
  ProjectUpdate,
  ProjectUpdateSchema,
} from '../src/modules/project-update/schemas/project-update.schema';
import { Task, TaskSchema } from '../src/modules/task/schemas/task.schema';
import {
  TimeEntry,
  TimeEntrySchema,
} from '../src/modules/time-entry/schemas/time-entry.schema';
import {
  UpdateRequest,
  UpdateRequestSchema,
} from '../src/modules/update-request/schemas/update-request.schema';
import {
  Project,
  ProjectSchema,
} from '../src/modules/project/schema/project.schema';

// Registered under the same names as MongooseModule.forFeature (Class.name),
// so mongoose resolves the same collections the app uses.
import { workModels } from '../src/modules/work/models';
import {
  FinanceMonth,
  FinanceMonthSchema,
  FinancePublication,
  FinancePublicationSchema,
} from '../src/modules/finance/schemas/monthly-report.schema';
import {
  FinanceObligation,
  FinanceObligationSchema,
} from '../src/modules/finance/schemas/finance-obligation.schema';

const MODELS: Array<[string, Schema]> = [
  ...workModels.map(({ name, schema }): [string, Schema] => [name, schema]),
  [Audit.name, AuditSchema],
  [Application.name, ApplicationSchema],
  [Contact.name, ContactSchema],
  [Estimate.name, EstimateSchema],
  [Approval.name, ApprovalSchema],
  [AuditLog.name, AuditLogSchema],
  [ChangeRequest.name, ChangeRequestSchema],
  [ClientProject.name, ClientProjectSchema],
  [Comment.name, CommentSchema],
  [Contract.name, ContractSchema],
  [Feature.name, FeatureSchema],
  [ProjectFile.name, ProjectFileSchema],
  [FinanceAudit.name, FinanceAuditSchema],
  [FinanceEntry.name, FinanceEntrySchema],
  [FinanceMonth.name, FinanceMonthSchema],
  [FinancePublication.name, FinancePublicationSchema],
  [FinanceObligation.name, FinanceObligationSchema],
  [FinancePerson.name, FinancePersonSchema],
  [Invoice.name, InvoiceSchema],
  [Notification.name, NotificationSchema],
  [Organization.name, OrganizationSchema],
  [Payment.name, PaymentSchema],
  [ProjectUpdate.name, ProjectUpdateSchema],
  [Task.name, TaskSchema],
  [TimeEntry.name, TimeEntrySchema],
  [UpdateRequest.name, UpdateRequestSchema],
  [Project.name, ProjectSchema],
];

async function main() {
  const envFile = process.env.ENV_FILE || '.env';
  if (!process.env.MONGODB_URI && fs.existsSync(envFile)) {
    process.loadEnvFile(envFile);
  }
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error(`MONGODB_URI is not set (looked in ${envFile})`);
  const dbName = process.env.DB_NAME || 'weblaud';
  const apply = process.argv.includes('--apply');

  await mongoose.connect(uri, { dbName, autoIndex: false, autoCreate: false });
  console.log('Target:', mongoose.connection.host, mongoose.connection.port);
  console.log(
    `Database: ${dbName}${apply ? '' : ' (dry run, pass --apply to build)'}`,
  );

  let missing = 0;
  try {
    for (const [name, schema] of MODELS) {
      const model = mongoose.model(name, schema);
      // diffIndexes needs the collection to exist; a missing one is created
      // empty by createIndexes, which is harmless.
      const { toCreate } = await model.diffIndexes();
      if (toCreate.length === 0) {
        console.log(`  ${model.collection.name}: up to date`);
        continue;
      }
      missing += toCreate.length;
      for (const spec of toCreate) {
        console.log(
          `  ${model.collection.name}: missing ${JSON.stringify(spec)}`,
        );
      }
      if (apply) {
        await model.createIndexes();
        console.log(`  ${model.collection.name}: built ${toCreate.length}`);
      }
    }
  } finally {
    await mongoose.disconnect();
  }

  console.log(
    missing === 0
      ? 'All indexes present.'
      : apply
        ? `Built ${missing} index(es).`
        : `${missing} index(es) missing. Re-run with --apply to build them.`,
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
