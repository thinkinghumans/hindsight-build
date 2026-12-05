// Group email: one message to many customers, picked by filters.
//
//   createCampaign()  -> campaign.drafted
//   editCampaign()    -> campaign.edited     (earlier test sends and approval no longer count)
//   previewCampaign() -> campaign.previewed  (who would get it, who is left out and why)
//   testSend()        -> campaign.test_sent  (to the person who clicked, nobody else)
//   approveCampaign() -> campaign.approved   (owner only, after a test send of this version;
//                                             fixes the list of recipients)
//   sendCampaign()    -> campaign.batch_sent per 100, then campaign.sent
//
// Group email always needs the owner, whatever it says.

import { randomUUID, createHmac, timingSafeEqual } from 'node:crypto';
import { append } from '@hindsight/brain';
import { shell, bodyHtml, bodyText, linkProblems } from './format.js';
import { buildAudience, KINDS } from './audience.js';
import { GROUPS } from './policy.js';

export const BATCH = 100;

// ---- signed links (unsubscribe, preview) ----

const linkKey = (master, purpose) => createHmac('sha256', master).update(`hindsight-link:${purpose}`).digest();
const sign = (master, purpose, value) => createHmac('sha256', linkKey(master, purpose)).update(value).digest('base64url').slice(0, 32);
const same = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function unsubscribeToken(master, contactKeyValue) {
  return `${Buffer.from(contactKeyValue).toString('base64url')}.${sign(master, 'unsubscribe', contactKeyValue)}`;
}

export function readUnsubscribeToken(master, token) {
  const [a, s] = String(token || '').split('.');
  if (!a || !s) return null;
  const key = Buffer.from(a, 'base64url').toString();
  return /^email:[0-9a-f]{32}$/.test(key) && same(s, sign(master, 'unsubscribe', key)) ? key : null;
}

export function previewToken(master, id, version, expires) {
  return sign(master, 'preview', `${id}:${version}:${expires}`);
}

export function previewUrl(ctx, id, version, now = Date.now()) {
  const exp = Math.floor(now / 1000) + 7 * 86400;
  const q = new URLSearchParams({ c: id, v: String(version), e: String(exp), s: previewToken(ctx.master, id, version, exp) });
  return `${ctx.config.baseUrl}/api/preview?${q}`;
}

export function checkPreview(master, { c, v, e, s }, now = Date.now()) {
  if (!c || !v || !e || !s) return false;
  if (Number(e) < now / 1000) return false;
  return same(String(s), previewToken(master, c, v, e));
}

// ---- state ----

async function history(ctx, id) {
  const { rows } = await ctx.db.query(
    "select seq, kind, actor, refs, body from brain.events where refs->>'campaign' = $1 and kind like 'campaign.%' order by seq",
    [id],
  );
  if (!rows.length) throw new Error(`no group email ${id}`);
  return rows;
}

function stateOf(rows) {
  const versions = rows.filter((r) => r.kind === 'campaign.drafted' || r.kind === 'campaign.edited');
  const current = versions[versions.length - 1];
  const since = rows.slice(rows.indexOf(current));
  const approval = since.find((r) => r.kind === 'campaign.approved');
  const discarded = rows.some((r) => r.kind === 'campaign.discarded');
  const sent = rows.some((r) => r.kind === 'campaign.sent');
  return {
    first: rows[0],
    content: { ...current.body },
    version: versions.length,
    tested: since.some((r) => r.kind === 'campaign.test_sent'),
    approval,
    batchesSent: new Set(rows.filter((r) => r.kind === 'campaign.batch_sent').map((r) => r.body.index)),
    status: discarded ? 'discarded' : sent ? 'sent' : rows.some((r) => r.kind === 'campaign.batch_sent') ? 'sending' : approval ? 'approved' : 'draft',
  };
}

const isOwner = (ctx, actor) => (ctx.config.owners || []).includes(String(actor || '').toLowerCase());

function checkContent({ kind, group, subject, text }) {
  if (!KINDS[kind]) throw new Error(`kind must be one of: ${Object.keys(KINDS).join(', ')}`);
  if (!GROUPS[group]) throw new Error(`no Group ${group}`);
  if (!String(subject || '').trim()) throw new Error('a subject is needed');
  if (!String(text || '').trim()) throw new Error('the email needs some text');
  const bad = linkProblems(text);
  if (bad.length) throw new Error(bad.join('. '));
}

// ---- steps ----

export async function createCampaign(ctx, { actor, kind = 'news', group = 'hello', subject, text, filters = {} }) {
  checkContent({ kind, group, subject, text });
  const id = randomUUID();
  await append(ctx.db, { source: 'chat', kind: 'campaign.drafted', actor, refs: { campaign: id, group }, body: { kind, group, subject, text, filters } });
  return id;
}

export async function editCampaign(ctx, id, actor, changes) {
  const s = stateOf(await history(ctx, id));
  if (s.status !== 'draft' && s.status !== 'approved') throw new Error(`this group email is already ${s.status}`);
  const next = { ...s.content, ...Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined)) };
  checkContent(next);
  await append(ctx.db, { source: 'chat', kind: 'campaign.edited', actor, refs: { campaign: id, group: next.group }, body: next });
}

export async function viewCampaign(ctx, id) {
  const s = stateOf(await history(ctx, id));
  return { id, ...s.content, version: s.version, status: s.status, tested: s.tested, approvedBy: s.approval ? s.approval.actor : null, recipientCount: s.approval ? s.approval.body.count : null };
}

/** The message for one recipient. */
export function render(ctx, content, recipient) {
  const first = recipient.firstName || 'there';
  const fill = (t) => String(t).replace(/\{\{\s*first_name\s*\}\}/gi, first);
  const unsub = `${ctx.config.baseUrl}/api/unsubscribe?t=${unsubscribeToken(ctx.master, recipient.key)}`;
  const reason = content.kind === 'service'
    ? 'You get this because you own a machine we support.'
    : 'You get this because you are a Hindsight customer.';
  const website = ctx.config.website || 'https://hindsightsolutions.com';
  const footer = [ctx.config.footer, ctx.config.postalAddress, website, `${reason} Unsubscribe: ${unsub}`].filter(Boolean).join('\n');
  const text = fill(content.text);
  const subject = fill(content.subject);
  return {
    from: `${ctx.config.brand} <${content.group}@${ctx.config.domain}>`,
    reply_to: `${content.group}@${ctx.config.domain}`,
    to: [recipient.email],
    subject,
    text: `${bodyText(text)}\n\n--\n${footer}`,
    html: shell(bodyHtml(text), {
      brand: ctx.config.brand,
      logoUrl: ctx.config.logoUrl || `${ctx.config.baseUrl}/email/logo.png`,
      preheader: bodyText(text).split('\n').find((l) => l.trim()) || subject,
      footer: { lines: [ctx.config.footer, ctx.config.postalAddress], website, reason, unsubscribeUrl: unsub },
    }),
    headers: { 'List-Unsubscribe': `<${unsub}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
  };
}

/** Who would get it now. Records the counts (not the names) in the brain. */
export async function previewCampaign(ctx, id, provider, { actor } = {}) {
  const s = stateOf(await history(ctx, id));
  const audience = await buildAudience(ctx.db, provider, s.content.filters, { kind: s.content.kind });
  await append(ctx.db, { source: 'chat', kind: 'campaign.previewed', actor, refs: { campaign: id }, body: { version: s.version, count: audience.recipients.length, matched: audience.total, excluded: audience.excluded } });
  return { ...audience, sample: audience.recipients.slice(0, 10).map((r) => `${r.name || r.email} (${r.country || '?'})`) };
}

/** Send this version to the person who clicked, and nobody else. */
export async function testSend(ctx, id, actor, transport) {
  if (!actor) throw new Error('a test send needs the person who clicked');
  const s = stateOf(await history(ctx, id));
  const me = { key: `email:${'0'.repeat(32)}`, email: actor, firstName: 'Alex', name: actor };
  const msg = render(ctx, s.content, me);
  msg.subject = `[Test] ${msg.subject}`;
  delete msg.headers;
  const res = await transport(msg, { idempotencyKey: `${id}:v${s.version}:test:${actor}:${Date.now()}` });
  await append(ctx.db, { source: 'resend', kind: 'campaign.test_sent', actor, refs: { campaign: id }, body: { version: s.version, provider_id: res && res.id ? res.id : null } });
  return res;
}

export async function approveCampaign(ctx, id, actor, provider) {
  const s = stateOf(await history(ctx, id));
  if (s.status !== 'draft') throw new Error(`this group email is already ${s.status}`);
  if (!isOwner(ctx, actor)) {
    await append(ctx.db, { source: 'chat', kind: 'campaign.approval_refused', actor, refs: { campaign: id }, body: { version: s.version } });
    throw new Error('only the owner may approve a group email');
  }
  if (!s.tested) throw new Error('send yourself a test of this version first');
  if (s.content.kind === 'news' && !ctx.config.postalAddress) throw new Error('the postal address for the footer is not set (US law needs it)');
  const audience = await buildAudience(ctx.db, provider, s.content.filters, { kind: s.content.kind });
  if (!audience.recipients.length) throw new Error('nobody matches these filters');
  await append(ctx.db, { source: 'chat', kind: 'campaign.approved', actor, refs: { campaign: id }, body: { version: s.version, count: audience.recipients.length, keys: audience.recipients.map((r) => r.key) } });
  return audience.recipients.length;
}

export async function discardCampaign(ctx, id, actor) {
  const s = stateOf(await history(ctx, id));
  if (s.status === 'sent' || s.status === 'sending') throw new Error(`this group email is already ${s.status}`);
  await append(ctx.db, { source: 'chat', kind: 'campaign.discarded', actor, refs: { campaign: id } });
}

/**
 * Send to the approved list, in batches of 100. Safe to run again after a failure:
 * batches already sent are skipped, and each batch has a fixed idempotency key.
 * People who unsubscribed after approval are left out. Nobody new is added.
 * batchTransport(messages, { idempotencyKey }) -> { data: [{ id }] }
 */
export async function sendCampaign(ctx, id, provider, batchTransport) {
  const s = stateOf(await history(ctx, id));
  if (!s.approval) throw new Error('not approved by the owner');
  if (s.status === 'sent' || s.status === 'discarded') throw new Error(`this group email is already ${s.status}`);
  const approved = s.approval.body.keys;
  const now = await buildAudience(ctx.db, provider, s.content.filters, { kind: s.content.kind });
  const byKey = new Map(now.recipients.map((r) => [r.key, r]));
  let sent = 0;
  let left = 0;
  for (let i = 0, index = 0; i < approved.length; i += BATCH, index += 1) {
    const keys = approved.slice(i, i + BATCH);
    if (s.batchesSent.has(index)) continue;
    const people = keys.map((k) => byKey.get(k)).filter(Boolean);
    left += keys.length - people.length;
    if (people.length) {
      try {
        const res = await batchTransport(people.map((r) => render(ctx, s.content, r)), { idempotencyKey: `${id}:v${s.version}:b${index}` });
        sent += people.length;
        await append(ctx.db, { source: 'resend', kind: 'campaign.batch_sent', refs: { campaign: id }, body: { index, count: people.length, provider_ids: ((res && res.data) || []).map((d) => d.id) } });
      } catch (err) {
        await append(ctx.db, { source: 'resend', kind: 'campaign.batch_failed', refs: { campaign: id }, body: { index, error: String(err.message || err).slice(0, 300) } });
        throw err;
      }
    } else {
      await append(ctx.db, { source: 'resend', kind: 'campaign.batch_sent', refs: { campaign: id }, body: { index, count: 0, provider_ids: [] } });
    }
  }
  await append(ctx.db, { source: 'resend', kind: 'campaign.sent', refs: { campaign: id }, body: { version: s.version, sent, left_out: left } });
  return { sent, leftOut: left };
}

/** One-click unsubscribe from a signed link. */
export async function unsubscribe(ctx, token) {
  const key = readUnsubscribeToken(ctx.master, token);
  if (!key) return false;
  await append(ctx.db, { source: 'web', kind: 'contact.unsubscribed', actor: 'contact', refs: { contact: key }, body: {}, sourceKey: `unsubscribe:${key}` });
  return true;
}
