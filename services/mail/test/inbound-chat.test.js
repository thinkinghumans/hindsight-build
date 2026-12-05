import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, generateKeyPairSync, createSign } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { migrate, verify } from '@hindsight/brain';
import { receive, splitQuoted, isAutoReply, normalize, groupOf, openCase, draft, view, send } from '../src/index.js';
import { draftCard, handleChatEvent } from '../src/chat.js';
import { verifyChatRequest, serviceToken, _resetKeyCache } from '../src/google.js';

const config = { domain: 'example.test', brand: 'Hindsight Solutions', footer: 'Hindsight Solutions', owners: ['owner@example.test'], ownerName: 'Joseph' };

async function ctx() {
  const db = new PGlite();
  await migrate(db);
  const sent = [];
  const transport = async (msg) => { sent.push(msg); return { id: `re_${sent.length}` }; };
  return { db, master: randomBytes(32), config, transport, sent };
}

const mail = (over = {}) => ({
  messageId: '<m1@customer.test>', from: { address: 'Buyer@Customer.test', name: 'A Buyer' },
  to: ['orders@example.test'], subject: 'Need canisters', text: 'Hello, we need 4 canisters.', ...over,
});

test('splits new text from the quoted chain', () => {
  const t = 'Yes please go ahead.\n\nOn Tue, 3 Dec 2026 at 10:00, Orders wrote:\n> old text\n> more';
  assert.deepEqual(splitQuoted(t), { fresh: 'Yes please go ahead.', quoted: 'On Tue, 3 Dec 2026 at 10:00, Orders wrote:\n> old text\n> more' });
  const o = 'Thanks\n\nFrom: Orders <orders@example.test>\nSent: Tuesday\nSubject: x';
  assert.equal(splitQuoted(o).fresh, 'Thanks');
  assert.equal(splitQuoted('Just text').quoted, '');
});

test('spots auto-replies and routes to the right Group', () => {
  assert.equal(isAutoReply(normalize({ subject: 'Out of Office: back Monday', headers: {} })), true);
  assert.equal(isAutoReply(normalize({ subject: 'Order', headers: { 'Auto-Submitted': 'auto-replied' } })), true);
  assert.equal(isAutoReply(normalize({ subject: 'Order', headers: {} })), false);
  assert.equal(groupOf(normalize({ to: ['Support@Example.test'] }), 'example.test'), 'support');
  assert.equal(groupOf(normalize({ to: ['order@example.test'] }), 'example.test'), 'orders');
  assert.equal(groupOf(normalize({ to: ['someone@else.test'] }), 'example.test'), 'hello');
});

test('a new email opens a case, is stored sealed, and asks for an acknowledgement', async () => {
  const c = await ctx();
  const r = await receive(c, mail(), { openCase });
  assert.equal(r.kind, 'received');
  assert.equal(r.isNew, true);
  assert.equal(r.group, 'orders');
  assert.match(r.caseRef, /^HS-\d+$/);
  assert.equal(r.card, true);
  assert.equal(r.ack.type, 'acknowledgement');
  assert.deepEqual(r.ack.to, ['buyer@customer.test']);
  const raw = (await c.db.query('select refs::text as r, sealed::text as s from brain.events where kind = \'mail.received\'')).rows[0];
  assert.ok(!raw.r.includes('customer.test') && !raw.s.includes('canisters'));
  // The acknowledgement sends with no click.
  const d = await draft(c, r.ack);
  assert.equal(d.gate, 'auto');
  await send(c, d.id, c.transport);
  assert.equal(c.sent[0].from, 'Hindsight Solutions <orders@example.test>');
  assert.match(c.sent[0].subject, new RegExp(`\\[${r.caseRef}\\]$`));
});

test('the same message twice is stored once and opens one case', async () => {
  const c = await ctx();
  const a = await receive(c, mail(), { openCase });
  const b = await receive(c, mail(), { openCase });
  assert.equal(b.duplicate, true);
  assert.equal(b.caseRef, a.caseRef);
  const n = (await c.db.query("select count(*)::int as n from brain.events where kind = 'case.opened'")).rows[0].n;
  assert.equal(n, 1);
});

test('a reply finds its case by subject or by mail headers, with no new acknowledgement', async () => {
  const c = await ctx();
  const first = await receive(c, mail(), { openCase });
  const bySubject = await receive(c, mail({ messageId: '<m2@customer.test>', subject: `Re: Need canisters [${first.caseRef}]`, text: 'Also 2 heaters' }), { openCase });
  assert.equal(bySubject.caseRef, first.caseRef);
  assert.equal(bySubject.isNew, false);
  assert.equal(bySubject.ack, null);
  const byHeader = await receive(c, mail({ messageId: '<m3@customer.test>', subject: 'Re: Need canisters', inReplyTo: '<m1@customer.test>' }), { openCase });
  assert.equal(byHeader.caseRef, first.caseRef);
});

test('a case number for a case that does not exist is not trusted', async () => {
  const c = await ctx();
  const r = await receive(c, mail({ subject: 'Re: [HS-9999] hello' }), { openCase });
  assert.notEqual(r.caseRef, 'HS-9999');
  assert.equal(r.isNew, true);
});

test('auto-replies and no-reply senders never get an acknowledgement', async () => {
  const c = await ctx();
  const auto = await receive(c, mail({ subject: 'Automatic reply: away' }), { openCase });
  assert.equal(auto.kind, 'auto_reply');
  assert.equal(auto.ack, null);
  const noreply = await receive(c, mail({ messageId: '<n1@x.test>', from: { address: 'noreply@vendor.test' } }), { openCase });
  assert.equal(noreply.ack, null);
});

test('the same person is acknowledged at most once in 7 days', async () => {
  const c = await ctx();
  const a = await receive(c, mail(), { openCase });
  const d = await draft(c, a.ack);
  await send(c, d.id, c.transport);
  const b = await receive(c, mail({ messageId: '<m9@customer.test>', subject: 'Another question' }), { openCase });
  assert.equal(b.isNew, true);
  assert.equal(b.ack, null);
});

async function replyDraft(c, text = 'Please send a photo.') {
  const caseRef = await openCase(c, { group: 'support', actor: 'auto' });
  return draft(c, { type: 'reply', group: 'support', caseRef, contact: 'contact:1', to: ['a@customer.test'], subject: 'Alarm', text });
}
const click = (fnName, draftId, email, formInputs) => ({
  type: 'CARD_CLICKED', user: { email },
  common: { invokedFunction: fnName, parameters: { draft: draftId }, ...(formInputs ? { formInputs } : {}) },
});

test('the card shows the draft and the right buttons', async () => {
  const c = await ctx();
  const d = await replyDraft(c, 'They are $450 each.');
  const card = draftCard(await view(c, d.id), { ownerName: 'Joseph', incoming: { from: 'a@customer.test', text: 'Price?' } });
  const json = JSON.stringify(card);
  assert.match(json, /Approve and send/);
  assert.match(json, /Needs Joseph: mentions a price/);
  assert.match(json, /HS-\d+ · Support/);
});

test('clicking Send in Chat sends the reply and records who clicked', async () => {
  const c = await ctx();
  const d = await replyDraft(c);
  const res = await handleChatEvent(c, click('send', d.id, 'staff@example.test'));
  assert.equal(res.actionResponse.type, 'UPDATE_MESSAGE');
  assert.equal(c.sent.length, 1);
  assert.match(JSON.stringify(res), /Sent \(clicked by staff@example.test\)/);
  const kinds = (await c.db.query("select kind, actor from mail.log order by seq")).rows;
  assert.deepEqual(kinds.map((k) => k.kind), ['mail.drafted', 'mail.approved', 'mail.sent']);
  assert.equal(kinds[1].actor, 'staff@example.test');
});

test('staff cannot send a price; the owner can', async () => {
  const c = await ctx();
  const d = await replyDraft(c, 'They are $450 each.');
  const res = await handleChatEvent(c, click('send', d.id, 'staff@example.test'));
  assert.match(JSON.stringify(res), /only the owner/);
  assert.equal(c.sent.length, 0);
  await handleChatEvent(c, click('send', d.id, 'owner@example.test'));
  assert.equal(c.sent.length, 1);
});

test('editing re-checks the text and cancels an earlier approval', async () => {
  const c = await ctx();
  const d = await replyDraft(c);
  const dialog = await handleChatEvent(c, click('edit_open', d.id, 'staff@example.test'));
  assert.equal(dialog.actionResponse.type, 'DIALOG');
  await handleChatEvent(c, click('edit_save', d.id, 'staff@example.test', {
    subject: { stringInputs: { value: ['Alarm'] } }, text: { stringInputs: { value: ['We can ship it by Friday.'] } },
  }));
  const v = await view(c, d.id);
  assert.equal(v.gate, 'owner');
  assert.equal(v.content.text, 'We can ship it by Friday.');
  await handleChatEvent(c, click('send', d.id, 'staff@example.test'));
  assert.equal(c.sent.length, 0);
  await handleChatEvent(c, click('send', d.id, 'owner@example.test'));
  assert.equal(c.sent[0].text.startsWith('We can ship it by Friday.'), true);
  assert.equal((await verify(c.db)).ok, true);
});

test('discard and assign are recorded', async () => {
  const c = await ctx();
  const d = await replyDraft(c);
  await handleChatEvent(c, click('assign', d.id, 'staff@example.test'));
  await handleChatEvent(c, click('discard', d.id, 'staff@example.test'));
  const res = await handleChatEvent(c, click('send', d.id, 'owner@example.test'));
  assert.match(JSON.stringify(res), /already discarded/);
  assert.equal(c.sent.length, 0);
});

// ---- Google request checks ----

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };
const fakeJwks = async () => ({ ok: true, json: async () => ({ keys: [jwk] }) });
function token(claims, key = privateKey, kid = 'k1') {
  const h = Buffer.from(JSON.stringify({ alg: 'RS256', kid })).toString('base64url');
  const p = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const s = createSign('RSA-SHA256').update(`${h}.${p}`).sign(key).toString('base64url');
  return `Bearer ${h}.${p}.${s}`;
}
const now = 1_800_000_000_000;
const good = { iss: 'chat@system.gserviceaccount.com', aud: '123456', iat: now / 1000 - 10, exp: now / 1000 + 3000 };

test('accepts a genuine Google Chat token and rejects forgeries', async () => {
  _resetKeyCache();
  const opts = { audience: '123456', fetchImpl: fakeJwks, now: () => now };
  assert.equal((await verifyChatRequest(token(good), opts)).aud, '123456');
  await assert.rejects(verifyChatRequest(token({ ...good, aud: '999' }), opts), /another app/);
  await assert.rejects(verifyChatRequest(token({ ...good, iss: 'someone@else' }), opts), /not from Google Chat/);
  await assert.rejects(verifyChatRequest(token({ ...good, exp: now / 1000 - 3600 }), opts), /expired/);
  const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  await assert.rejects(verifyChatRequest(token(good, other), opts), /signature/);
  await assert.rejects(verifyChatRequest('Bearer nonsense', opts), /no bearer/);
  await assert.rejects(verifyChatRequest(token(good), { ...opts, audience: '' }), /no audience/);
});

test('service account token request is signed and sent to Google', async () => {
  let body;
  const t = await serviceToken(
    { client_email: 'app@project.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) },
    ['https://www.googleapis.com/auth/chat.bot'],
    { subject: 'person@example.test', now: () => now, fetchImpl: async (url, init) => { body = init.body; return { ok: true, json: async () => ({ access_token: 'tok' }) }; } },
  );
  assert.equal(t, 'tok');
  const assertion = body.get('assertion').split('.');
  const claims = JSON.parse(Buffer.from(assertion[1], 'base64url'));
  assert.equal(claims.sub, 'person@example.test');
  assert.equal(claims.scope, 'https://www.googleapis.com/auth/chat.bot');
});
