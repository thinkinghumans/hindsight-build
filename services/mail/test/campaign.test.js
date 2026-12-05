import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { migrate, verify } from '@hindsight/brain';
import { buildAudience, listProvider } from '../src/audience.js';
import {
  createCampaign, editCampaign, viewCampaign, testSend, approveCampaign, sendCampaign,
  unsubscribe, unsubscribeToken, readUnsubscribeToken, render, previewUrl, checkPreview,
} from '../src/campaign.js';
import { handleChatEvent } from '../src/chat.js';
import { campaignDialog } from '../src/chat-campaign.js';

const OWNER = 'owner@example.test';
const config = { domain: 'example.test', brand: 'Hindsight Solutions', footer: 'Hindsight Solutions', postalAddress: '1 Test Street, Testville', baseUrl: 'https://mail.example.test', owners: [OWNER], ownerName: 'Joseph' };

const people = [
  { name: 'Ann Lee', email: 'ann@us.test', country: 'US', machines: ['Hindsight 600'], tags: ['distributor'], lastOrder: '2026-03-01' },
  { name: 'Bob Ray', email: 'bob@us.test', country: 'us', machines: ['Hindsight 300'], lastOrder: '2024-05-01' },
  { name: 'Cara Diaz', email: 'cara@ca.test', country: 'CA', machines: ['Hindsight 600'] },
  { name: 'Dirk Weber', email: 'dirk@de.test', country: 'DE', machines: ['Hindsight 600'], consent: false },
  { name: 'Eva Kiss', email: 'eva@hu.test', country: 'HU', machines: ['Hindsight 600'], consent: true },
  { name: 'Ann again', email: 'ANN@us.test', country: 'US' },
  { name: 'Fay Noel', email: 'fay@us.test', country: 'US' },
  { name: 'No Mail', email: 'not-an-email', country: 'US' },
  { name: 'Gone Bounce', email: 'gone@us.test', country: 'US', bounced: true },
];

async function ctx(list = people) {
  const db = new PGlite();
  await migrate(db);
  const tests = [];
  const batches = [];
  const transport = async (msg) => { tests.push(msg); return { id: `t${tests.length}` }; };
  const batchTransport = async (msgs, { idempotencyKey }) => { batches.push({ msgs, idempotencyKey }); return { data: msgs.map((_, i) => ({ id: `b${batches.length}-${i}` })) }; };
  const posted = [];
  return { db, master: randomBytes(32), config, transport, batchTransport, contacts: listProvider(list), contactsConnected: true, postCard: async (space, m) => posted.push({ space, m }), tests, batches, posted };
}

test('filters pick by country, machine, tag and order date', async () => {
  const c = await ctx();
  const us = await buildAudience(c.db, c.contacts, { countries: 'US' });
  assert.deepEqual(us.recipients.map((r) => r.email).sort(), ['ann@us.test', 'bob@us.test', 'fay@us.test']);
  assert.equal(us.merged, 1); // Ann is in the list twice
  assert.equal(us.excluded['no valid email'], 1);
  assert.equal(us.excluded['address bounced'], 1);

  const owners600 = await buildAudience(c.db, c.contacts, { machines: ['hindsight 600'] });
  assert.deepEqual(owners600.recipients.map((r) => r.email).sort(), ['ann@us.test', 'cara@ca.test', 'eva@hu.test']);
  assert.equal(owners600.excluded['EU, UK or Swiss contact without consent'], 1);

  // Ann's second record has no orders, but her first does: merged, she is not lapsed.
  const lapsed = await buildAudience(c.db, c.contacts, { countries: ['US'], notOrderedSince: '2025-01-01' });
  assert.deepEqual(lapsed.recipients.map((r) => r.email).sort(), ['bob@us.test', 'fay@us.test']);
  const tagged = await buildAudience(c.db, c.contacts, { tags: 'Distributor' });
  assert.deepEqual(tagged.recipients.map((r) => r.email), ['ann@us.test']);
});

test('service notices reach EU owners without marketing consent, but only owners', async () => {
  const c = await ctx();
  const a = await buildAudience(c.db, c.contacts, { machines: 'Hindsight 600' }, { kind: 'service' });
  assert.ok(a.recipients.some((r) => r.email === 'dirk@de.test'));
  const all = await buildAudience(c.db, c.contacts, {}, { kind: 'service' });
  assert.equal(all.excluded['owns no machine on record'], 1);
});

test('the owner approves only after a test of this version, and an edit undoes both', async () => {
  const c = await ctx();
  const id = await createCampaign(c, { actor: 'staff@example.test', subject: 'New canisters', text: 'Hi {{first_name}}, we have new canisters.', filters: { countries: 'US' } });
  await assert.rejects(approveCampaign(c, id, 'staff@example.test', c.contacts), /only the owner/);
  await assert.rejects(approveCampaign(c, id, OWNER, c.contacts), /test/);
  await testSend(c, id, 'staff@example.test', c.transport);
  assert.equal(c.tests.length, 1);
  assert.deepEqual(c.tests[0].to, ['staff@example.test']);
  assert.match(c.tests[0].subject, /^\[Test\]/);
  await editCampaign(c, id, 'staff@example.test', { subject: 'New canisters in stock' });
  await assert.rejects(approveCampaign(c, id, OWNER, c.contacts), /test/);
  await testSend(c, id, OWNER, c.transport);
  assert.equal(await approveCampaign(c, id, OWNER, c.contacts), 3);
  const v = await viewCampaign(c, id);
  assert.equal(v.status, 'approved');
  assert.equal(v.recipientCount, 3);
});

test('news needs the postal address in the footer before approval', async () => {
  const c = await ctx();
  c.config = { ...config, postalAddress: '' };
  const id = await createCampaign(c, { actor: OWNER, subject: 'News', text: 'Hello', filters: {} });
  await testSend(c, id, OWNER, c.transport);
  await assert.rejects(approveCampaign(c, id, OWNER, c.contacts), /postal address/);
});

test('each message is personal, carries one-click unsubscribe and the address', async () => {
  const c = await ctx();
  const m = render(c, { group: 'hello', subject: 'For {{first_name}}', text: 'Hi {{ first_name }},\n\nNews.' }, { key: 'email:' + 'a'.repeat(32), email: 'ann@us.test', firstName: 'Ann' });
  assert.equal(m.subject, 'For Ann');
  assert.match(m.text, /^Hi Ann,/);
  assert.match(m.text, /1 Test Street/);
  assert.match(m.headers['List-Unsubscribe'], /^<https:\/\/mail\.example\.test\/api\/unsubscribe\?t=/);
  assert.equal(m.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  assert.equal(m.from, 'Hindsight Solutions <hello@example.test>');
});

test('sending goes in batches of 100, resumes after a failure, and skips the unsubscribed', async () => {
  const many = Array.from({ length: 250 }, (_, i) => ({ name: `P${i} Person`, email: `p${i}@us.test`, country: 'US' }));
  const c = await ctx(many);
  const id = await createCampaign(c, { actor: OWNER, subject: 'Update', text: 'Hi {{first_name}}', filters: { countries: 'US' } });
  await testSend(c, id, OWNER, c.transport);
  assert.equal(await approveCampaign(c, id, OWNER, c.contacts), 250);

  // Someone unsubscribes after approval.
  const { recipients } = await buildAudience(c.db, c.contacts, { countries: 'US' });
  assert.equal(await unsubscribe(c, unsubscribeToken(c.master, recipients[5].key)), true);

  // The second batch fails once.
  let calls = 0;
  const flaky = async (msgs, opts) => { calls += 1; if (calls === 2) throw new Error('Resend 500: busy'); return c.batchTransport(msgs, opts); };
  await assert.rejects(sendCampaign(c, id, c.contacts, flaky), /busy/);
  assert.equal(c.batches.length, 1);
  const r = await sendCampaign(c, id, c.contacts, flaky);
  assert.equal(c.batches.length, 3);
  assert.deepEqual(c.batches.map((b) => b.msgs.length), [99, 100, 50]);
  assert.deepEqual(c.batches.map((b) => b.idempotencyKey), [`${id}:v1:b0`, `${id}:v1:b1`, `${id}:v1:b2`]);
  assert.equal(r.sent, 150);
  assert.equal((await viewCampaign(c, id)).status, 'sent');
  await assert.rejects(sendCampaign(c, id, c.contacts, flaky), /already sent/);
  assert.equal((await verify(c.db)).ok, true);
});

test('unsubscribe and preview links cannot be forged', async () => {
  const c = await ctx();
  const key = 'email:' + 'b'.repeat(32);
  const t = unsubscribeToken(c.master, key);
  assert.equal(readUnsubscribeToken(c.master, t), key);
  assert.equal(readUnsubscribeToken(c.master, t.slice(0, -2) + 'xx'), null);
  assert.equal(readUnsubscribeToken(randomBytes(32), t), null);
  const u = new URL(previewUrl(c, 'abc', 2, Date.now()));
  const q = Object.fromEntries(u.searchParams);
  assert.equal(checkPreview(c.master, q), true);
  assert.equal(checkPreview(c.master, { ...q, c: 'other' }), false);
  assert.equal(checkPreview(c.master, q, Date.now() + 8 * 86400_000), false);
});

test('Chat: /email opens the form; submitting it posts a card with the count', async () => {
  const c = await ctx();
  const dialog = campaignDialog();
  assert.equal(dialog.actionResponse.type, 'DIALOG');
  const input = (v) => ({ stringInputs: { value: [v] } });
  const ev = {
    type: 'CARD_CLICKED', isDialogEvent: true, dialogEventType: 'SUBMIT_DIALOG',
    user: { email: 'staff@example.test' }, space: { name: 'spaces/HELLO' },
    common: { invokedFunction: 'campaign_create', formInputs: { kind: input('news'), group: input('orders'), subject: input('Canister offer'), text: input('Hi {{first_name}}'), countries: input('US, CA') } },
  };
  const res = await handleChatEvent(c, ev);
  assert.equal(res.actionResponse.dialogAction.actionStatus.statusCode, 'OK');
  assert.equal(c.posted.length, 1);
  const json = JSON.stringify(c.posted[0].m);
  assert.match(json, /4 people/);
  assert.match(json, /Open preview/);
  assert.match(json, /Approve and send/);

  const bad = { ...ev, common: { ...ev.common, formInputs: { ...ev.common.formInputs, orderedSince: input('last May') } } };
  const r2 = await handleChatEvent(c, bad);
  assert.equal(r2.actionResponse.dialogAction.actionStatus.statusCode, 'INVALID_ARGUMENT');
});
