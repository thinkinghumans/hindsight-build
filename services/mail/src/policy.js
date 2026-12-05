// Who owns which mail, what may go without a click, and what needs the owner.
// Decided by the owner on 5 Dec 2026.

// Which Google Group owns which kind of conversation.
export const GROUPS = {
  orders: 'Orders, quotes, stock, delivery and shipping',
  support: 'Machines, faults, service visits, spare parts help, service reports',
  accounts: 'Invoices, payments, statements, credit and refunds',
  hello: 'General questions, the website form, anything not yet sorted',
};

// Each email type: its Group, and whether it may go with no person's click.
// Only three types may go automatically: acknowledgement, order confirmation, shipped notice.
export const TYPES = {
  acknowledgement:    { group: null,       auto: true },  // sent from the Group the customer wrote to
  order_confirmation: { group: 'orders',   auto: true, needs: ['order'] },
  order_shipped:      { group: 'orders',   auto: true, needs: ['order'] },
  reply:              { group: null,       auto: false }, // the case's Group
  quote:              { group: 'orders',   auto: false, owner: true },
  invoice:            { group: 'accounts', auto: false, needs: ['invoice'] },
  payment_reminder:   { group: 'accounts', auto: false },
  visit_booked:       { group: 'support',  auto: false },
  service_report:     { group: 'support',  auto: false },
};

// Free text (written by a person or the AI) is checked for prices, dates or
// promises, and credit. Any hit means only the owner may approve it.
const CHECKS = [
  ['price', /(?:[$€£]\s?\d)|(?:\b\d[\d,.\s]*\s?(?:usd|eur|gbp|huf|ft|dollars?|euros?)\b)|(?:\b(?:usd|eur|gbp|huf)\s?\d)/i],
  ['price', /\b(?:price[sd]?|pricing|cost[s]?|quote[ds]?|per unit|unit price|\d+\s?%\s?off)\b/i],
  ['date', /\b(?:deliver(?:y|ed|s)?|ship(?:s|ped|ping)?|dispatch(?:ed)?|arrive[s]?|ready|install(?:ed)?)\b[^.\n]{0,40}\b(?:by|on|within|before|next|this)\b/i],
  ['date', /\b(?:within|in)\s\d+\s(?:working\s|business\s)?(?:days?|weeks?|months?)\b/i],
  ['date', /\b(?:lead time|eta|guarantee[ds]?|promise[ds]?)\b/i],
  ['date', /\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}[/.]\d{1,2}(?:[/.]\d{2,4})?\b/],
  ['date', /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s\d{1,2}\b|\b\d{1,2}\s(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/i],
  ['credit', /\b(?:credit(?:\snote)?|refund(?:ed|s)?|discount(?:ed|s)?|waive[ds]?|write[- ]?off|free of charge|no charge|payment terms|net\s?\d{1,3})\b/i],
];

/** Returns the list of reasons (price, date, credit) found in free text. */
export function ownerReasons(...texts) {
  const t = texts.filter(Boolean).join('\n');
  const found = new Set();
  for (const [reason, re] of CHECKS) if (re.test(t)) found.add(reason);
  return [...found];
}

/**
 * Decide how a draft may be sent.
 * Returns { group, gate: 'auto' | 'click' | 'owner', reasons }.
 */
export function decide({ type, group, refs = {}, subject, text }) {
  const spec = TYPES[type];
  if (!spec) throw new Error(`unknown email type: ${type}`);
  const g = spec.group || group;
  if (!GROUPS[g]) throw new Error(`no Group for ${type}: ${g}`);
  for (const r of spec.needs || []) if (!refs[r]) throw new Error(`${type} needs a ${r} link`);
  const reasons = ownerReasons(subject, text);
  if (spec.owner) reasons.unshift('type');
  if (reasons.length) return { group: g, gate: 'owner', reasons: [...new Set(reasons)] };
  return { group: g, gate: spec.auto ? 'auto' : 'click', reasons: [] };
}
