/**
 * Adds the launch clients (src/modules/client-showcase/client-showcase.launch.ts)
 * to the client showcase and publishes them, so they appear on weblaud.com/clients.
 *
 *   pnpm publish:client-showcase                                  # dry run
 *   pnpm publish:client-showcase --apply --confirm=<database>     # write
 *
 * Safe to rerun. Each entry uses its reserved launch ID: a missing entry is
 * inserted as published, an existing one (e.g. added from the dashboard) is
 * only switched to published, so edits made in the dashboard are kept.
 *
 * Reads MONGODB_URI from the environment, or from .env (ENV_FILE overrides).
 */
import 'reflect-metadata';
import * as fs from 'fs';
import * as path from 'path';
import mongoose, { Types } from 'mongoose';
import { CLIENT_SHOWCASE_LAUNCH_DRAFTS } from '../src/modules/client-showcase/client-showcase.launch';
import {
  ClientShowcase,
  ClientShowcaseSchema,
} from '../src/modules/client-showcase/client-showcase.schema';

const args = Object.fromEntries(
  process.argv.slice(2).map((arg) => {
    const [key, value] = arg.replace(/^--/, '').split('=');
    return [key, value ?? true];
  }),
) as Record<string, string | true>;

function loadEnv() {
  if (process.env.MONGODB_URI) return;
  const file = path.resolve(__dirname, '..', process.env.ENV_FILE || '.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (match && !process.env[match[1]]) {
      process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
    }
  }
}

/** Same rule the admin API applies before publishing. */
function publishable(client: (typeof CLIENT_SHOWCASE_LAUNCH_DRAFTS)[number]) {
  return (
    client.projects.length > 0 &&
    client.projects.every(
      ({ name, summary, links }) =>
        name && summary && links.length && links.every(({ label, url }) => label && url),
    )
  );
}

async function main() {
  loadEnv();
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is not set (or ENV_FILE does not define it)');

  await mongoose.connect(uri);
  const db = mongoose.connection.db!;
  const target = `${mongoose.connection.host}/${db.databaseName}`;
  const Model = mongoose.model<ClientShowcase>(ClientShowcase.name, ClientShowcaseSchema);
  console.log(`Target: ${target} (collection ${Model.collection.collectionName})`);

  const writing = args.apply === true;
  if (writing && args.confirm !== db.databaseName) {
    throw new Error(
      `Refusing to write: pass --confirm=${db.databaseName} to confirm the target database (${target}).`,
    );
  }

  try {
    for (const client of CLIENT_SHOWCASE_LAUNCH_DRAFTS) {
      if (!publishable(client)) {
        throw new Error(`${client.name}: every project needs a title, summary and complete links`);
      }
    }

    const existing = await Model.find({
      _id: { $in: CLIENT_SHOWCASE_LAUNCH_DRAFTS.map(({ id }) => new Types.ObjectId(id)) },
    })
      .select('name published')
      .lean();
    const byId = new Map(existing.map((doc) => [String(doc._id), doc]));

    for (const { id, name, projects } of CLIENT_SHOWCASE_LAUNCH_DRAFTS) {
      const doc = byId.get(id);
      const action = !doc ? 'insert as published' : doc.published ? 'already published' : 'publish existing draft';
      console.log(`- ${name} (${projects.map((p) => p.name).join(', ')}): ${action}`);
    }

    if (!writing) {
      console.log('\nDry run: nothing written. Rerun with --apply --confirm=' + db.databaseName);
      return;
    }

    const now = new Date();
    const result = await Model.bulkWrite(
      CLIENT_SHOWCASE_LAUNCH_DRAFTS.map(({ id, ...client }) => ({
        updateOne: {
          filter: { _id: new Types.ObjectId(id) },
          update: {
            $setOnInsert: { name: client.name, projects: client.projects, createdAt: now },
            $set: { published: true, updatedAt: now },
          },
          upsert: true,
          timestamps: false,
        },
      })),
    );
    console.log(`\nInserted ${result.upsertedCount}, updated ${result.modifiedCount}.`);

    const published = await Model.find({ published: true }).select('name').sort({ name: 1 }).lean();
    console.log(`Published now: ${published.map(({ name }) => name).join(', ') || '(none)'}`);
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
