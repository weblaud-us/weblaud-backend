import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import mongoose, { ClientSession } from 'mongoose';
import { User, UserSchema } from '../src/modules/users/schemas/user.schema';
import {
  FinanceAudit,
  FinanceAuditSchema,
} from '../src/modules/finance/schemas/finance-audit.schema';
import {
  workModels,
  controlId,
  verifyWorkIndexes,
  workSchemas,
} from '../src/modules/work/models';
import { eligible } from '../src/modules/work/access';

function option(key: string) {
  const i = process.argv.indexOf('--' + key);
  return i < 0 ? undefined : process.argv[i + 1];
}
function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error(reason);
}

async function main() {
  if (!process.env.MONGODB_URI)
    process.loadEnvFile(process.env.ENV_FILE || '.env');
  const uri = process.env.MONGODB_URI,
    dbName = process.env.DB_NAME || 'weblaud';
  check(uri, 'Configure MONGODB_URI');
  const path = option('roster'),
    apply = process.argv.includes('--apply');
  const mode = option('mode') ?? 'paused';
  check(
    ['paused', 'work', 'payroll'].includes(mode),
    'Choose paused, work or payroll.',
  );
  const db = mongoose.createConnection(uri, {
    dbName,
    autoIndex: false,
    autoCreate: false,
    serverSelectionTimeoutMS: 6000,
  });
  try {
    await db.asPromise();
    const UserModel = db.model(User.name, UserSchema),
      Audit = db.model(FinanceAudit.name, FinanceAuditSchema);
    for (const { name, schema } of workModels) db.model(name, schema);
    const Settings = db.model('WorkSettings', workSchemas.WorkSettings);
    const target = { host: db.host, port: db.port, database: db.name };
    console.log('Target', target);
    await verifyWorkIndexes(db);
    const input: unknown = path
      ? JSON.parse(readFileSync(path, 'utf8'))
      : undefined;
    async function plan(session: ClientSession | null) {
      const state = await Settings.findById(controlId).session(session).lean();
      const accounts = await UserModel.find()
        .select(
          '_id role isActive isPartner financeAccess hasActivated lastLogin +password',
        )
        .sort({ _id: 1 })
        .session(session)
        .lean();
      const staff = accounts.filter((u) => eligible(u.role));
      const current = accounts
        .filter((u) => u.isPartner)
        .map((u) => String(u._id));
      const roster = state?.cutover ? current : input;
      if (!roster) {
        console.log(
          'Eligible active accounts',
          staff
            .filter((u) => u.isActive)
            .map((u) => ({ id: String(u._id), role: u.role })),
        );
        throw new Error(
          'Supply --roster with the owner-approved JSON array of user IDs.',
        );
      }
      check(
        Array.isArray(roster) &&
          roster.every(
            (id) => typeof id === 'string' && /^[a-f0-9]{24}$/.test(id),
          ) &&
          new Set(roster).size === roster.length,
        'Invalid roster.',
      );
      if (state?.cutover && input)
        check(
          Array.isArray(input) &&
            JSON.stringify([...input].sort()) ===
              JSON.stringify(current.sort()),
          'Use People for partner changes after cutover.',
        );
      const partners = staff.filter(
        (u) => roster.includes(String(u._id)) && u.isActive && u.password,
      );
      check(
        partners.length === roster.length &&
          partners.some((u) => u.role === 'admin'),
        'Every partner must be active and one must be an admin.',
      );
      if (
        mode === 'payroll' &&
        partners.filter((u) => u.role === 'admin').length < 2
      )
        console.warn(
          'A second partner admin is required to record or reverse the first partner admin’s own pay.',
        );
      const changes = accounts
        .map((u) => ({
          id: String(u._id),
          role: u.role,
          active: u.isActive,
          before: {
            isPartner: !!u.isPartner,
            access: u.financeAccess ?? 'none',
          },
          after: { isPartner: roster.includes(String(u._id)), access: 'none' },
          activate:
            !u.hasActivated &&
            !!(
              u.lastLogin ||
              (u.password && (u.isActive || !eligible(u.role)))
            ),
        }))
        .filter(
          (c) =>
            c.activate ||
            c.before.isPartner !== c.after.isPartner ||
            c.before.access !== 'none',
        );
      const unresolved = staff
        .filter(
          (u) => !u.isActive && u.password && !u.hasActivated && !u.lastLogin,
        )
        .map((u) => String(u._id));
      const report = {
        target,
        partners: roster,
        mode,
        previous: {
          cutover: !!state?.cutover,
          enabled: !!state?.enabled,
          posting: !!state?.posting,
        },
        changes,
        unresolved,
      };
      const digest = createHash('sha256')
        .update(JSON.stringify(report))
        .digest('hex');
      return { report, digest };
    }
    const { report, digest } = await plan(null);
    console.log(JSON.stringify(report, null, 2));
    console.log('Plan digest:', digest);
    if (!apply) {
      console.log('Dry run. No changes.');
      return;
    }
    check(
      option('confirm-database') === dbName && option('plan-digest') === digest,
      'Target or plan changed. Review a new dry run.',
    );
    check(
      !report.unresolved.length,
      'Review unresolved activation records before applying.',
    );
    await db.transaction(
      async (session) => {
        const reviewed = await plan(session);
        check(reviewed.digest === digest, 'Roster changed. Review again.');
        for (const c of report.changes) {
          const target = await UserModel.findByIdAndUpdate(
            c.id,
            {
              $set: {
                isPartner: c.after.isPartner,
                financeAccess: 'none',
                ...(c.activate && { hasActivated: true }),
              },
            },
            { session },
          );
          check(target, 'Account no longer exists.');
          if (
            c.before.access !== 'none' ||
            c.before.isPartner !== c.after.isPartner
          ) {
            await Audit.create(
              [
                {
                  entity: 'access',
                  entityId: target._id,
                  actorName: 'Workspace bootstrap',
                  action: 'updated',
                  label: target.firstName + ' ' + target.lastName,
                  before: c.before,
                  after: c.after,
                },
              ],
              { session },
            );
          }
        }
        const enabled = mode !== 'paused',
          posting = mode === 'payroll';
        if (
          !report.previous.cutover ||
          report.previous.enabled !== enabled ||
          report.previous.posting !== posting
        ) {
          await Settings.updateOne(
            { _id: controlId },
            { $set: { enabled, posting, cutover: true } },
            { upsert: true, session },
          );
          await Audit.create(
            [
              {
                entity: 'settings',
                entityId: controlId,
                actorName: 'Workspace bootstrap',
                action: 'updated',
                label: 'Workspace release',
                before: report.previous,
                after: { cutover: true, enabled, posting },
              },
            ],
            { session },
          );
        }
      },
      { writeConcern: { w: 'majority' } },
    );
    console.log('Partner policy active. Mode:', mode);
  } finally {
    await db.close();
  }
}
main().catch((e: unknown) => {
  console.error(
    e instanceof Error && e.name === 'Error'
      ? e.message
      : 'Unable to verify workspace setup. Check the target, roster and indexes.',
  );
  process.exitCode = 1;
});
