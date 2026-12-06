// Customer list from Odoo, read only, over Odoo's JSON-2 API (Odoo 19+; the older
// JSON-RPC and XML-RPC endpoints go away on Odoo Online in winter 2027).
//
// Custom set-up in the Hindsight database (made 5 Dec 2026):
//   x_hs_machine        Machines: x_name (serial), x_type (postpro3d|sfx|sf50|sf100|dp|dpx|sb|other),
//                       x_install_year, x_partner_id (owner), x_notes, x_active
//   res.partner fields  x_machine_ids (the owner's machines), x_marketing_consent (on by default)
// Anything missing simply counts as "none on record".

export function odooClient({ url, db, apiKey }, fetchImpl = fetch) {
  const base = url.replace(/\/$/, '');
  const call = async (model, method, body = {}) => {
    const r = await fetchImpl(`${base}/json/2/${model}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `bearer ${apiKey}`, 'X-Odoo-Database': db },
      body: JSON.stringify(body),
    });
    const text = await r.text();
    let out;
    try { out = text ? JSON.parse(text) : null; } catch { out = null; }
    if (!r.ok) throw new Error(`Odoo ${r.status}: ${(out && (out.message || out.name)) || text.slice(0, 200)}`);
    return out;
  };
  return { call };
}

const PAGE = 500;

async function readAll(odoo, model, domain, fields, extra = {}) {
  const out = [];
  for (let offset = 0; ; offset += PAGE) {
    const rows = await odoo.call(model, 'search_read', { domain, fields, limit: PAGE, offset, order: 'id', ...extra });
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}

export const MACHINE_TYPES = { postpro3d: 'PostPro3D', sfx: 'SFX', sf50: 'SF50', sf100: 'SF100', dp: 'PostPro DP', dpx: 'DPX', sb: 'PostPro SB', other: 'Other' };

export function odooProvider(odoo) {
  return {
    async contacts() {
      const have = await odoo.call('res.partner', 'fields_get', { attributes: ['type'] });
      const fields = ['name', 'email', 'country_code', 'category_id', 'is_blacklisted', 'x_marketing_consent', 'x_machine_types'].filter((f) => have[f]);
      // Customers only: never our own company, its addresses or the people who log in to Odoo.
      const own = (await odoo.call('res.company', 'search_read', { domain: [], fields: ['partner_id'] })).map((c) => c.partner_id && c.partner_id[0]).filter(Boolean);
      const partners = await readAll(odoo, 'res.partner', [['email', '!=', false], ['active', '=', true], ['user_ids', '=', false], ['commercial_partner_id', 'not in', own]], fields);

      const tagIds = [...new Set(partners.flatMap((p) => p.category_id || []))];
      const tags = tagIds.length ? await odoo.call('res.partner.category', 'read', { ids: tagIds, fields: ['name'] }) : [];
      const tagName = new Map(tags.map((t) => [t.id, t.name]));

      // Machines from the Machines list; a company's machines also count for the people at that company.
      const machines = have.x_machine_ids
        ? await readAll(odoo, 'x_hs_machine', [['x_active', '=', true], ['x_partner_id', '!=', false]], ['x_type', 'x_partner_id'])
        : [];
      const owned = new Map();
      for (const m of machines) {
        const pid = m.x_partner_id[0];
        const label = MACHINE_TYPES[m.x_type] || 'Other';
        owned.set(pid, [...new Set([...(owned.get(pid) || []), label])]);
      }
      const parents = machines.length
        ? new Map((await readAll(odoo, 'res.partner', [['id', 'in', partners.map((p) => p.id)]], ['commercial_partner_id'])).map((p) => [p.id, p.commercial_partner_id && p.commercial_partner_id[0]]))
        : new Map();

      // No Sales app means no order dates: everyone counts as never having ordered.
      const orders = await readAll(odoo, 'sale.order', [['state', '=', 'sale']], ['partner_id', 'date_order']).catch(() => []);
      const lastOrder = new Map();
      for (const o of orders) {
        const pid = o.partner_id && o.partner_id[0];
        const d = String(o.date_order || '').slice(0, 10);
        if (pid && d > (lastOrder.get(pid) || '')) lastOrder.set(pid, d);
      }

      return partners.map((p) => {
        const company = parents.get(p.id);
        const fromList = [...(owned.get(p.id) || []), ...(company && company !== p.id ? owned.get(company) || [] : [])];
        const typed = String(p.x_machine_types || '').split(',').map((s) => s.trim()).filter(Boolean);
        return {
          name: p.name,
          email: p.email,
          country: p.country_code || '',
          tags: (p.category_id || []).map((t) => tagName.get(t)).filter(Boolean),
          machines: [...new Set([...fromList, ...typed])],
          consent: p.x_marketing_consent === true,
          optOut: p.is_blacklisted === true,
          lastOrder: lastOrder.get(p.id) || lastOrder.get(company) || null,
        };
      });
    },
  };
}
