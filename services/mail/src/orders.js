// Order to cash, the parts the mail layer runs. Odoo holds the orders, stock and
// invoices; this reads it on a schedule and does three things:
//
//   1. An order is confirmed in Odoo      -> order confirmation email (no click)
//   2. Its delivery is marked done        -> shipped notice email (no click)
//   3. Goods have shipped, not invoiced   -> a draft invoice in Odoo, and a note in
//                                            the Accounts space for a person to check
//                                            and post it (invoices never go by themselves)
//
// Only orders confirmed on or after `since` count (ORDER_FLOW_FROM), and never orders
// imported from the old system (origin "Monday SO ..."). Every step is a brain event,
// so a run that repeats does nothing twice.

import { append, eventsFor } from '@hindsight/brain';
import { openCase, draft, send } from './index.js';

const IMPORTED = 'Monday SO %';
const plainName = (p) => String((p && p[1]) || '').replace(/^\[[^\]]*\]\s*/, '');
const qty = (n) => (Number.isInteger(n) ? String(n) : String(Number(n.toFixed(3))));
const odooTime = (d) => new Date(d).toISOString().replace('T', ' ').slice(0, 19);

/** The confirmation email. `skeleton` is the same text without order data, for the policy check. */
export function confirmationEmail(order, lines) {
  const ref = order.client_order_ref ? ` (your reference ${order.client_order_ref})` : '';
  const items = lines.map((l) => `- ${qty(l.qty)} x ${l.name}`).join('\n');
  const parts = [
    'Hello,',
    `Thank you for your order. We have confirmed it as ${order.name}${ref}.`,
    items,
    'We will email you again when it leaves us, with the details. The invoice follows separately.',
    'If anything needs changing, just reply to this email.',
    'Hindsight Solutions Orders',
  ];
  return {
    subject: `Order ${order.name} confirmed`,
    text: parts.join('\n\n'),
    skeleton: parts.filter((p) => p !== items).join('\n\n').replace(order.name, 'ORDER').replace(ref, ''),
  };
}

/** The shipped notice. */
export function shippedEmail(order, picking, lines) {
  const ref = order.client_order_ref ? ` (your reference ${order.client_order_ref})` : '';
  const items = lines.map((l) => `- ${qty(l.qty)} x ${l.name}`).join('\n');
  const tracking = [picking.carrier ? `Carrier: ${picking.carrier}` : '', picking.tracking ? `Tracking number: ${picking.tracking}` : ''].filter(Boolean).join('\n');
  const parts = [
    'Hello,',
    `Your order ${order.name}${ref} has left us.`,
    items,
    tracking,
    'If anything is missing or damaged, just reply to this email.',
    'Hindsight Solutions Orders',
  ].filter(Boolean);
  return {
    subject: `Order ${order.name} is on its way`,
    text: parts.join('\n\n'),
    skeleton: parts.filter((p) => p !== items && p !== tracking).join('\n\n').replace(order.name, 'ORDER').replace(ref, ''),
  };
}

async function readAll(odoo, model, domain, fields) {
  const out = [];
  for (let offset = 0; ; offset += 500) {
    const rows = await odoo.call(model, 'search_read', { domain, fields, limit: 500, offset, order: 'id' });
    out.push(...rows);
    if (rows.length < 500) return out;
  }
}

/** Where the email goes: the order's customer, else its invoice address. */
async function recipient(odoo, order) {
  const ids = [order.partner_id && order.partner_id[0], order.partner_invoice_id && order.partner_invoice_id[0]].filter(Boolean);
  const rows = ids.length ? await odoo.call('res.partner', 'read', { ids, fields: ['email'] }) : [];
  for (const id of ids) {
    const p = rows.find((r) => r.id === id);
    if (p && p.email) return p.email.trim();
  }
  return null;
}

/** The draft for this order and type, if one was made: { id, last } */
async function earlier(db, order, type, extra = {}) {
  const evs = await eventsFor(db, { order, ...extra });
  const drafted = evs.find((e) => e.kind === 'mail.drafted' && e.body && e.body.type === type);
  if (!drafted) return null;
  const mine = evs.filter((e) => e.refs.draft === drafted.refs.draft);
  return { id: drafted.refs.draft, last: mine[mine.length - 1].kind };
}

async function noteOnce(ctx, refs, space, text, log, dryRun) {
  if (dryRun) { log.push(`would note: ${text}`); return; }
  const seen = await eventsFor(ctx.db, refs);
  if (seen.length) return;
  await append(ctx.db, { source: 'odoo', kind: 'order.note', actor: 'auto', refs, body: { text } });
  log.push(text);
  if (space && ctx.postCard) await ctx.postCard(space, { text }).catch(() => {});
}

async function mailOnce(ctx, { order, type, to, email, refsExtra = {} }, dryRun, log) {
  const before = await earlier(ctx.db, order.name, type, refsExtra);
  if (before && before.last === 'mail.sent') return;
  // A draft that a person must click, or one that was discarded, is left to people.
  if (before && before.last !== 'mail.send_failed') return;
  if (dryRun) { log.push(`would send ${type.replace('order_', '')} for ${order.name} to ${to}`); return; }
  let id = before && before.id;
  if (!id) {
    const caseRef = await openCase(ctx, { group: 'orders', refs: { order: order.name }, actor: 'auto' });
    const d = await draft(ctx, {
      type, actor: 'auto', source: 'odoo', caseRef, contact: to,
      refs: { order: order.name, ...refsExtra }, to: [to],
      subject: email.subject, text: email.text, checkText: email.skeleton,
    });
    id = d.id;
    if (d.gate !== 'auto') { log.push(`${order.name}: ${type.replace('order_', '')} held for a person (${d.reasons.join(', ')})`); return; }
  }
  await send(ctx, id, ctx.transport);
  log.push(`sent ${type.replace('order_', '')} for ${order.name}`);
}

/**
 * One pass. ctx: { db, master, config, transport, postCard, spaces: { orders, accounts }, sendingOn }
 * odoo: odooClient. since: Date or ISO string. Returns { log: [lines] }.
 */
export async function syncOrders(ctx, odoo, { since, dryRun = false } = {}) {
  const log = [];
  if (!since) return { log: ['order flow is off (no ORDER_FLOW_FROM)'] };
  // Look back at most 60 days, so the work per run stays small.
  const from = odooTime(Math.max(new Date(since).getTime(), Date.now() - 60 * 864e5));
  const mailing = ctx.sendingOn !== false;
  if (!mailing) log.push('sending is off: emails wait until a Resend key is set');

  const orders = await readAll(odoo, 'sale.order',
    [['state', '=', 'sale'], ['date_order', '>=', from], '|', ['origin', '=', false], ['origin', 'not like', IMPORTED]],
    ['name', 'partner_id', 'partner_invoice_id', 'client_order_ref', 'order_line', 'invoice_status', 'date_order']);
  const byId = new Map(orders.map((o) => [o.id, o]));

  // 1. Confirmations
  const lineIds = orders.flatMap((o) => o.order_line);
  const lines = lineIds.length ? await odoo.call('sale.order.line', 'read', { ids: lineIds, fields: ['order_id', 'product_id', 'product_uom_qty', 'display_type'] }) : [];
  for (const o of orders) {
    const to = await recipient(odoo, o);
    if (!to) { await noteOnce(ctx, { order: o.name, note: 'no_email' }, ctx.spaces && ctx.spaces.orders, `Order ${o.name} (${o.partner_id[1]}) has no email address in Odoo, so no confirmation went out. Add one to the customer and it will go on the next run.`, log, dryRun); continue; }
    if (!mailing) continue;
    const mine = lines.filter((l) => l.order_id[0] === o.id && !l.display_type && l.product_id).map((l) => ({ name: plainName(l.product_id), qty: l.product_uom_qty }));
    await mailOnce(ctx, { order: o, type: 'order_confirmation', to, email: confirmationEmail(o, mine) }, dryRun, log)
      .catch((e) => log.push(`${o.name}: confirmation failed: ${e.message}`));
  }

  // 2. Shipped notices and 3. draft invoices, from deliveries marked done
  const pf = await odoo.call('stock.picking', 'fields_get', { attributes: ['type'] });
  const extra = ['carrier_tracking_ref', 'carrier_id'].filter((f) => pf[f]);
  const picks = orders.length ? await readAll(odoo, 'stock.picking',
    [['picking_type_code', '=', 'outgoing'], ['state', '=', 'done'], ['sale_id', 'in', orders.map((o) => o.id)]],
    ['name', 'sale_id', 'move_ids', 'date_done', ...extra]) : [];
  for (const p of picks) {
    const o = byId.get(p.sale_id[0]);
    const to = await recipient(odoo, o);
    if (to && mailing) {
      const moves = p.move_ids.length ? await odoo.call('stock.move', 'read', { ids: p.move_ids, fields: ['product_id', 'quantity'] }) : [];
      const shipped = moves.filter((m) => m.quantity > 0).map((m) => ({ name: plainName(m.product_id), qty: m.quantity }));
      const email = shippedEmail(o, { tracking: p.carrier_tracking_ref || '', carrier: p.carrier_id ? p.carrier_id[1] : '' }, shipped);
      await mailOnce(ctx, { order: o, type: 'order_shipped', to, email, refsExtra: { picking: p.name } }, dryRun, log)
        .catch((e) => log.push(`${o.name}: shipped notice failed: ${e.message}`));
    }
  }

  // 3. Draft invoices for shipped goods not yet invoiced (re-read: shipping changes the status)
  const shippedOrders = [...new Set(picks.map((p) => p.sale_id[0]))];
  const status = shippedOrders.length ? await odoo.call('sale.order', 'read', { ids: shippedOrders, fields: ['name', 'invoice_status', 'partner_id'] }) : [];
  for (const s of status.filter((x) => x.invoice_status === 'to invoice')) {
    if (dryRun) { log.push(`would draft the invoice for ${s.name}`); continue; }
    try {
      const context = { active_model: 'sale.order', active_ids: [s.id], active_id: s.id };
      const [wiz] = await odoo.call('sale.advance.payment.inv', 'create', { vals_list: [{ advance_payment_method: 'delivered', sale_order_ids: [[6, 0, [s.id]]] }], context });
      await odoo.call('sale.advance.payment.inv', 'create_invoices', { ids: [wiz], context });
      await append(ctx.db, { source: 'odoo', kind: 'odoo.invoice_drafted', actor: 'auto', refs: { order: s.name } });
      const text = `Draft invoice for ${s.name} (${s.partner_id[1]}) is ready in Odoo. Check the VAT and post it, then send it from here.`;
      log.push(text);
      if (ctx.spaces && ctx.spaces.accounts && ctx.postCard) await ctx.postCard(ctx.spaces.accounts, { text }).catch(() => {});
    } catch (e) { log.push(`${s.name}: invoice draft failed: ${e.message}`); }
  }
  return { log };
}
