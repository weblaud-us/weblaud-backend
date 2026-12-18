// Run by the VPS operator. No credentials in argv, command output or shell history.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { parseEnv, isDeepStrictEqual } = require('node:util');
const { setTimeout: sleep } = require('node:timers/promises');
const { randomUUID } = require('node:crypto');
const { mongo } = require('mongoose');
const {
  copyDatabase,
  promptUri,
  inspect,
  CopyError,
  check,
} = require('./copy-atlas.cjs');

const app = 'weblaund-backend';
const database = 'weblaud';

// Package the two scripts directly from the checkout. Only the public hostname
// is included. The operator enters the password on the VPS, after the paste.
function printCommand(host) {
  check(
    /^[a-z0-9.-]+\.mongodb\.net$/.test(host),
    'Expected an Atlas hostname.',
  );
  const files = ['copy-atlas.cjs', 'switch-atlas.cjs'];
  console.log('(');
  console.log('set -eu');
  console.log('cd /var/www/weblaud/backend');
  console.log('umask 077');
  console.log('folder=$(mktemp -d ./.atlas-switch.XXXXXXXX)');
  console.log(
    'trap \'rm -f -- "$folder/copy-atlas.cjs" "$folder/switch-atlas.cjs"; rmdir -- "$folder"\' EXIT',
  );
  for (const file of files) {
    console.log('cat > "$folder/' + file + "\" <<'WEBLAUD_NODE_SOURCE'");
    console.log(
      fs
        .readFileSync(path.join(__dirname, file), 'utf8')
        .replaceAll('\r\n', '\n'),
    );
    console.log('WEBLAUD_NODE_SOURCE');
  }
  console.log(
    'node "$folder/switch-atlas.cjs" --switch ' + host + ' </dev/tty',
  );
  console.log(')');
}

function replacement(text, uri) {
  check(
    !/[\r\n"\\\s#]/.test(uri),
    'Use a URL-encoded Atlas connection string.',
  );
  const key = /^[ \t]*(?:export[ \t]+)?MONGODB_URI[ \t]*=[^\r\n]*/gm;
  check(
    text.match(key)?.length === 1,
    'Expected one MONGODB_URI line in .env.',
  );
  const updated = text.replace(key, () => 'MONGODB_URI="' + uri + '"');
  check(
    isDeepStrictEqual(parseEnv(updated), {
      ...parseEnv(text),
      MONGODB_URI: uri,
    }),
    'Could not update just the MongoDB URI.',
  );
  return updated;
}

function pm2(...args) {
  return execFileSync('pm2', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 8 * 1024 * 1024,
    timeout: 30000,
  });
}

function checkProcess(run, cwd) {
  const apps = JSON.parse(run('jlist')).filter((item) => item.name === app);
  check(apps.length === 1, 'Expected one running backend in PM2.');
  const cfg = apps[0].pm2_env;
  check(
    cfg.status === 'online' && cfg.pm_cwd === cwd,
    'PM2 directory or status differs. No switch.',
  );
  for (const vars of [cfg, cfg.env || {}]) {
    check(
      !vars.MONGODB_URI &&
        (!vars.ENV_FILE || vars.ENV_FILE === '.env') &&
        (!vars.DB_NAME || vars.DB_NAME === database),
      'PM2 overrides the database settings. Resolve that override first.',
    );
  }
}

async function health(base, server, attempts) {
  const hosts = new Set(
    [...server.hosts, server.me]
      .filter(Boolean)
      .map((v) => v.split(':')[0].toLowerCase()),
  );
  for (let i = 0; i < attempts; i++) {
    try {
      const opts = { signal: AbortSignal.timeout(4000), redirect: 'error' };
      const res = await fetch(base + '/health', opts);
      const body = await res.json();
      // AppController embeds DatabaseService.health(), which itself contains
      // a database object. Also accept a direct DatabaseService response.
      const result = (body.data ?? body).database;
      const db = result?.database ?? result;
      if (
        res.ok &&
        db?.readyState === 1 &&
        db.name === database &&
        typeof db.host === 'string' &&
        hosts.has(db.host.toLowerCase())
      ) {
        const started = performance.now();
        const read = await fetch(base + '/contact-info', {
          signal: AbortSignal.timeout(4000),
          redirect: 'error',
        });
        await read.arrayBuffer();
        if (read.ok) {
          console.log(
            'Verified API database host and contact-info read in ms',
            Math.round(performance.now() - started),
          );
          return;
        }
      }
    } catch {
      /* The API may still be starting. */
    }
    if (i + 1 < attempts) await sleep(1000);
  }
  throw new CopyError(
    'Could not confirm the expected database through the running API.',
  );
}

async function switchBackend({
  cwd,
  original,
  updated,
  sync,
  ready,
  run = pm2,
}) {
  const file = path.join(cwd, '.env');
  const backup =
    file + '.before-atlas-' + new Date().toISOString().replace(/[:.]/g, '-');
  const staged = file + '.switch-' + randomUUID();
  const lock = path.join(cwd, '.env.atlas-switch.lock');
  const unchanged = () =>
    check(
      fs.readFileSync(file, 'utf8') === original,
      'The .env file changed during preflight.',
    );
  checkProcess(run, cwd);
  await ready(false);
  await sync(false);
  unchanged();
  checkProcess(run, cwd);
  fs.writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 });
  let stopping = false;
  let switched = false;
  let stagedCreated = false;
  const defer = () =>
    console.log('Finishing database checks and PM2 restart before exiting.');
  try {
    unchanged();
    fs.writeFileSync(backup, original, { flag: 'wx', mode: 0o600 });
    fs.writeFileSync(staged, updated, { flag: 'wx', mode: 0o600 });
    stagedCreated = true;
    console.log('Private environment backup', path.basename(backup));
    for (const signal of ['SIGINT', 'SIGHUP', 'SIGTERM'])
      process.on(signal, defer);
    console.log('Pausing the API for the final copy and verification.');
    stopping = true;
    run('stop', app);
    await sync(true);
    unchanged();
    fs.renameSync(staged, file);
    switched = true;
    run('restart', app);
    await ready(true);
    console.log(
      'SUCCESS. The running API is connected to the verified Indonesia database.',
    );
  } catch (err) {
    if (stopping && !switched) {
      console.error(
        'Switch cancelled before changing .env. Restarting the original API.',
      );
      run('restart', app);
      await ready(false);
      console.log('Original API verified.');
    } else if (switched) {
      console.error(
        'New .env installed but API verification failed. Check PM2 and reconcile any new writes before rolling back.',
      );
    }
    throw err;
  } finally {
    for (const signal of ['SIGINT', 'SIGHUP', 'SIGTERM'])
      process.off(signal, defer);
    if (stagedCreated && !switched && fs.existsSync(staged))
      fs.unlinkSync(staged);
    fs.unlinkSync(lock);
  }
}

async function main() {
  const [mode, host, ...args] = process.argv.slice(2);
  check(
    typeof host === 'string' &&
      /^[a-z0-9.-]+\.mongodb\.net$/.test(host) &&
      !args.length,
    'Provide the destination Atlas hostname only.',
  );
  if (mode === '--print-vps-command') return printCommand(host);
  check(mode === '--switch', 'Choose --print-vps-command or --switch.');
  const cwd = process.cwd();
  check(
    fs.lstatSync('.env').isFile(),
    'Expected a regular .env file in the backend directory.',
  );
  checkProcess(pm2, cwd);
  const original = fs.readFileSync('.env', 'utf8');
  const config = parseEnv(original);
  const old = new URL(config.MONGODB_URI);
  const port = Number(config.PORT || '3000');
  check(
    Number.isInteger(port) && port > 0 && port <= 65535,
    'Invalid API port.',
  );
  const base = 'http://127.0.0.1:' + port + '/api/v1';
  check(
    (config.DB_NAME || database) === database &&
      old.protocol === 'mongodb+srv:' &&
      old.hostname.endsWith('.mongodb.net') &&
      old.hostname !== host,
    'Source database does not match or has already switched.',
  );
  const uri = await promptUri();
  const dest = new URL(uri);
  check(
    dest.protocol === 'mongodb+srv:' &&
      dest.hostname === host &&
      ['', '/', '/' + database].includes(dest.pathname) &&
      dest.username &&
      dest.password,
    'Check the destination hostname, username, password and database name.',
  );
  const updated = replacement(original, uri);
  const opts = {
    serverSelectionTimeoutMS: 12000,
    connectTimeoutMS: 8000,
    socketTimeoutMS: 30000,
    maxPoolSize: 4,
    readPreference: 'primary',
  };
  const src = new mongo.MongoClient(config.MONGODB_URI, opts);
  const dst = new mongo.MongoClient(uri, opts);
  try {
    const [a, b] = await Promise.all([
      inspect(src, 'Current'),
      inspect(dst, 'Indonesia'),
    ]);
    check(
      a.setName &&
        b.setName &&
        a.setName !== b.setName &&
        a.hosts?.length &&
        b.hosts?.length,
      'Expected two distinct replica sets.',
    );
    check(
      (!a.tags?.region || a.tags.region === 'US_EAST_1') &&
        (!b.tags?.region || b.tags.region === 'ASIA_SOUTHEAST_2'),
      'Unexpected cluster region.',
    );
    await switchBackend({
      cwd,
      original,
      updated,
      sync: (apply) => copyDatabase(src.db(database), dst.db(database), apply),
      ready: (switched) => health(base, switched ? b : a, switched ? 45 : 12),
    });
  } finally {
    await Promise.all([src.close(), dst.close()]);
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(
      error instanceof CopyError
        ? error.message
        : ['Stopped', error.name, error.code].filter(Boolean).join(' '),
    );
    process.exitCode = 1;
  });
}
module.exports = { replacement, switchBackend, health };
