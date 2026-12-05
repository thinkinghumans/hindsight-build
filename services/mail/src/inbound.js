// Mail coming in to the four Groups.
//
// Ported and simplified from the earlier operations app: auto-reply and bounce
// detection, splitting the new text from the quoted chain, and matching a reply
// to its case. Everything is written to the brain; personal text is sealed.

import { createHash } from 'node:crypto';
import { append } from '@hindsight/brain';
import { GROUPS } from './policy.js';
import { caseFromSubject } from './compose.js';

const AUTO_SUBMITTED = ['auto-replied', 'auto-generated', 'auto-notified'];
const AUTO_SUBJECTS = [
  /^(re:\s*)?(out of office|ooo)\b/i,
  /^(re:\s*)?(automatic reply|auto[- ]?reply)/i,
  /^(re:\s*)?vacation/i,
  /^(re:\s*)?away from/i,
  /^(re:\s*)?absen/i,
];
const BOUNCE_SUBJECTS = [
  /delivery (status|failure|notification)/i,
  /undeliverable/i,
  /mail delivery (failed|subsystem)/i,
  /returned mail/i,
];
const NO_REPLY = /^(no[-_.]?reply|do[-_.]?not[-_.]?reply|mailer-daemon|postmaster|bounce[s]?)(\+[^@]*)?@/i;

export const GENERIC_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com',
  'yahoo.com', 'yahoo.co.uk', 'ymail.com', 'icloud.com', 'me.com', 'mac.com', 'aol.com',
  'protonmail.com', 'proton.me', 'pm.me', 'gmx.com', 'gmx.net', 'gmx.de', 'mail.com',
  'fastmail.com', 'zoho.com', 'qq.com', '163.com', 'web.de', 't-online.de', 'orange.fr',
]);

const lower = (h) => Object.fromEntries(Object.entries(h || {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
const addr = (a) => String((a && (a.address || a.email)) || a || '').trim().toLowerCase();

/** One shape for mail from any source (Resend inbound, Gmail API, import). */
export function normalize(raw) {
  const headers = lower(raw.headers);
  const list = (v) => (Array.isArray(v) ? v : v ? [v] : []).map(addr).filter(Boolean);
  const ids = (v) => String(v || '').match(/<[^>]+>/g) || [];
  return {
    messageId: raw.messageId || headers['message-id'] || null,
    from: addr(raw.from),
    fromName: (raw.from && raw.from.name) || '',
    to: list(raw.to),
    cc: list(raw.cc),
    subject: String(raw.subject || ''),
    text: String(raw.text || ''),
    date: raw.date || headers.date || null,
    headers,
    inReplyTo: ids(raw.inReplyTo || headers['in-reply-to']),
    references: ids(raw.references || headers.references),
    attachments: (raw.attachments || []).map((a) => ({ filename: a.filename, contentType: a.contentType || a.content_type, size: a.size || 0 })),
  };
}

export function isAutoReply(m) {
  const auto = m.headers['auto-submitted'];
  if (auto && AUTO_SUBMITTED.some((i) => auto.includes(i))) return true;
  if (m.headers['x-auto-response-suppress'] || m.headers['x-autoreply'] || m.headers['x-autorespond']) return true;
  const precedence = (m.headers.precedence || '').toLowerCase();
  if (['bulk', 'junk', 'list', 'auto_reply'].includes(precedence)) return true;
  return AUTO_SUBJECTS.some((re) => re.test(m.subject));
}

export function isBounce(m) {
  return NO_REPLY.test(m.from) && BOUNCE_SUBJECTS.some((re) => re.test(m.subject))
    || /^mailer-daemon@/i.test(m.from) || (m.headers['content-type'] || '').includes('report-type=delivery-status');
}

export const isNoReply = (address) => NO_REPLY.test(address || '');

/** Split the new text from the quoted chain below it. */
export function splitQuoted(text) {
  const t = String(text || '').replace(/\r\n?/g, '\n');
  const lines = t.split('\n');
  const patterns = [
    (l) => /^\s*On\s+(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun|Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec|\d)[^\n]*(?:wrote|schrieb|écrit|scrisse|írta):\s*$/i.test(l),
    (l) => /^\s*-{3,}\s*(Original Message|Ursprüngliche Nachricht|Eredeti üzenet)\s*-{3,}\s*$/i.test(l),
    (l, i) => /^\s*(From|Von|Feladó):\s/i.test(l) && /^\s*(Sent|Gesendet|Date|Elküldve|Dátum):\s/i.test(nextFilled(lines, i)),
    (l) => /^\s*Am\s.{4,120}\sschrieb\s.{1,120}:\s*$/i.test(l),
  ];
  for (const p of patterns) {
    for (let i = 1; i < lines.length; i++) {
      if (p(lines[i], i)) {
        const fresh = lines.slice(0, i).join('\n').trim();
        if (fresh) return { fresh, quoted: lines.slice(i).join('\n').trim() };
      }
    }
  }
  const firstQuote = lines.findIndex((l) => l.trim().startsWith('>'));
  if (firstQuote > 0 && lines.filter((l) => l.trim().startsWith('>')).length >= 3) {
    const fresh = lines.slice(0, firstQuote).join('\n').trim();
    if (fresh) return { fresh, quoted: lines.slice(firstQuote).join('\n').trim() };
  }
  return { fresh: t.trim(), quoted: '' };
}

function nextFilled(lines, i) {
  for (let j = i + 1; j < lines.length; j++) if (lines[j].trim()) return lines[j];
  return '';
}

/** Which of our Groups the mail was sent to. Falls back to hello. */
export function groupOf(m, domain) {
  const ours = [...m.to, ...m.cc, m.headers['x-original-to'], m.headers['delivered-to']]
    .map(addr).filter((a) => a.endsWith(`@${domain}`));
  for (const a of ours) {
    const local = a.split('@')[0];
    if (GROUPS[local]) return local;
    if (local === 'order') return 'orders';
  }
  return 'hello';
}

/** A stable, non-reversible key for a person's address (used to seal their data). */
export const contactKey = (address) => `email:${createHash('sha256').update(addr(address)).digest('hex').slice(0, 32)}`;

/** Message-IDs name the sender's domain, so only a hash is kept in the open links. */
export const messageKey = (id) => createHash('sha256').update(String(id).trim().toLowerCase()).digest('hex').slice(0, 40);

/** Find the case a message belongs to: case number in the subject, then mail headers. */
export async function findCase(db, m) {
  const fromSubject = caseFromSubject(m.subject);
  if (fromSubject) {
    const { rows } = await db.query("select 1 from brain.events where kind = 'case.opened' and refs->>'case' = $1 limit 1", [fromSubject]);
    if (rows.length) return fromSubject;
  }
  for (const id of [...m.inReplyTo, ...m.references].reverse()) {
    const { rows } = await db.query(
      "select refs->>'case' as c from brain.events where kind in ('mail.received','mail.sent') and refs->>'message_id' = $1 and refs ? 'case' order by seq desc limit 1",
      [messageKey(id)],
    );
    if (rows[0]) return rows[0].c;
  }
  return null;
}

/** Was this person acknowledged in the last 7 days? (So one thread does not get many acks.) */
async function ackedRecently(db, contact) {
  const { rows } = await db.query(
    `select 1 from brain.events d join brain.events s on s.refs->>'draft' = d.refs->>'draft' and s.kind = 'mail.sent'
     where d.kind = 'mail.drafted' and d.body->>'type' = 'acknowledgement' and d.refs->>'contact' = $1
       and s.recorded_at > now() - interval '7 days' limit 1`,
    [contact],
  );
  return rows.length > 0;
}

export const ACK_TEXT = (group, caseRef) =>
  `Thank you for writing to Hindsight Solutions. Your message has reached our ${group} team as case ${caseRef}, and a person will reply.\n\nIf you write again about this, keep ${caseRef} in the subject so it stays together.`;

/**
 * Take one inbound message. Returns what happened and what to do next:
 * { duplicate, kind: 'received'|'auto_reply'|'bounce', caseRef, isNew, group, ack: {type, ...draft fields} | null, card: bool }
 */
export async function receive(ctx, raw, { openCase }) {
  const m = normalize(raw);
  const sourceKey = m.messageId ? `mail:${messageKey(m.messageId)}` : null;
  const group = groupOf(m, ctx.config.domain);
  const contact = contactKey(m.from);
  const occurredAt = m.date ? new Date(m.date).toISOString() : null;

  if (isBounce(m)) {
    const caseRef = await findCase(ctx.db, m);
    const r = await append(ctx.db, { source: 'gmail', kind: 'mail.bounced', sourceKey, occurredAt, refs: { group, ...(caseRef ? { case: caseRef } : {}) }, body: { subject: m.subject.slice(0, 200) } }, { master: ctx.master });
    return { duplicate: !!r.duplicate, kind: 'bounce', caseRef, group, ack: null, card: false };
  }

  const auto = isAutoReply(m);
  let caseRef = await findCase(ctx.db, m);
  let isNew = false;
  if (!caseRef && !auto) {
    // Check for a duplicate before opening a case, so a re-delivered message does not open two.
    if (sourceKey) {
      const seen = await ctx.db.query("select refs->>'case' as c from brain.events where source_key = $1", [sourceKey]);
      if (seen.rows[0]) return { duplicate: true, kind: 'received', caseRef: seen.rows[0].c, group, ack: null, card: false };
    }
    caseRef = await openCase(ctx, { group, refs: { contact }, actor: 'auto' });
    isNew = true;
  }

  const { fresh, quoted } = splitQuoted(m.text);
  const r = await append(ctx.db, {
    source: 'gmail', kind: auto ? 'mail.auto_reply' : 'mail.received', sourceKey, occurredAt, actor: contact,
    refs: { group, contact, ...(caseRef ? { case: caseRef } : {}), ...(m.messageId ? { message_id: messageKey(m.messageId) } : {}) },
    body: { attachments: m.attachments.length, has_quote: !!quoted, generic_domain: GENERIC_DOMAINS.has(m.from.split('@')[1] || '') },
    personal: { subject: contact, data: { from: m.from, name: m.fromName, to: m.to, cc: m.cc, subject: m.subject, text: fresh, quoted, attachments: m.attachments } },
  }, { master: ctx.master });
  if (r.duplicate) return { duplicate: true, kind: 'received', caseRef, group, ack: null, card: false };
  if (auto) return { duplicate: false, kind: 'auto_reply', caseRef, group, ack: null, card: false };

  const wantAck = isNew && !isNoReply(m.from) && !(await ackedRecently(ctx.db, contact));
  return {
    duplicate: false, kind: 'received', caseRef, isNew, group, card: true,
    ack: wantAck ? {
      type: 'acknowledgement', group, caseRef, contact, refs: { contact },
      to: [m.from], subject: m.subject || 'Your message', text: ACK_TEXT(group, caseRef),
    } : null,
  };
}
