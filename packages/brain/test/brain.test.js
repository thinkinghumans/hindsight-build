import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { migrate, append, verify, unseal, forget, assertFact, currentFacts, eventsFor } from '../src/index.js';

async function freshDb() {
  const db = new PGlite();
  await migrate(db);
  return db;
}
const master = randomBytes(32);

test('events chain together and verify', async () => {
  const db = await freshDb();
  const a = await append(db, { source: 'site', kind: 'mail.received', refs: { group: 'orders' }, body: { subject: 'Canisters' } });
  const b = await append(db, { source: 'person', kind: 'note.added', body: { text: 'Called back' } });
  assert.equal(Number(b.seq), Number(a.seq) + 1);
  const v = await verify(db);
  assert.equal(v.ok, true);
  assert.equal(v.head.chain_hash, b.chain_hash);
});

test('update, delete and truncate are refused', async () => {
  const db = await freshDb();
  await append(db, { source: 'site', kind: 'mail.received', body: { n: 1 } });
  await assert.rejects(db.query("update brain.events set body = '{}'"), /append-only/);
  await assert.rejects(db.query('delete from brain.events'), /append-only/);
  await assert.rejects(db.query('truncate brain.events cascade'), /append-only/);
  await assert.rejects(db.query('truncate brain.facts'), /append-only/);
});

test('a client cannot set its own hashes or recorded time', async () => {
  const db = await freshDb();
  await db.query(
    `insert into brain.events (source, kind, recorded_at, content_hash, prev_hash, chain_hash)
     values ('x', 'test.forged', '2000-01-01', 'a', 'b', 'c')`,
  );
  const { rows } = await db.query('select recorded_at, prev_hash from brain.events');
  assert.notEqual(new Date(rows[0].recorded_at).getUTCFullYear(), 2000);
  assert.equal(rows[0].prev_hash, '0'.repeat(64));
  assert.equal((await verify(db)).ok, true);
});

test('tampering by someone who bypasses the triggers is caught', async () => {
  const db = await freshDb();
  await append(db, { source: 'site', kind: 'mail.received', body: { amount: 100 } });
  await append(db, { source: 'site', kind: 'mail.received', body: { amount: 200 } });
  // Simulate a database owner editing history behind the rules.
  await db.exec(`alter table brain.events disable trigger events_no_update;
                 update brain.events set body = '{"amount": 999}' where seq = 1;
                 alter table brain.events enable trigger events_no_update;`);
  const v = await verify(db);
  assert.equal(v.ok, false);
  assert.equal(Number(v.seq), 1);
  assert.match(v.problem, /content changed/);
});

test('facts are never edited; a newer fact supersedes the old one', async () => {
  const db = await freshDb();
  const src = await append(db, { source: 'gmail', kind: 'mail.received', body: {} });
  const f1 = await assertFact(db, { subject: 'customer:odoo:7', predicate: 'payment_terms', value: 'on shipment', sourceIds: [src.id], actor: 'brain' });
  await assertFact(db, { subject: 'customer:odoo:7', predicate: 'payment_terms', value: 'card', supersedes: f1.id, actor: 'owner' });
  const now = await currentFacts(db, 'customer:odoo:7');
  assert.equal(now.length, 1);
  assert.equal(now[0].value, 'card');
  await assert.rejects(db.query("update brain.facts set value = '\"x\"'"), /append-only/);
  const all = await db.query('select count(*)::int as n from brain.facts');
  assert.equal(all.rows[0].n, 2);
  assert.equal((await verify(db)).ok, true);
});

test('personal data is encrypted, readable, and can be forgotten without breaking the chain', async () => {
  const db = await freshDb();
  const e = await append(db, {
    source: 'gmail', kind: 'mail.received', refs: { contact: 'contact:1' },
    personal: { subject: 'contact:1', data: { from: 'person@example.com', text: 'Please call me' } },
  }, { master });
  const row = (await db.query('select sealed::text as s from brain.events where id = $1', [e.id])).rows[0];
  assert.ok(!row.s.includes('example.com'));
  const sealed = (await db.query('select sealed from brain.events where id = $1', [e.id])).rows[0].sealed;
  assert.equal((await unseal(db, master, sealed)).text, 'Please call me');

  await forget(db, 'contact:1', { actor: 'owner', reason: 'erasure request' });
  assert.equal(await unseal(db, master, sealed), null);
  assert.equal((await verify(db)).ok, true);
  await assert.rejects(append(db, { source: 'gmail', kind: 'mail.received', personal: { subject: 'contact:1', data: {} } }, { master }), /forgotten/);
  await assert.rejects(db.query("update brain.subject_keys set wrapped_key = 'x'"), /already forgotten/);
  await assert.rejects(db.query('delete from brain.subject_keys'), /shredded, not deleted/);
});

test('events can be found by their links', async () => {
  const db = await freshDb();
  await append(db, { source: 'odoo', kind: 'order.confirmed', refs: { order: 'S00012', customer: 'customer:odoo:7' } });
  await append(db, { source: 'resend', kind: 'mail.sent', refs: { order: 'S00012', case: 'HS-1001' } });
  await append(db, { source: 'resend', kind: 'mail.sent', refs: { order: 'S00013' } });
  const rows = await eventsFor(db, { order: 'S00012' });
  assert.deepEqual(rows.map((r) => r.kind), ['order.confirmed', 'mail.sent']);
});

test('an item imported twice is stored once, with its original date', async () => {
  const db = await freshDb();
  const ev = { source: 'import', kind: 'chat.message', occurredAt: '2025-03-04T10:00:00Z', sourceKey: 'gchat:spaces/A/messages/1', body: { space: 'orders' } };
  const a = await append(db, ev);
  const b = await append(db, ev);
  assert.equal(b.duplicate, true);
  assert.equal(b.id, a.id);
  const { rows } = await db.query('select count(*)::int as n, min(occurred_at) as t from brain.events');
  assert.equal(rows[0].n, 1);
  assert.equal(new Date(rows[0].t).toISOString(), '2025-03-04T10:00:00.000Z');
  assert.equal((await verify(db)).ok, true);
});

test('one brain for the group: each event belongs to a company, and the company is part of the hash', async () => {
  const db = await freshDb();
  await append(db, { source: 'gmail', kind: 'mail.received', body: { n: 1 } });
  await append(db, { company: 'thinkinghumans', source: 'chat', kind: 'chat.message', body: { n: 2 } });
  const { rows } = await db.query('select company from brain.events order by seq');
  assert.deepEqual(rows.map((r) => r.company), ['hindsight', 'thinkinghumans']);
  await assert.rejects(append(db, { company: 'Bad Name', source: 'x', kind: 'x.y' }), /company_format/);
  await db.exec(`alter table brain.events disable trigger events_no_update;
                 update brain.events set company = 'lorin' where seq = 2;
                 alter table brain.events enable trigger events_no_update;`);
  assert.equal((await verify(db)).ok, false);
});

test('the database refuses a second entry after the same entry (no forks)', async () => {
  const db = await freshDb();
  await append(db, { source: 'site', kind: 'mail.received', body: { n: 1 } });
  const first = (await db.query('select prev_hash from brain.events where seq = 1')).rows[0].prev_hash;
  // Someone with owner rights writes a row by hand, pointing at the same entry.
  await db.exec('alter table brain.events disable trigger events_seal;');
  await assert.rejects(
    db.query("insert into brain.events (seq, source, kind, prev_hash) values (99, 'x', 'test.fork', $1)", [first]),
    /unique|duplicate/i,
  );
});
