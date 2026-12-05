// Hindsight brain: append-only memory.
//
// db is anything with query(text, params) -> { rows } (PGlite, node-postgres,
// Neon's Pool). Multi-statement migrations use db.exec when it exists.

import { readFile, readdir } from 'node:fs/promises';
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';

const SQL_DIR = new URL('../sql/', import.meta.url);

export async function migrate(db) {
  const files = (await readdir(SQL_DIR)).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    const text = await readFile(new URL(f, SQL_DIR), 'utf8');
    await (db.exec ? db.exec(text) : db.query(text));
  }
}

// ---- personal data: one key per subject, wrapped by a master key ----

function aesEncrypt(key, plain) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([c.update(plain), c.final()]);
  return { iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
}

function aesDecrypt(key, box) {
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv, 'base64'));
  d.setAuthTag(Buffer.from(box.tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(box.data, 'base64')), d.final()]);
}

export function masterKeyFrom(base64) {
  const k = Buffer.from(base64 || '', 'base64');
  if (k.length !== 32) throw new Error('master key must be 32 bytes, base64');
  return k;
}

async function subjectKey(db, master, subject, { create }) {
  const { rows } = await db.query('select wrapped_key, shredded_at from brain.subject_keys where subject = $1', [subject]);
  if (rows[0]) {
    if (rows[0].shredded_at) return null;
    return aesDecrypt(master, JSON.parse(rows[0].wrapped_key));
  }
  if (!create) return null;
  const key = randomBytes(32);
  await db.query(
    'insert into brain.subject_keys (subject, wrapped_key) values ($1, $2) on conflict (subject) do nothing',
    [subject, JSON.stringify(aesEncrypt(master, key))],
  );
  return subjectKey(db, master, subject, { create: false });
}

// ---- events ----

const KIND = /^[a-z][a-z_]*(\.[a-z_]+)+$/;

/**
 * Append one event. Never updates anything.
 * personal: { subject, data } is encrypted with that subject's key (needs master).
 */
export async function append(db, ev, { master } = {}) {
  if (!ev || !KIND.test(ev.kind || '')) throw new Error(`bad event kind: ${ev && ev.kind}`);
  if (!ev.source) throw new Error('event needs a source');
  let sealed = null;
  if (ev.personal) {
    if (!master) throw new Error('personal data needs the master key');
    const key = await subjectKey(db, master, ev.personal.subject, { create: true });
    if (!key) throw new Error(`subject ${ev.personal.subject} was forgotten; personal data refused`);
    sealed = { subject: ev.personal.subject, ...aesEncrypt(key, Buffer.from(JSON.stringify(ev.personal.data))) };
  }
  if (ev.sourceKey) {
    const seen = await db.query('select seq, id, recorded_at, chain_hash from brain.events where source_key = $1', [ev.sourceKey]);
    if (seen.rows[0]) return { ...seen.rows[0], duplicate: true };
  }
  const { rows } = await db.query(
    `insert into brain.events (id, occurred_at, source, kind, actor, refs, body, sealed, source_key, company)
     values ($1, coalesce($2::timestamptz, now()), $3, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb, $9, coalesce($10, 'hindsight'))
     on conflict (source_key) do nothing
     returning seq, id, recorded_at, chain_hash`,
    [ev.id || randomUUID(), ev.occurredAt || null, ev.source, ev.kind, ev.actor || null,
      JSON.stringify(ev.refs || {}), JSON.stringify(ev.body || {}), sealed && JSON.stringify(sealed), ev.sourceKey || null, ev.company || null],
  );
  if (!rows[0]) {
    const seen = await db.query('select seq, id, recorded_at, chain_hash from brain.events where source_key = $1', [ev.sourceKey]);
    return { ...seen.rows[0], duplicate: true };
  }
  return rows[0];
}

/** Read the personal part of an event, or null if the subject was forgotten. */
export async function unseal(db, master, sealed) {
  if (!sealed) return null;
  const key = await subjectKey(db, master, sealed.subject, { create: false });
  if (!key) return null;
  return JSON.parse(aesDecrypt(key, sealed).toString('utf8'));
}

/** Forget a person: destroy their key and record that it happened (no personal data in the record). */
export async function forget(db, subject, { actor, reason }) {
  await db.query(
    'update brain.subject_keys set wrapped_key = null, shredded_at = now() where subject = $1 and shredded_at is null',
    [subject],
  );
  return append(db, { source: 'brain', kind: 'subject.forgotten', actor, refs: { subject }, body: { reason: reason || '' } });
}

export async function assertFact(db, { subject, predicate, value, supersedes, sourceIds = [], actor }) {
  if (!subject || !predicate) throw new Error('a fact needs subject and predicate');
  return append(db, {
    source: 'brain', kind: 'fact.asserted', actor,
    refs: { subject },
    body: { subject, predicate, value, supersedes: supersedes || '', source_ids: sourceIds },
  });
}

export async function currentFacts(db, subject) {
  const { rows } = await db.query(
    'select subject, predicate, value, event_id, recorded_at, stated_by from brain.current_facts where subject = $1 order by predicate',
    [subject],
  );
  return rows;
}

/** Returns { ok: true, head } or { ok: false, seq, problem }. */
export async function verify(db) {
  const bad = await db.query('select seq, problem from brain.verify_chain()');
  if (bad.rows.length) return { ok: false, ...bad.rows[0] };
  const head = await db.query('select seq, chain_hash from brain.events order by seq desc limit 1');
  return { ok: true, head: head.rows[0] || null };
}

export async function eventsFor(db, refs) {
  const { rows } = await db.query(
    'select seq, id, recorded_at, source, kind, actor, refs, body from brain.events where refs @> $1::jsonb order by seq',
    [JSON.stringify(refs)],
  );
  return rows;
}
