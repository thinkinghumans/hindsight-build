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
export { buildAudience, listProvider, KINDS } from './audience.js';
export { createCampaign, editCampaign, viewCampaign, previewCampaign, testSend, approveCampaign, sendCampaign, discardCampaign, unsubscribe, render, checkPreview, previewUrl } from './campaign.js';
export { receive, normalize, splitQuoted, isAutoReply, isBounce, groupOf, contactKey, findCase } from './inbound.js';

/** ctx: { db, master, config: { domain, brand, footer, owners: [actor ids] } } */

export async function openCase(ctx, { group, refs = {}, actor }) {
  const { rows } = await ctx.db.query("select 'HS-' || nextval('mail.case_number') as ref");
  const caseRef = rows[0].ref;
  await append(ctx.db, { source: 'brain', kind: 'case.opened', actor, refs: { ...refs, case: caseRef, group } });
  return caseRef;
}

export async function draft(ctx, d) {
  // Emails built by the order flow from Odoo data are checked on their fixed wording
  // (checkText), so product names like "13/23 mm hose" are not read as dates.
  const decision = decide(d.source === 'odoo' && d.checkText ? { ...d, text: d.checkText } : d);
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
  const versions = rows.filter((r) => r.kind === 'mail.drafted' || r.kind === 'mail.edited');
  const current = versions[versions.length - 1];
  const sinceEdit = rows.slice(rows.indexOf(current));
  const last = rows[rows.length - 1];
  return {
    drafted,
    current,
    gate: current.body.gate,
    reasons: current.body.reasons,
    approvedBy: (sinceEdit.find((r) => r.kind === 'mail.approved') || {}).actor || null,
    approved: sinceEdit.some((r) => r.kind === 'mail.approved'),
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
    await append(ctx.db, { source: 'chat', kind: 'mail.approval_refused', actor, refs, body: { reasons: s.reasons } });
    throw new Error('only the owner may approve prices, dates or credit');
  }
  await append(ctx.db, { source: 'chat', kind: 'mail.approved', actor, refs });
  return true;
}

/** A person edits the draft. The check runs again; any earlier approval no longer counts. */
export async function edit(ctx, id, actor, { subject, text }) {
  const s = stateOf(await history(ctx, id));
  if (s.done) throw new Error(`draft ${id} is already ${s.last.replace('mail.', '')}`);
  const before = await unseal(ctx.db, ctx.master, s.current.sealed);
  if (!before) throw new Error('draft content was forgotten');
  const next = { ...before, subject: subject ?? before.subject, text: text ?? before.text };
  const refs = { ...s.drafted.refs };
  const decision = decide({ type: s.drafted.body.type, group: refs.group, refs, subject: next.subject, text: next.text });
  await append(ctx.db, {
    source: 'chat', kind: 'mail.edited', actor, refs,
    body: { type: s.drafted.body.type, gate: decision.gate, reasons: decision.reasons },
    personal: { subject: s.current.sealed.subject, data: next },
  }, { master: ctx.master });
  return decision;
}

/** The draft as it stands, for showing on a card. */
export async function view(ctx, id) {
  const s = stateOf(await history(ctx, id));
  const content = await unseal(ctx.db, ctx.master, s.current.sealed);
  return { id, type: s.drafted.body.type, refs: s.drafted.refs, gate: s.gate, reasons: s.reasons, status: s.last.replace('mail.', ''), approvedBy: s.approvedBy, content };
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
  const content = await unseal(ctx.db, ctx.master, s.current.sealed);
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

/** Resend batch transport: up to 100 messages in one call. */
export function resendBatchTransport(apiKey, fetchImpl = fetch) {
  if (!apiKey) throw new Error('no Resend key');
  return async (messages, { idempotencyKey }) => {
    const r = await fetchImpl('https://api.resend.com/emails/batch', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(messages),
    });
    const out = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`Resend ${r.status}: ${out.message || 'error'}`);
    return out;
  };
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
