// The mail flow. Every step is an event in the brain; nothing is updated in place.
//
//   draft()   -> mail.drafted        (gate: auto, click or owner)
//   approve() -> mail.approved       (a person's click; owner-gated drafts need an owner)
//   discard() -> mail.discarded
//   send()    -> mail.sent | mail.send_failed   (refused unless allowed)
//
// The transport is passed in: Resend in production, a fake in tests.

import { randomUUID } from 'node:crypto';
import { append, unseal } from '@hindsight/brain';
import { decide } from './policy.js';
import { compose } from './compose.js';

export { decide, ownerReasons, GROUPS, TYPES } from './policy.js';
export { compose, caseFromSubject, subjectWithCase } from './compose.js';

/** ctx: { db, master, config: { domain, brand, footer, owners: [actor ids] } } */

export async function openCase(ctx, { group, refs = {}, actor }) {
  const { rows } = await ctx.db.query("select 'HS-' || nextval('mail.case_number') as ref");
  const caseRef = rows[0].ref;
  await append(ctx.db, { source: 'brain', kind: 'case.opened', actor, refs: { ...refs, case: caseRef, group } });
  return caseRef;
}

export async function draft(ctx, d) {
  const decision = decide(d);
  const id = randomUUID();
  const refs = { ...(d.refs || {}), draft: id, group: decision.group, ...(d.caseRef ? { case: d.caseRef } : {}) };
  await append(ctx.db, {
    source: d.source || 'brain', kind: 'mail.drafted', actor: d.actor, refs,
    body: { type: d.type, gate: decision.gate, reasons: decision.reasons },
    personal: { subject: d.contact || `draft:${id}`, data: { to: d.to, cc: d.cc || [], subject: d.subject, text: d.text, attachments: d.attachments || [] } },
  }, { master: ctx.master });
  return { id, ...decision };
}

async function history(ctx, id) {
  const { rows } = await ctx.db.query(
    "select kind, actor, refs, body, sealed from brain.events where refs->>'draft' = $1 and kind like 'mail.%' order by seq",
    [id],
  );
  if (!rows.length) throw new Error(`no draft ${id}`);
  return rows;
}

function stateOf(rows) {
  const drafted = rows.find((r) => r.kind === 'mail.drafted');
  const last = rows[rows.length - 1];
  return {
    drafted,
    gate: drafted.body.gate,
    approved: rows.some((r) => r.kind === 'mail.approved'),
    done: ['mail.sent', 'mail.discarded'].includes(last.kind),
    last: last.kind,
  };
}

export async function approve(ctx, id, actor) {
  if (!actor) throw new Error('approval needs the person who clicked');
  const s = stateOf(await history(ctx, id));
  if (s.done) throw new Error(`draft ${id} is already ${s.last.replace('mail.', '')}`);
  const refs = { ...s.drafted.refs };
  if (s.gate === 'owner' && !(ctx.config.owners || []).includes(actor)) {
    await append(ctx.db, { source: 'chat', kind: 'mail.approval_refused', actor, refs, body: { reasons: s.drafted.body.reasons } });
    throw new Error('only the owner may approve prices, dates or credit');
  }
  await append(ctx.db, { source: 'chat', kind: 'mail.approved', actor, refs });
  return true;
}

export async function discard(ctx, id, actor) {
  const s = stateOf(await history(ctx, id));
  if (s.done) throw new Error(`draft ${id} is already ${s.last.replace('mail.', '')}`);
  await append(ctx.db, { source: 'chat', kind: 'mail.discarded', actor, refs: { ...s.drafted.refs } });
}

export async function send(ctx, id, transport) {
  const rows = await history(ctx, id);
  const s = stateOf(rows);
  if (s.done) throw new Error(`draft ${id} is already ${s.last.replace('mail.', '')}`);
  if (s.gate !== 'auto' && !s.approved) throw new Error('not approved: a person must click Send first');
  const content = await unseal(ctx.db, ctx.master, s.drafted.sealed);
  if (!content) throw new Error('draft content was forgotten');
  const refs = { ...s.drafted.refs };
  const message = compose(ctx.config, { ...content, group: refs.group, caseRef: refs.case });
  try {
    const res = await transport(message, { idempotencyKey: id });
    await append(ctx.db, { source: 'resend', kind: 'mail.sent', actor: s.gate === 'auto' ? 'auto' : 'person', refs, body: { provider_id: res.id || null } });
    return res;
  } catch (err) {
    await append(ctx.db, { source: 'resend', kind: 'mail.send_failed', refs, body: { error: String(err.message || err).slice(0, 300) } });
    throw err;
  }
}

/** Resend transport. fetchImpl is injectable for tests. */
export function resendTransport(apiKey, fetchImpl = fetch) {
  if (!apiKey) throw new Error('no Resend key');
  return async (message, { idempotencyKey }) => {
    const r = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(message),
    });
    const out = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`Resend ${r.status}: ${out.message || 'error'}`);
    return out;
  };
}
