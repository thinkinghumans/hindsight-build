import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from '@hindsight/brain';
import { syncOrders, confirmationEmail } from '../src/orders.js';
import { decide } from '../src/policy.js';

const config = { domain: 'example.test', brand: 'Hindsight Solutions', footer: 'Hindsight Solutions', owners: ['owner'] };

// A fake Odoo with one new order (S2), one delivery done for it, and a customer without email (S3).
function fakeOdoo({ picked = false } = {}) {
  const calls = [];
  const state = { invoice_status: picked ? 'to invoice' : 'no' };
  const orders = [
    { id: 2, name: 'S2', partner_id: [10, 'Acme'], partner_invoice_id: [10, 'Acme'], client_order_ref: 'PO-7', order_line: [21, 22], date_order: '2026-12-06 09:00:00' },
    { id: 3, name: 'S3', partner_id: [11, 'No Mail Ltd'], partner_invoice_id: [11, 'No Mail Ltd'], client_order_ref: false, order_line: [], date_order: '2026-12-06 09:00:00' },
  ];
  const call = async (model, method, body) => {
    calls.push({ model, method, body });
    if (model === 'sale.order' && method === 'search_read') return orders;
    if (model === 'sale.order' && method === 'read') return [{ id: 2, name: 'S2', partner_id: [10, 'Acme'], invoice_status: state.invoice_status }];
    if (model === 'sale.order.line') return [
      { order_id: [2, 'S2'], product_id: [5, '[D-01-002317-01] Blast hose DI dia. 13/23 mm'], product_uom_qty: 6, display_type: false },
      { order_id: [2, 'S2'], product_id: false, product_uom_qty: 0, display_type: 'line_section' },
    ];
    if (model === 'res.partner') return body.ids.map((id) => ({ id, email: id === 10 ? 'buyer@acme.test' : false }));
    if (model === 'stock.picking' && method === 'fields_get') return { name: {}, carrier_tracking_ref: {} };
    if (model === 'stock.picking') return picked ? [{ id: 7, name: 'WH/OUT/00001', sale_id: [2, 'S2'], move_ids: [70], carrier_tracking_ref: '1Z999' }] : [];
    if (model === 'stock.move') return [{ product_id: [5, '[D-01-002317-01] Blast hose DI dia. 13/23 mm'], quantity: 6 }];
    if (model === 'sale.advance.payment.inv' && method === 'create') return [99];
    if (model === 'sale.advance.payment.inv' && method === 'create_invoices') { state.invoice_status = 'invoiced'; return {}; }
    throw new Error(`unexpected ${model}.${method}`);
  };
  return { call, calls };
}

async function setup(extra = {}) {
  const db = new PGlite();
  await migrate(db);
  await db.query('create sequence if not exists mail.case_number start 1000');
  const sent = [];
  const posted = [];
  const transport = async (msg) => { sent.push(msg); return { id: `re_${sent.length}` }; };
  return { db, master: randomBytes(32), config, transport, sent, posted, postCard: async (space, m) => posted.push({ space, m }), spaces: { orders: 'spaces/O', accounts: 'spaces/A' }, ...extra };
}

test('a product name with numbers does not hold an automatic order email', () => {
  const e = confirmationEmail({ name: 'S2', client_order_ref: '20260820-1606' }, [{ name: 'Blast hose DI dia. 13/23 mm', qty: 6 }]);
  assert.match(e.text, /- 6 x Blast hose DI dia\. 13\/23 mm/);
  assert.equal(decide({ type: 'order_confirmation', refs: { order: 'S2' }, subject: e.subject, text: e.text }).gate, 'owner'); // the raw text would trip the date check
  assert.equal(decide({ type: 'order_confirmation', refs: { order: 'S2' }, subject: e.subject, text: e.skeleton }).gate, 'auto');
});

test('the order flow is off until a start time is set', async () => {
  const ctx = await setup();
  const odoo = fakeOdoo();
  const { log } = await syncOrders(ctx, odoo, { since: '' });
  assert.match(log[0], /off/);
  assert.equal(odoo.calls.length, 0);
});

test('a new order gets one confirmation, never imported orders, and a missing email is flagged once', async () => {
  const ctx = await setup();
  const odoo = fakeOdoo();
  await syncOrders(ctx, odoo, { since: '2026-12-05T00:00:00Z' });
  await syncOrders(ctx, odoo, { since: '2026-12-05T00:00:00Z' });
  assert.equal(ctx.sent.length, 1);
  assert.equal(ctx.sent[0].subject.startsWith('Order S2 confirmed'), true);
  assert.deepEqual(ctx.sent[0].to, ['buyer@acme.test']);
  assert.match(ctx.sent[0].from, /orders@example\.test/);
  assert.match(ctx.sent[0].text, /your reference PO-7/);
  const q = odoo.calls.find((c) => c.model === 'sale.order' && c.method === 'search_read');
  assert.deepEqual(q.body.domain.slice(-3), ['|', ['origin', '=', false], ['origin', 'not like', 'Monday SO %']]);
  const notes = ctx.posted.filter((p) => p.space === 'spaces/O');
  assert.equal(notes.length, 1);
  assert.match(notes[0].m.text, /S3 .*no email/);
});

test('a finished delivery sends one shipped notice and drafts the invoice once', async () => {
  const ctx = await setup();
  const odoo = fakeOdoo({ picked: true });
  await syncOrders(ctx, odoo, { since: '2026-12-05T00:00:00Z' });
  await syncOrders(ctx, odoo, { since: '2026-12-05T00:00:00Z' });
  const shipped = ctx.sent.filter((m) => /on its way/.test(m.subject));
  assert.equal(shipped.length, 1);
  assert.match(shipped[0].text, /Tracking number: 1Z999/);
  assert.match(shipped[0].text, /- 6 x Blast hose/);
  assert.equal(odoo.calls.filter((c) => c.method === 'create_invoices').length, 1);
  const wiz = odoo.calls.find((c) => c.model === 'sale.advance.payment.inv' && c.method === 'create');
  assert.equal(wiz.body.vals_list[0].advance_payment_method, 'delivered');
  assert.equal(ctx.posted.filter((p) => p.space === 'spaces/A').length, 1);
});

test('with sending off nothing is drafted, and a dry run changes nothing', async () => {
  const off = await setup({ sendingOn: false });
  const { log } = await syncOrders(off, fakeOdoo(), { since: '2026-12-05T00:00:00Z' });
  assert.equal(off.sent.length, 0);
  assert.match(log[0], /sending is off/);
  const { rows } = await off.db.query("select count(*)::int n from brain.events where kind = 'mail.drafted'");
  assert.equal(rows[0].n, 0);

  const dry = await setup();
  const odoo = fakeOdoo({ picked: true });
  const r = await syncOrders(dry, odoo, { since: '2026-12-05T00:00:00Z', dryRun: true });
  assert.equal(dry.sent.length, 0);
  assert.equal(odoo.calls.filter((c) => c.method === 'create_invoices').length, 0);
  assert.ok(r.log.some((l) => /would send confirmation for S2/.test(l)));
  assert.ok(r.log.some((l) => /would draft the invoice for S2/.test(l)));
});
