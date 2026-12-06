// Dry run: who a group email would reach, from the live Odoo customer list.
// Prints counts and reasons only, never names or addresses. Sends nothing, writes nothing.
//   doppler run -p hindsight-build -c prd -- node scripts/audience.mjs [kind] [filters as JSON]
//   e.g. node scripts/audience.mjs news '{"countries":"US"}'
//        node scripts/audience.mjs service '{"machines":"SF100"}'
import { PGlite } from '@electric-sql/pglite';
import { migrate } from '@hindsight/brain';
import { buildAudience } from '../services/mail/src/audience.js';
import { odooClient, odooProvider } from '../services/mail/src/odoo.js';

const { ODOO_URL, ODOO_DB, ODOO_API_KEY } = process.env;
if (!ODOO_URL || !ODOO_DB || !ODOO_API_KEY) { console.error('ODOO_URL, ODOO_DB and ODOO_API_KEY are needed (run through doppler run)'); process.exit(1); }
const kind = process.argv[2] || 'news';
const filters = process.argv[3] ? JSON.parse(process.argv[3]) : {};

// An empty local brain: the dry run ignores unsubscribes recorded in the live brain.
const db = new PGlite();
await migrate(db);
const provider = odooProvider(odooClient({ url: ODOO_URL, db: ODOO_DB, apiKey: ODOO_API_KEY }));
const all = await provider.contacts();
const a = await buildAudience(db, { contacts: async () => all }, filters, { kind });
const machines = {};
for (const c of all) for (const m of c.machines) machines[m] = (machines[m] || 0) + 1;
console.log(JSON.stringify({ kind, filters, contactsWithEmail: all.length, merged: a.merged, matched: a.total, wouldGet: a.recipients.length, leftOut: a.excluded, contactsByMachineType: machines }, null, 2));
