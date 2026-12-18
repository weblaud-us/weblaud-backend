// Run in the live backend directory after a manual Atlas cutover. The old URI
// is read privately. The only write allowed is insertion of the verified gap.
const { readFileSync } = require('node:fs');
const { parseEnv } = require('node:util');
const { createHash } = require('node:crypto');
const { mongo } = require('mongoose');
const {
  promptUri,
  check,
  CopyError,
  schema,
  snapshot,
} = require('./copy-atlas.cjs');
const { health } = require('./switch-atlas.cjs');

const database = 'weblaud';
// Pin this one-off repair to the intended cluster without publishing its URI.
const destinationHostHash =
  '64aa7720f531ab24646b2cd0d69800efd04eebbde00e2a7acca5ebe494b13005';
const windowFilter = {
  createdAt: {
    $gte: new Date('2026-12-18T17:00:00Z'),
    $lte: new Date('2026-12-18T18:46:18.178Z'),
  },
};
const expected =
  '29004df2bc271bd5d1b2979a0963a2cf1cba2116678f80aedd44e9885ad5fda9';
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function readContacts(collection, filter, session) {
  const rows = new Map();
  for await (const raw of collection.find(filter, { session, raw: true })) {
    const doc = mongo.BSON.deserialize(raw, {
      promoteValues: false,
      bsonRegExp: true,
    });
    check(
      doc._id instanceof mongo.ObjectId &&
        mongo.BSON.serialize(doc).equals(raw),
      'Cannot preserve a contact exactly. No replacement attempted.',
    );
    rows.set(doc._id.toHexString(), { doc, digest: hash(raw) });
  }
  return rows;
}

function pending(source, current) {
  const missing = [];
  for (const [id, row] of source) {
    const live = current.get(id);
    if (!live) missing.push(row.doc);
    else
      check(
        live.digest === row.digest,
        'A contact has changed in Indonesia. Stopping without overwriting it.',
      );
  }
  return missing;
}

async function recover(source, destination, apply, fingerprint = expected) {
  const rows = await readContacts(source.collection('contacts'), windowFilter);
  check(
    rows.size === 49 && hash([...rows.keys()].sort().join(',')) === fingerprint,
    'The US contact IDs differ from the verified set. Aborting.',
  );
  const filter = { _id: { $in: [...rows.values()].map(({ doc }) => doc._id) } };
  const contacts = destination.collection('contacts');
  check(
    await contacts.findOne({}, { projection: { _id: 1 } }),
    'The destination contacts collection is empty or missing.',
  );
  const missing = async (session) =>
    pending(rows, await readContacts(contacts, filter, session));
  const count = (await missing()).length;
  console.log('Verified 49 US contact IDs. Missing in Indonesia:', count);
  if (!apply) {
    console.log('Read-only check. No changes made.');
    return;
  }
  if (count) {
    const session = destination.client.startSession();
    try {
      const inserted = await session.withTransaction(
        async () => {
          const docs = await missing(session);
          if (!docs.length) return 0;
          const result = await contacts.insertMany(docs, {
            session,
            ordered: true,
          });
          check(
            result.insertedCount === docs.length &&
              !(await missing(session)).length,
            'Verification failed. Aborting the transaction.',
          );
          return result.insertedCount;
        },
        {
          readConcern: { level: 'snapshot' },
          writeConcern: { w: 'majority' },
          readPreference: 'primary',
        },
      );
      console.log('Inserted contacts:', inserted);
    } finally {
      await session.endSession();
    }
  }
  check(!(await missing()).length, 'Post-commit check found missing contacts.');
  console.log('VERIFIED. All 49 contacts match the US records byte for byte.');
}

// Only compare. New records and edits in Indonesia are never copied back or
// replaced. Report counts and collection names without showing personal data.
async function compare(source, destination) {
  const read = async (db) => snapshot(db, await schema(db), false);
  const [a, b] = await Promise.all([read(source), read(destination)]);
  const names = new Set([...a.records.keys(), ...b.records.keys()]);
  let total = 0;
  for (const name of names) {
    const old = a.records.get(name) || new Map();
    const live = b.records.get(name) || new Map();
    const usOnly = [...old.keys()].filter((id) => !live.has(id)).length;
    const indonesiaOnly = [...live.keys()].filter((id) => !old.has(id)).length;
    const different = [...old].filter(
      ([id, row]) => live.has(id) && live.get(id).digest !== row.digest,
    ).length;
    total += usOnly;
    if (
      usOnly ||
      indonesiaOnly ||
      different ||
      !a.records.has(name) ||
      !b.records.has(name)
    ) {
      console.log(name, { usOnly, indonesiaOnly, different });
    }
  }
  console.log(
    'Collections compared:',
    names.size,
    'Remaining US-only documents:',
    total,
  );
}

async function main() {
  const args = process.argv.slice(2);
  check(
    !args.length || (args.length === 1 && args[0] === '--apply'),
    'Usage: node scripts/recover-atlas-contacts.cjs [--apply]',
  );
  const env = parseEnv(readFileSync('.env', 'utf8'));
  const dest = new URL(env.MONGODB_URI);
  check(
    dest.protocol === 'mongodb+srv:' &&
      hash(dest.hostname) === destinationHostHash &&
      (env.DB_NAME || database) === database,
    'Expected the live Indonesia .env file.',
  );
  const options = {
    maxPoolSize: 2,
    serverSelectionTimeoutMS: 12000,
    socketTimeoutMS: 30000,
    readPreference: 'primary',
  };
  const live = new mongo.MongoClient(env.MONGODB_URI, options);
  let old;
  try {
    const info = await live.db('admin').command({ hello: 1 });
    check(
      info.tags?.region === 'ASIA_SOUTHEAST_2' && info.hosts?.length,
      'Unexpected destination region.',
    );
    const port = Number(env.PORT || 4000);
    await health('http://127.0.0.1:' + port + '/api/v1', info, 3);
    const uri = await promptUri(
      'Paste the OLD US Atlas URI, then press Enter. Input is hidden.',
    );
    const origin = new URL(uri);
    check(
      origin.protocol === 'mongodb+srv:' &&
        origin.hostname.endsWith('.mongodb.net') &&
        origin.hostname !== dest.hostname &&
        origin.username &&
        origin.password,
      'Expected a different Atlas source cluster.',
    );
    old = new mongo.MongoClient(uri, options);
    const us = await old.db('admin').command({ hello: 1 });
    check(
      us.tags?.region === 'US_EAST_1' &&
        us.setName &&
        us.setName !== info.setName,
      'Unexpected source region or replica set.',
    );
    await recover(
      old.db(database),
      live.db(database),
      args.includes('--apply'),
    );
    await compare(old.db(database), live.db(database));
  } finally {
    await Promise.all([live.close(), old?.close()]);
  }
}

if (require.main === module)
  main().catch((error) => {
    console.error(
      error instanceof CopyError
        ? error.message
        : ['Stopped', error.name, error.code].filter(Boolean).join(' '),
    );
    process.exitCode = 1;
  });
module.exports = { recover, compare };
