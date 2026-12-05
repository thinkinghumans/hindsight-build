// Runtime context for the deployed service: database pool, master key, config, transport.
// Everything comes from environment variables (set from Doppler). Nothing is logged.

import pg from 'pg';
import { masterKeyFrom } from '@hindsight/brain';
import { resendTransport } from '../index.js';

let pool;
let cached;

const list = (v) => String(v || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);

export function context(env = process.env) {
  if (cached) return cached;
  if (!env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
  pool = pool || new pg.Pool({ connectionString: env.DATABASE_URL, max: 3 });
  cached = {
    db: pool,
    master: env.BRAIN_MASTER_KEY ? masterKeyFrom(env.BRAIN_MASTER_KEY) : null,
    config: {
      domain: env.MAIL_DOMAIN || 'hindsightsolutions.com',
      brand: 'Hindsight Solutions',
      footer: env.MAIL_FOOTER || 'Hindsight Solutions',
      owners: list(env.OWNERS),
      ownerName: env.OWNER_NAME || 'the owner',
    },
    // Sending stays off until a Resend key is set for this service.
    transport: env.RESEND_API_KEY
      ? resendTransport(env.RESEND_API_KEY)
      : async () => { throw new Error('Sending is not switched on yet.'); },
    chatAudience: env.CHAT_AUDIENCE,
  };
  return cached;
}
