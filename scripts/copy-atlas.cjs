// Run from backend/ with Node 22+. Pass only a hostname on the command line.
// node scripts/copy-atlas.cjs <destination-host> [--apply]
// Reads the app DB named in ENV_FILE (default .env). Never boots Nest or seeds data.
const { mongo } = require('mongoose');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { parseEnv, isDeepStrictEqual } = require('node:util');
const { createInterface } = require('node:readline/promises');
const { Writable } = require('node:stream');

class CopyError extends Error {}
const check = (ok, message) => {
  if (!ok) throw new CopyError(message);
};
const hash = (raw) => createHash('sha256').update(raw).digest('hex');
const idOf = (doc) => hash(mongo.BSON.serialize({ _id: doc._id }));

// The app has ordinary collections, with no views, validators or time series.
// Fail before writing if the source or destination needs a different procedure.
async function schema(db) {
  const collections = await db.listCollections().toArray();
  const result = new Map();
  for (const { name, type, options } of collections) {
    check(
      type === 'collection' &&
        !name.startsWith('system.') &&
        !Object.keys(options || {}).length,
      'Unsupported collection settings.',
    );
  }
  const queue = collections.slice();
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (queue.length) {
        const { name } = queue.pop();
        const indexes = await db.collection(name).indexes();
        result.set(
          name,
          new Map(
            indexes.map(({ v, ns, background, ...index }) => {
              if (index.collation) delete index.collation.version;
              return [index.name, index];
            }),
          ),
        );
      }
    }),
  );
  return result;
}

function sameIndex(a, b) {
  return (
    a &&
    b &&
    isDeepStrictEqual(a, b) &&
    isDeepStrictEqual(Object.entries(a.key), Object.entries(b.key))
  );
}

// A single point in time across all collections, even if the app is live.
// This small app database fits in memory. No dump or secret is written to disk.
async function snapshot(db, definitions, keepDocs) {
  const session = db.client.startSession({ snapshot: true });
  const records = new Map();
  let bytes = 0;
  try {
    for (const name of [...definitions.keys()].sort()) {
      const rows = new Map();
      const cursor = db
        .collection(name)
        .find({}, { session, raw: true, batchSize: 500 });
      for await (const raw of cursor) {
        const doc = mongo.BSON.deserialize(raw, {
          promoteValues: false,
          bsonRegExp: true,
        });
        check(
          raw.equals(mongo.BSON.serialize(doc)),
          'BSON cannot be copied losslessly.',
        );
        const key = idOf(doc);
        check(!rows.has(key), 'Duplicate source identifier.');
        rows.set(key, { digest: hash(raw), doc: keepDocs ? doc : undefined });
        bytes += raw.length;
      }
      records.set(name, rows);
    }
    const stamp = session.snapshotTime;
    return {
      records,
      definitions,
      bytes,
      time: stamp
        ? new Date(stamp.getHighBitsUnsigned() * 1000).toISOString()
        : undefined,
    };
  } finally {
    await session.endSession();
  }
}

function stats(state) {
  const count = (map) =>
    [...map.values()].reduce((s, entries) => s + entries.size, 0);
  return {
    collections: state.definitions.size,
    documents: count(state.records),
    indexes: count(state.definitions),
    bytes: state.bytes,
    snapshot: state.time,
  };
}

// Resume only if everything already present is an exact subset of the source.
// A different document, index or extra collection is never implicitly replaced.
function checkSubset(smaller, larger) {
  for (const [name, indexes] of smaller.definitions) {
    const other = larger.definitions.get(name);
    check(other, 'Unexpected collection. No records will be removed.');
    for (const [key, index] of indexes) {
      check(sameIndex(index, other.get(key)), 'Conflicting index definition.');
    }
    for (const [key, row] of smaller.records.get(name)) {
      check(
        larger.records.get(name).get(key)?.digest === row.digest,
        'Missing or different document. No records will be overwritten.',
      );
    }
  }
}

async function copyDatabase(source, destination, apply) {
  const [srcSchema, dstSchema] = await Promise.all([
    schema(source),
    schema(destination),
  ]);
  check(srcSchema.size, 'Source has no collections.');
  const [src, dst] = await Promise.all([
    snapshot(source, srcSchema, true),
    snapshot(destination, dstSchema, false),
  ]);
  console.log('Source', stats(src));
  console.log('Destination before copy', stats(dst));
  checkSubset(dst, src);
  if (!apply) {
    console.log('Dry run complete. Destination is compatible. No writes.');
    return;
  }
  const writeConcern = { w: 'majority' };
  let inserted = 0;
  for (const [name, rows] of src.records) {
    if (!dstSchema.has(name))
      await destination.createCollection(name, { writeConcern });
    const collection = destination.collection(name);
    const missingIndexes = [...srcSchema.get(name).values()].filter(
      (index) => index.name !== '_id_' && !dstSchema.get(name)?.has(index.name),
    );
    if (missingIndexes.length)
      await collection.createIndexes(missingIndexes, { writeConcern });
    const pending = [...rows.entries()].filter(
      ([key]) => !dst.records.get(name)?.has(key),
    );
    for (let i = 0; i < pending.length; i += 250) {
      const batch = pending.slice(i, i + 250).map(([, row]) => row.doc);
      const result = await collection.insertMany(batch, {
        ordered: true,
        writeConcern,
      });
      check(
        result.insertedCount === batch.length,
        'Incomplete destination insert.',
      );
      inserted += result.insertedCount;
    }
  }
  console.log('Inserted documents', inserted);
  const after = await snapshot(destination, await schema(destination), false);
  console.log('Destination after copy', stats(after));
  checkSubset(src, after);
  checkSubset(after, src);
  console.log(
    'Verified all collection names, index definitions, document IDs and BSON digests.',
  );
  const live = await snapshot(source, await schema(source), false);
  try {
    checkSubset(src, live);
    checkSubset(live, src);
  } catch {
    throw new CopyError(
      'The snapshot was verified, but the source changed during the copy.',
    );
  }
  console.log('Source still matches at', live.time);
  return { ...stats(after), inserted };
}

async function promptUri(
  message = 'Ready for hidden destination input. Paste the new Atlas URI and press Enter.',
) {
  check(process.stdin.isTTY, 'Use an interactive terminal for the Atlas URI.');
  const rl = createInterface({
    input: process.stdin,
    terminal: true,
    historySize: 0,
    output: new Writable({
      write(_chunk, _encoding, done) {
        done();
      },
    }),
  });
  try {
    console.log(message);
    return (await rl.question('')).trim();
  } finally {
    rl.close();
  }
}

async function inspect(client, label) {
  await client.connect();
  const admin = client.db('admin');
  const h = await admin.command({ hello: 1 });
  const samples = [];
  for (let i = 0; i < 10; i++) {
    const start = performance.now();
    await admin.command({ ping: 1 });
    samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b);
  console.log(label, {
    provider: h.tags?.provider,
    region: h.tags?.region,
    medianPingMs: Number(((samples[4] + samples[5]) / 2).toFixed(1)),
  });
  return h;
}

async function main() {
  const [host, action, ...extra] = process.argv.slice(2);
  check(
    host &&
      host.endsWith('.mongodb.net') &&
      !extra.length &&
      (!action || action === '--apply'),
    'Usage: node scripts/copy-atlas.cjs <destination-host> [--apply]',
  );
  const env = parseEnv(readFileSync(process.env.ENV_FILE || '.env', 'utf8'));
  const db = env.DB_NAME || 'weblaud';
  const uri = await promptUri();
  const from = new URL(env.MONGODB_URI);
  const to = new URL(uri);
  check(
    from.protocol === 'mongodb+srv:' &&
      to.protocol === 'mongodb+srv:' &&
      from.hostname.endsWith('.mongodb.net') &&
      to.hostname === host &&
      from.hostname !== to.hostname,
    'Invalid or identical Atlas hosts.',
  );
  check(
    !['admin', 'config', 'local'].includes(db) &&
      (!to.pathname.slice(1) || to.pathname.slice(1) === db),
    'Unexpected database name.',
  );
  const opts = {
    serverSelectionTimeoutMS: 20000,
    connectTimeoutMS: 10000,
    socketTimeoutMS: 45000,
    maxPoolSize: 4,
    family: 4,
    readPreference: 'primary',
  };
  const source = new mongo.MongoClient(env.MONGODB_URI, opts);
  const destination = new mongo.MongoClient(uri, opts);
  try {
    const [a, b] = await Promise.all([
      inspect(source, 'Source'),
      inspect(destination, 'Destination'),
    ]);
    check(
      a.setName && b.setName && a.setName !== b.setName,
      'Expected two distinct replica sets.',
    );
    console.log('Application database', db);
    await copyDatabase(source.db(db), destination.db(db), action === '--apply');
  } finally {
    await Promise.all([source.close(), destination.close()]);
  }
}

if (require.main === module) {
  main().catch((error) => {
    // Driver errors can include full addresses, credentials or duplicate key values.
    const reason =
      error.reason?.servers &&
      [...error.reason.servers.values()]
        .map((s) => s.error?.cause?.code || s.error?.code || s.error?.name)
        .filter(Boolean);
    console.error(
      error instanceof CopyError
        ? error.message
        : ['Copy stopped', error.name, error.code, ...(reason || [])]
            .filter(Boolean)
            .join(' '),
    );
    process.exitCode = 1;
  });
}
module.exports = {
  copyDatabase,
  promptUri,
  inspect,
  CopyError,
  check,
  schema,
  snapshot,
};
