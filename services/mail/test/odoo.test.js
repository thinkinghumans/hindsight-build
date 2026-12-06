import { test } from 'node:test';
import assert from 'node:assert/strict';
import { odooClient, odooProvider } from '../src/odoo.js';

// A tiny fake Odoo that answers JSON-2 calls from fixed tables.
function fakeOdoo() {
  const partners = [
    { id: 10, name: 'Acme Corp', email: 'orders@acme.test', country_code: 'US', category_id: [1], is_blacklisted: false, x_marketing_consent: true, commercial_partner_id: [10, 'Acme Corp'] },
    { id: 11, name: 'Ann Lee', email: 'ann@acme.test', country_code: 'US', category_id: [], is_blacklisted: false, x_marketing_consent: true, commercial_partner_id: [10, 'Acme Corp'] },
    { id: 12, name: 'Dirk Weber', email: 'dirk@de.test', country_code: 'DE', category_id: [], is_blacklisted: true, x_marketing_consent: false, commercial_partner_id: [12, 'Dirk Weber'] },
  ];
  const machines = [
    { id: 1, x_type: 'sf100', x_partner_id: [10, 'Acme Corp'] },
    { id: 2, x_type: 'sfx', x_partner_id: [12, 'Dirk Weber'] },
  ];
  const calls = [];
  const fetchImpl = async (url, init) => {
    const [, model, method] = new URL(url).pathname.match(/^\/json\/2\/([^/]+)\/([^/]+)$/);
    const body = JSON.parse(init.body);
    calls.push({ model, method, body, headers: init.headers });
    const pick = (rows) => rows.slice(body.offset || 0, (body.offset || 0) + (body.limit || 1e9));
    let out;
    if (method === 'fields_get') out = Object.fromEntries(['name', 'email', 'country_code', 'category_id', 'is_blacklisted', 'x_marketing_consent', 'x_machine_ids', 'commercial_partner_id'].map((f) => [f, { type: 'x' }]));
    else if (model === 'res.partner') out = pick(partners);
    else if (model === 'res.company') out = [{ id: 1, partner_id: [1, 'Us'] }];
    else if (model === 'res.partner.category') out = [{ id: 1, name: 'Distributor' }];
    else if (model === 'x_hs_machine') out = pick(machines);
    else if (model === 'sale.order') out = [{ partner_id: [10, 'Acme Corp'], date_order: '2026-03-01 10:00:00' }];
    else return new Response(JSON.stringify({ name: 'odoo.exceptions.MissingError', message: 'no such model' }), { status: 404 });
    return new Response(JSON.stringify(out), { status: 200 });
  };
  return { client: odooClient({ url: 'https://x.odoo.test/', db: 'x', apiKey: 'k' }, fetchImpl), calls };
}

test('Odoo contacts carry machines from the Machines list, company machines included', async () => {
  const { client, calls } = fakeOdoo();
  const list = await odooProvider(client).contacts();
  const by = Object.fromEntries(list.map((c) => [c.email, c]));
  assert.deepEqual(by['orders@acme.test'].machines, ['SF100']);
  assert.deepEqual(by['ann@acme.test'].machines, ['SF100']); // works at Acme
  assert.equal(by['ann@acme.test'].lastOrder, '2026-03-01'); // Acme's order
  assert.deepEqual(by['orders@acme.test'].tags, ['Distributor']);
  assert.equal(by['dirk@de.test'].optOut, true);
  assert.equal(by['dirk@de.test'].consent, false);
  assert.equal(calls[0].headers.Authorization, 'bearer k');
  const q = calls.find((c) => c.model === 'res.partner' && c.method === 'search_read');
  assert.deepEqual(q.body.domain.slice(2), [['user_ids', '=', false], ['commercial_partner_id', 'not in', [1]]]);
  assert.equal(calls[0].headers['X-Odoo-Database'], 'x');
});

test('Odoo errors come back with the status and message', async () => {
  const c = odooClient({ url: 'https://x.odoo.test', db: 'x', apiKey: 'k' }, async () => new Response(JSON.stringify({ message: 'Access Denied' }), { status: 401 }));
  await assert.rejects(c.call('res.partner', 'search_read', {}), /Odoo 401: Access Denied/);
});
