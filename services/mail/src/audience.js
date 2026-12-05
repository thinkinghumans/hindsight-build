// Who gets a group email. Contacts come from a provider (Odoo in production,
// a plain list in tests); filters pick them; the rules then remove anyone who
// must not get it. Every removal has a reason, shown before anyone approves.

import { contactKey } from './inbound.js';

// EU and EEA countries, plus the UK and Switzerland: group email to these
// needs recorded consent (GDPR and the e-Privacy rules), unless it is a service notice.
export const CONSENT_COUNTRIES = new Set([
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU',
  'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE', 'IS', 'LI', 'NO', 'GB', 'CH',
]);

export const KINDS = {
  news: 'News and offers (marketing)',
  service: 'Service notice to owners of a machine (safety, parts, software)',
};

const up = (v) => String(v || '').trim().toUpperCase();
const low = (v) => String(v || '').trim().toLowerCase();
const listOf = (v) => (Array.isArray(v) ? v : String(v || '').split(',')).map((s) => String(s).trim()).filter(Boolean);

/**
 * Filters, all optional; within one filter any value matches, across filters all must match.
 *   countries:    ['US', 'CA']          ISO country codes
 *   notCountries: ['HU']
 *   machines:     ['Hindsight 600']    machine types the customer owns
 *   tags:         ['distributor']
 *   orderedSince: '2025-01-01'          last order on or after this date
 *   notOrderedSince: '2026-01-01'       no order since this date (lapsed customers)
 */
export function normalizeFilters(f = {}) {
  return {
    countries: listOf(f.countries).map(up),
    notCountries: listOf(f.notCountries).map(up),
    machines: listOf(f.machines),
    tags: listOf(f.tags),
    orderedSince: f.orderedSince || null,
    notOrderedSince: f.notOrderedSince || null,
  };
}

export function matches(c, f) {
  const country = up(c.country);
  if (f.countries.length && !f.countries.includes(country)) return false;
  if (f.notCountries.length && f.notCountries.includes(country)) return false;
  const machines = (c.machines || []).map(low);
  if (f.machines.length && !f.machines.some((m) => machines.includes(low(m)))) return false;
  const tags = (c.tags || []).map(low);
  if (f.tags.length && !f.tags.some((t) => tags.includes(low(t)))) return false;
  if (f.orderedSince && !(c.lastOrder && c.lastOrder >= f.orderedSince)) return false;
  if (f.notOrderedSince && c.lastOrder && c.lastOrder >= f.notOrderedSince) return false;
  return true;
}

/** Contact keys of everyone who unsubscribed (from the brain; never undone by a later import). */
export async function unsubscribed(db) {
  const { rows } = await db.query("select distinct refs->>'contact' as k from brain.events where kind = 'contact.unsubscribed'");
  return new Set(rows.map((r) => r.k));
}

/**
 * Build the audience. Returns { recipients, excluded: { reason: count }, total }.
 * recipients: [{ key, email, name, firstName, country }] sorted by key, so batches are stable.
 */
export async function buildAudience(db, provider, filters, { kind = 'news' } = {}) {
  if (!KINDS[kind]) throw new Error(`unknown group email kind: ${kind}`);
  const f = normalizeFilters(filters);
  const contacts = mergeDuplicates(await provider.contacts());
  const optedOut = await unsubscribed(db);
  const excluded = {};
  const out = new Map();
  const skip = (why) => { excluded[why] = (excluded[why] || 0) + 1; };
  let total = 0;
  for (const c of contacts) {
    if (!matches(c, f)) continue;
    total += 1;
    const email = low(c.email);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { skip('no valid email'); continue; }
    const key = contactKey(email);
    if (optedOut.has(key) || c.optOut) { skip('unsubscribed'); continue; }
    if (c.bounced) { skip('address bounced'); continue; }
    if (kind === 'news' && CONSENT_COUNTRIES.has(up(c.country)) && !c.consent) { skip('EU, UK or Swiss contact without consent'); continue; }
    if (kind === 'service' && !(c.machines || []).length) { skip('owns no machine on record'); continue; }
    const name = String(c.name || '').trim();
    out.set(key, { key, email, name, firstName: name.split(/\s+/)[0] || '', country: up(c.country) });
  }
  const recipients = [...out.values()].sort((a, b) => (a.key < b.key ? -1 : 1));
  return { recipients, excluded, total, merged: contacts.merged };
}

/**
 * One person can be in Odoo twice. Merge records with the same address first, so a
 * filter sees everything known about them: all machines and tags, the latest order,
 * and the strictest flags (any opt-out or bounce wins; consent only if a record has it).
 */
export function mergeDuplicates(list) {
  const byEmail = new Map();
  const out = [];
  let merged = 0;
  for (const c of list) {
    const email = low(c.email);
    const seen = email && byEmail.get(email);
    if (!seen) { const copy = { ...c, machines: [...(c.machines || [])], tags: [...(c.tags || [])] }; if (email) byEmail.set(email, copy); out.push(copy); continue; }
    merged += 1;
    seen.machines = [...new Set([...seen.machines, ...(c.machines || [])])];
    seen.tags = [...new Set([...seen.tags, ...(c.tags || [])])];
    if ((c.lastOrder || '') > (seen.lastOrder || '')) seen.lastOrder = c.lastOrder;
    seen.optOut = Boolean(seen.optOut || c.optOut);
    seen.bounced = Boolean(seen.bounced || c.bounced);
    seen.consent = Boolean(seen.consent || c.consent);
    seen.country = seen.country || c.country;
    seen.name = seen.name || c.name;
  }
  out.merged = merged;
  return out;
}

/** A fixed list of contacts (tests, or a one-off upload). */
export const listProvider = (list) => ({ contacts: async () => list });
