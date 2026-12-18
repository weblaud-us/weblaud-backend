// Run on the API host. No Nest bootstrap, application documents or writes.
const os = require('node:os');
const { existsSync } = require('node:fs');
const { performance } = require('node:perf_hooks');
const { mongo } = require('mongoose');

const gib = (bytes) => Math.round((bytes / 1024 ** 3) * 100) / 100;
const round = (value) => Math.round(value * 10) / 10;

async function main() {
  console.log({
    platform: process.platform,
    node: process.version,
    availableCPUs: os.availableParallelism(),
    hostRamGiB: gib(os.totalmem()),
    hostFreeRamGiB: gib(os.freemem()),
    ...(process.platform !== 'win32' && {
      loadAverage: os.loadavg().map(round),
    }),
  });
  const file = process.env.ENV_FILE || '.env';
  if (!process.env.MONGODB_URI && existsSync(file)) process.loadEnvFile(file);
  if (!process.env.MONGODB_URI) {
    console.error(
      'Set MONGODB_URI or run from the backend directory with its .env file.',
    );
    process.exitCode = 1;
    return;
  }

  const client = new mongo.MongoClient(process.env.MONGODB_URI, {
    maxPoolSize: 1,
    serverSelectionTimeoutMS: 5000,
    connectTimeoutMS: 5000,
    socketTimeoutMS: 5000,
  });
  try {
    const db = client.db(process.env.DB_NAME || 'weblaud');
    const start = performance.now();
    await client.connect();
    await db.command({ ping: 1 });
    const connectAndFirstPingMs = round(performance.now() - start);
    const samples = [];
    for (let i = 0; i < 10; i++) {
      const before = performance.now();
      await db.command({ ping: 1 });
      samples.push(performance.now() - before);
    }
    samples.sort((a, b) => a - b);
    console.log({
      connectAndFirstPingMs,
      warmPingMedianMs: round((samples[4] + samples[5]) / 2),
      warmPingMaxMs: round(samples.at(-1)),
    });
  } finally {
    await client.close();
  }
}

main().catch(() => {
  // Driver errors can contain connection details. Keep output safe to share.
  console.error(
    'Could not measure MongoDB latency. Check the URI, DNS, credentials and network access.',
  );
  process.exitCode = 1;
});
