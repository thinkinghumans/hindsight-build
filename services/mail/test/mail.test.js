import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { migrate, verify } from '@hindsight/brain';
import { decide, ownerReasons, openCase, draft, approve, discard, send, compose, caseFromSubject, resendTransport } from '../src/index.js';

const config = { domain: 'example.test', brand: 'Hindsight Solutions', footer: 'Hindsight Solutions', owners: ['owner'] };

async function ctx() {
  const db = new PGlite();
  await migrate(db);
  return { db, master: randomBytes(32), config };
}

function fakeTransport() {
  const sent = [];
  const t = async (msg, opts) => { sent.push({ msg, opts }); return { id: `re_${sent.length}` }; };
  t.sent = sent;
  return t;
}

test('only acknowledgement, order confirmation and shipped notice are automatic', () => {
  assert.equal(decide({ type: 'acknowledgement', group: 'support', text: 'Thanks, we have your email.' }).gate, 'auto');
  assert.equal(decide({ type: 'order_confirmation', refs: { order: 'S1' }, text: 'Your order is confirmed.' }).gate, 'auto');
  assert.equal(decide({ type: 'order_shipped', refs: { order: 'S1' }, text: 'Your order has left us.' }).gate, 'auto');
  assert.equal(decide({ type: 'reply', group: 'support', text: 'Please send a photo of the error.' }).gate, 'click');
  assert.equal(decide({ type: 'invoice', refs: { invoice: 'INV/1' }, text: 'Your invoice is attached.' }).gate, 'click');
  assert.throws(() => decide({ type: 'order_shipped', text: 'x' }), /needs a order link/);
});

test('each type uses the right Group', () => {
  assert.equal(decide({ type: 'order_shipped', refs: { order: 'S1' }, text: 'ok' }).group, 'orders');
  assert.equal(decide({ type: 'invoice', refs: { invoice: 'I' }, text: 'ok' }).group, 'accounts');
  assert.equal(decide({ type: 'service_report', text: 'ok' }).group, 'support');
  assert.equal(decide({ type: 'reply', group: 'hello', text: 'ok' }).group, 'hello');
  assert.throws(() => decide({ type: 'reply', group: 'sales', text: 'ok' }), /no Group/);
});

test('prices, dates and credit need the owner, even on automatic types', () => {
  assert.deepEqual(ownerReasons('That will be $450 per canister.'), ['price']);
  assert.deepEqual(ownerReasons('We can deliver it by Friday.'), ['date']);
  assert.deepEqual(ownerReasons('We will issue a credit note.'), ['credit']);
  assert.deepEqual(ownerReasons('Thanks, we have your email and will reply soon.'), []);
  assert.deepEqual(ownerReasons('Ships within 5 working days, EUR 1,200.'), ['price', 'date']);
  const d = decide({ type: 'acknowledgement', group: 'orders', text: 'Thanks. It will ship on 12 Dec.' });
  assert.equal(d.gate, 'owner');
  assert.equal(decide({ type: 'quote', text: 'Attached.' }).gate, 'owner');
});

test('an automatic email sends with no click and is logged', async () => {
  const c = await ctx();
  const caseRef = await openCase(c, { group: 'support', actor: 'auto' });
  const d = await draft(c, { type: 'acknowledgement', group: 'support', caseRef, contact: 'contact:1', to: ['a@example.com'], subject: 'Machine alarm', text: 'Thanks, we have your email.' });
  const t = fakeTransport();
  await send(c, d.id, t);
  assert.equal(t.sent.length, 1);
  assert.equal(t.sent[0].msg.from, 'Hindsight Solutions <support@example.test>');
  assert.equal(t.sent[0].msg.reply_to, 'support@example.test');
  assert.equal(t.sent[0].msg.subject, `Machine alarm [${caseRef}]`);
  assert.equal(t.sent[0].opts.idempotencyKey, d.id);
  const log = await c.db.query('select kind from mail.log order by seq');
  assert.deepEqual(log.rows.map((r) => r.kind), ['mail.drafted', 'mail.sent']);
  assert.equal((await verify(c.db)).ok, true);
});

test('a reply does not send until a person clicks', async () => {
  const c = await ctx();
  const d = await draft(c, { type: 'reply', group: 'support', contact: 'contact:1', to: ['a@example.com'], subject: 'Re: alarm', text: 'Please send a photo.' });
  const t = fakeTransport();
  await assert.rejects(send(c, d.id, t), /must click Send/);
  await approve(c, d.id, 'stephanie');
  await send(c, d.id, t);
  assert.equal(t.sent.length, 1);
  await assert.rejects(send(c, d.id, t), /already sent/);
});

test('only the owner can approve prices, and a refused try is logged', async () => {
  const c = await ctx();
  const d = await draft(c, { type: 'reply', group: 'orders', contact: 'contact:2', to: ['b@example.com'], subject: 'Canisters', text: 'They are $450 each.' });
  assert.equal(d.gate, 'owner');
  await assert.rejects(approve(c, d.id, 'stephanie'), /only the owner/);
  await assert.rejects(send(c, d.id, fakeTransport()), /must click Send/);
  await approve(c, d.id, 'owner');
  const t = fakeTransport();
  await send(c, d.id, t);
  const kinds = (await c.db.query("select kind from mail.log order by seq")).rows.map((r) => r.kind);
  assert.deepEqual(kinds, ['mail.drafted', 'mail.approval_refused', 'mail.approved', 'mail.sent']);
});

test('a discarded draft never sends', async () => {
  const c = await ctx();
  const d = await draft(c, { type: 'reply', group: 'hello', contact: 'contact:3', to: ['c@example.com'], subject: 'Hi', text: 'Hello.' });
  await discard(c, d.id, 'stephanie');
  await assert.rejects(send(c, d.id, fakeTransport()), /already discarded/);
  await assert.rejects(approve(c, d.id, 'owner'), /already discarded/);
});

test('a failed send is logged and can be retried', async () => {
  const c = await ctx();
  const d = await draft(c, { type: 'order_shipped', refs: { order: 'S7' }, contact: 'contact:4', to: ['d@example.com'], subject: 'Shipped', text: 'Your order has left us.' });
  await assert.rejects(send(c, d.id, async () => { throw new Error('timeout'); }), /timeout/);
  const t = fakeTransport();
  await send(c, d.id, t);
  const kinds = (await c.db.query('select kind from mail.log order by seq')).rows.map((r) => r.kind);
  assert.deepEqual(kinds, ['mail.drafted', 'mail.send_failed', 'mail.sent']);
});

test('draft text is stored encrypted, not in plain view', async () => {
  const c = await ctx();
  await draft(c, { type: 'reply', group: 'support', contact: 'contact:5', to: ['secret@example.com'], subject: 'S', text: 'Private words' });
  const raw = (await c.db.query('select sealed::text as s, body::text as b from brain.events')).rows[0];
  assert.ok(!raw.s.includes('secret@') && !raw.s.includes('Private'));
  assert.ok(!raw.b.includes('secret@'));
});

test('case numbers survive in the subject and can be read back', () => {
  const m = compose(config, { group: 'orders', caseRef: 'HS-1001', to: ['x@example.com'], subject: 'Re: Re: Order [HS-1001]', text: 'Hi' });
  assert.equal(m.subject, 'Re: Re: Order [HS-1001]');
  assert.equal(caseFromSubject('RE: Order [HS-1001]'), 'HS-1001');
  assert.equal(caseFromSubject('No case here'), null);
  assert.match(m.html, /Hindsight Solutions/);
});

test('Resend transport sends the idempotency key and reports errors', async () => {
  const calls = [];
  const ok = resendTransport('k', async (url, init) => { calls.push(init); return { ok: true, json: async () => ({ id: 'abc' }) }; });
  assert.deepEqual(await ok({ to: ['x'] }, { idempotencyKey: 'd1' }), { id: 'abc' });
  assert.equal(calls[0].headers['Idempotency-Key'], 'd1');
  const bad = resendTransport('k', async () => ({ ok: false, status: 422, json: async () => ({ message: 'invalid from' }) }));
  await assert.rejects(bad({}, { idempotencyKey: 'd2' }), /Resend 422: invalid from/);
});
