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
  } else if (cmd === 'archive-v0') {
    // One-time repair (5 Dec 2026). Two events written at the same moment took
    // row numbers before the writer lock, and the chain forked. Nothing is deleted:
    // the first table is renamed to brain.events_v0 and closed, a fixed chain starts
    // in a new brain.events, and every old entry is copied into it, marked v0_seq.
    await client.query('begin');
    const facts = (await client.query('select count(*)::int n from brain.facts')).rows[0].n;
    if (facts) throw new Error('brain.facts is not empty; this repair only runs before any facts exist');
    if ((await client.query("select 1 from pg_tables where schemaname = 'brain' and tablename = 'events_v0'")).rowCount) throw new Error('already archived');
    await client.query('drop view if exists mail.log, mail.drafts, brain.current_facts');
    await client.query('drop table brain.facts');
    await client.query('alter table brain.events rename to events_v0');
    await client.query('alter sequence brain.events_seq_seq rename to events_v0_seq_seq');
    await client.query(`do $$ declare r record; begin
      for r in select indexname from pg_indexes where schemaname = 'brain' and tablename = 'events_v0' and indexname like 'events\\_%' loop
        execute format('alter index brain.%I rename to %I', r.indexname, 'events_v0_' || substr(r.indexname, 8));
      end loop; end $$`);
    await client.query('drop trigger events_seal on brain.events_v0');
    await client.query('drop trigger events_project_fact on brain.events_v0');
    await client.query('create trigger events_v0_closed before insert on brain.events_v0 for each statement execute function brain.refuse_change()');
    await client.query("do $$ begin if exists (select 1 from pg_roles where rolname = 'brain_writer') then revoke insert on brain.events_v0 from brain_writer; end if; end $$");
    await migrate(client);
    const copied = await client.query(`insert into brain.events (id, occurred_at, company, source, kind, actor, refs, body, sealed, source_key)
      select id, occurred_at, company, source, kind, actor, refs || jsonb_build_object('v0_seq', seq), body, sealed, coalesce(source_key, 'v0:' || id)
      from brain.events_v0 order by seq`);
    await client.query(`insert into brain.events (source, kind, actor, body) values ('brain', 'brain.chain_restarted', 'claude',
      jsonb_build_object('reason', 'two writes at the same moment forked the first chain; row numbers are now taken inside the writer lock and a fork is refused by the database',
                         'archived_table', 'brain.events_v0', 'copied', $1::int))`, [copied.rowCount]);
    await client.query('commit');
    console.log(`archived; ${copied.rowCount} entries copied into the new chain`);
    console.log(JSON.stringify(await verify(client)));
  } else if (cmd === 'verify') {
    console.log(JSON.stringify(await verify(client)));
  } else {
    console.error('usage: node scripts/db.mjs roles|migrate|verify');
    process.exitCode = 1;
  }
} finally {
  await client.end();
}
