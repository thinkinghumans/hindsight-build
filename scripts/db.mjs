// Database set-up for the brain. Run through Doppler so no key touches disk:
//   doppler run -p hindsight-build -c prd -- node scripts/db.mjs roles     (once: create writer and reader logins)
//   doppler run -p hindsight-build -c prd -- node scripts/db.mjs migrate   (schema and grants)
//   doppler run -p hindsight-build -c prd -- node scripts/db.mjs verify    (check the hash chain)
// Never prints a password or a connection string.

import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import pg from 'pg';
import { migrate, verify } from '@hindsight/brain';

const ownerUrl = process.env.DATABASE_URL_OWNER;
const project = process.env.DOPPLER_PROJECT;
const config = process.env.DOPPLER_CONFIG;
if (!ownerUrl) { console.error('DATABASE_URL_OWNER is not set (run through doppler run)'); process.exit(1); }

const client = new pg.Client({ connectionString: ownerUrl });
await client.connect();
const cmd = process.argv[2];

function storeSecret(name, value) {
  const r = spawnSync('doppler', ['secrets', 'set', name, '-p', project, '-c', config, '--silent', '--no-interactive'], { input: value, stdio: ['pipe', 'ignore', 'inherit'] });
  if (r.status !== 0) throw new Error(`could not store ${name} in Doppler`);
}

try {
  if (cmd === 'roles') {
    for (const [role, secret] of [['brain_writer', 'DATABASE_URL'], ['brain_reader', 'DATABASE_URL_READER']]) {
      const exists = (await client.query('select 1 from pg_roles where rolname = $1', [role])).rowCount > 0;
      if (exists && !process.argv.includes('--rotate')) { console.log(`${role}: exists (use --rotate for a new password)`); continue; }
      const password = randomBytes(24).toString('base64url');
      const q = exists ? `alter role ${role} with login password '${password}'` : `create role ${role} with login password '${password}' nosuperuser nocreatedb nocreaterole noinherit`;
      await client.query(q);
      const u = new URL(ownerUrl);
      u.username = role; u.password = password;
      storeSecret(secret, u.toString());
      console.log(`${role}: ${exists ? 'password rotated' : 'created'}; ${secret} stored in Doppler ${project}/${config}`);
    }
  } else if (cmd === 'migrate') {
    await migrate(client);
    console.log('schema and grants applied');
  } else if (cmd === 'verify') {
    console.log(JSON.stringify(await verify(client)));
  } else {
    console.error('usage: node scripts/db.mjs roles|migrate|verify');
    process.exitCode = 1;
  }
} finally {
  await client.end();
}
