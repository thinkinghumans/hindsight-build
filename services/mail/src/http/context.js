// Runtime context for the deployed service: database pool, master key, config,
// transports, customer list and Chat poster. Everything comes from environment
// variables (set from Doppler). Nothing is logged.

import pg from 'pg';
import { masterKeyFrom } from '@hindsight/brain';
import { resendTransport, resendBatchTransport } from '../index.js';
import { listProvider } from '../audience.js';
import { odooClient, odooProvider } from '../odoo.js';
import { serviceToken, postToSpace } from '../google.js';

let pool;
let cached;

const list = (v) => String(v || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const off = async () => { throw new Error('Sending is not switched on yet (no Resend key).'); };

export function context(env = process.env) {
  if (cached) return cached;
  if (!env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
  pool = pool || new pg.Pool({ connectionString: env.DATABASE_URL, max: 3 });
  const odoo = env.ODOO_URL && env.ODOO_DB && env.ODOO_API_KEY
    ? odooClient({ url: env.ODOO_URL, db: env.ODOO_DB, apiKey: env.ODOO_API_KEY })
    : null;
  const key = env.GOOGLE_SERVICE_ACCOUNT_JSON ? JSON.parse(env.GOOGLE_SERVICE_ACCOUNT_JSON) : null;
  cached = {
    db: pool,
    master: env.BRAIN_MASTER_KEY ? masterKeyFrom(env.BRAIN_MASTER_KEY) : null,
    config: {
      domain: env.MAIL_DOMAIN || 'hindsightsolutions.com',
      brand: 'Hindsight Solutions',
      footer: env.MAIL_FOOTER || 'Hindsight Solutions',
      postalAddress: env.POSTAL_ADDRESS || '',
      baseUrl: env.BASE_URL || 'https://hindsight-mail.vercel.app',
      logoUrl: env.LOGO_URL || '',
      website: env.WEBSITE_URL || 'https://hindsightsolutions.com',
      owners: list(env.OWNERS),
      ownerName: env.OWNER_NAME || 'the owner',
    },
    // Sending stays off until a Resend key is set for this service.
    transport: env.RESEND_API_KEY ? resendTransport(env.RESEND_API_KEY) : off,
    batchTransport: env.RESEND_API_KEY ? resendBatchTransport(env.RESEND_API_KEY) : off,
    contacts: odoo ? odooProvider(odoo) : listProvider([]),
    contactsConnected: Boolean(odoo),
    postCard: async (space, message) => {
      if (!key) throw new Error('no Google service account');
      const token = await serviceToken(key, ['https://www.googleapis.com/auth/chat.bot']);
      return postToSpace(token, space, message);
    },
    chatAudience: env.CHAT_AUDIENCE,
    sendingOn: Boolean(env.RESEND_API_KEY),
    spaces: { orders: env.CHAT_SPACE_ORDERS, accounts: env.CHAT_SPACE_ACCOUNTS },
    // Order emails and draft invoices start from this time (ISO). Unset: the order flow is off.
    orderFlowFrom: env.ORDER_FLOW_FROM || '',
    odoo,
  };
  return cached;
}
