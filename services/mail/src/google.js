// Small Google helpers with no extra packages:
// - check that a request really comes from Google Chat (signed token)
// - get an access token for our service account (to post cards, create Gmail drafts)
// fetchImpl and now() are injectable for tests.

import { createPublicKey, createSign, createVerify } from 'node:crypto';

const CHAT_ISSUER = 'chat@system.gserviceaccount.com';
const CHAT_JWKS = 'https://www.googleapis.com/service_accounts/v1/jwk/chat@system.gserviceaccount.com';

const b64url = (buf) => Buffer.from(buf).toString('base64url');
const fromB64url = (s) => Buffer.from(s, 'base64url');

let jwksCache = { at: 0, keys: [] };

async function chatKeys(fetchImpl, nowMs) {
  if (jwksCache.keys.length && nowMs - jwksCache.at < 3600_000) return jwksCache.keys;
  const r = await fetchImpl(CHAT_JWKS);
  if (!r.ok) throw new Error(`could not load Google Chat keys: ${r.status}`);
  const { keys } = await r.json();
  jwksCache = { at: nowMs, keys };
  return keys;
}

export function _resetKeyCache() { jwksCache = { at: 0, keys: [] }; }

/**
 * Verify the Bearer token Google Chat sends with every event.
 * audience: what the Chat app is set to use (project number, or the endpoint URL).
 * Returns the token's claims, or throws.
 */
export async function verifyChatRequest(authorization, { audience, fetchImpl = fetch, now = () => Date.now() } = {}) {
  if (!audience) throw new Error('no audience set for Chat requests');
  const m = /^Bearer\s+([\w-]+)\.([\w-]+)\.([\w-]+)$/.exec(authorization || '');
  if (!m) throw new Error('no bearer token');
  const header = JSON.parse(fromB64url(m[1]));
  const claims = JSON.parse(fromB64url(m[2]));
  if (header.alg !== 'RS256') throw new Error('unexpected token algorithm');
  const keys = await chatKeys(fetchImpl, now());
  const jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) throw new Error('unknown signing key');
  const ok = createVerify('RSA-SHA256').update(`${m[1]}.${m[2]}`).verify(createPublicKey({ key: jwk, format: 'jwk' }), fromB64url(m[3]));
  if (!ok) throw new Error('bad token signature');
  const t = Math.floor(now() / 1000);
  if (claims.iss !== CHAT_ISSUER) throw new Error('token not from Google Chat');
  if (claims.aud !== audience) throw new Error('token for another app');
  if (typeof claims.exp !== 'number' || claims.exp < t - 60) throw new Error('token expired');
  if (typeof claims.iat === 'number' && claims.iat > t + 300) throw new Error('token from the future');
  return claims;
}

/**
 * Access token for a service account (optionally acting as a Workspace user,
 * which needs domain-wide delegation for those scopes).
 * key: the service account JSON { client_email, private_key }.
 */
export async function serviceToken(key, scopes, { subject, fetchImpl = fetch, now = () => Date.now() } = {}) {
  const iat = Math.floor(now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64url(JSON.stringify({
    iss: key.client_email, scope: scopes.join(' '), aud: 'https://oauth2.googleapis.com/token',
    iat, exp: iat + 3600, ...(subject ? { sub: subject } : {}),
  }));
  const sig = createSign('RSA-SHA256').update(`${header}.${claims}`).sign(key.private_key);
  const r = await fetchImpl('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${header}.${claims}.${b64url(sig)}` }),
  });
  const out = await r.json().catch(() => ({}));
  if (!r.ok || !out.access_token) throw new Error(`Google token refused: ${r.status} ${out.error || ''}`.trim());
  return out.access_token;
}

/** Post a card message into a Chat space as the app. Returns the message (its name lets us update it later). */
export async function postToSpace(token, space, message, { fetchImpl = fetch, threadKey } = {}) {
  const url = new URL(`https://chat.googleapis.com/v1/${space}/messages`);
  if (threadKey) { url.searchParams.set('threadKey', threadKey); url.searchParams.set('messageReplyOption', 'REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD'); }
  const r = await fetchImpl(url, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(message) });
  const out = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Chat post failed: ${r.status} ${(out.error && out.error.message) || ''}`.trim());
  return out;
}
