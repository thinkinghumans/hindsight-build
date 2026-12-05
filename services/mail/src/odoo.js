// Customer list from Odoo (JSON-RPC with an API key). Read only.
// Machine types and marketing consent are two custom fields on the contact,
// created in Odoo: x_machine_types (comma-separated) and x_marketing_consent (yes/no).
// If a field is missing the contact simply has no machines or no consent on record.

export function odooClient({ url, db, login, apiKey }, fetchImpl = fetch) {
  let uid;
  let id = 0;
  const rpc = async (service, method, args) => {
    const r = await fetchImpl(`${url.replace(/\/$/, '')}/jsonrpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'call', params: { service, method, args }, id: ++id }),
    });
    const out = await r.json();
    if (out.error) throw new Error(`Odoo: ${(out.error.data && out.error.data.message) || out.error.message}`);
    return out.result;
  };
  const call = async (model, method, args, kwargs = {}) => {
    if (!uid) uid = await rpc('common', 'login', [db, login, apiKey]);
    if (!uid) throw new Error('Odoo refused the login');
    return rpc('object', 'execute_kw', [db, uid, apiKey, model, method, args, kwargs]);
  };
  return { call };
}

const PAGE = 500;

async function readAll(odoo, model, domain, fields) {
  const out = [];
  for (let offset = 0; ; offset += PAGE) {
    const rows = await odoo.call(model, 'search_read', [domain], { fields, limit: PAGE, offset });
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}

export function odooProvider(odoo) {
  return {
    async contacts() {
      const have = await odoo.call('res.partner', 'fields_get', [], { attributes: ['type'] });
      const fields = ['name', 'email', 'country_code', 'category_id', 'is_blacklisted']
        .concat(['x_machine_types', 'x_marketing_consent'].filter((f) => have[f]))
        .filter((f) => have[f]);
      const partners = await readAll(odoo, 'res.partner', [['email', '!=', false], ['active', '=', true]], fields);
      const tagIds = [...new Set(partners.flatMap((p) => p.category_id || []))];
      const tags = tagIds.length ? await odoo.call('res.partner.category', 'read', [tagIds], { fields: ['name'] }) : [];
      const tagName = new Map(tags.map((t) => [t.id, t.name]));
      // No Sales app yet means no order dates: everyone counts as never having ordered.
      const orders = await readAll(odoo, 'sale.order', [['state', 'in', ['sale', 'done']]], ['partner_id', 'date_order']).catch(() => []);
      const lastOrder = new Map();
      for (const o of orders) {
        const pid = o.partner_id && o.partner_id[0];
        const d = String(o.date_order || '').slice(0, 10);
        if (pid && d > (lastOrder.get(pid) || '')) lastOrder.set(pid, d);
      }
      return partners.map((p) => ({
        name: p.name,
        email: p.email,
        country: p.country_code || '',
        tags: (p.category_id || []).map((t) => tagName.get(t)).filter(Boolean),
        machines: String(p.x_machine_types || '').split(',').map((s) => s.trim()).filter(Boolean),
        consent: p.x_marketing_consent === true,
        optOut: p.is_blacklisted === true,
        lastOrder: lastOrder.get(p.id) || null,
      }));
    },
  };
}
