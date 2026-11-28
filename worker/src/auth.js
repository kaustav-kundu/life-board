// Who calls the API.
//
// Cloudflare Access signs the user in (Google or an email code) before a request
// reaches the Worker. Access adds a signed token (a JWT) in the header
// Cf-Access-Jwt-Assertion. The Worker checks the signature with the public keys
// of the Access team, then checks the audience, the issuer, and the time.
// The user is the email in the token, in lower case.
//
// Settings (Worker vars):
//   ACCESS_TEAM     the team domain, for example "myteam.cloudflareaccess.com"
//   ACCESS_AUD      the audience tag of the Access application
//   ALLOWED_EMAILS  optional. A list with commas. Other emails get 403.
//   DEV_USER        only for `wrangler dev`. Applies only to localhost.

import { ApiError, b64urlToBytes } from './http.js';

const KEY_TTL_MS = 3600 * 1000;
const keyCache = new Map(); // team -> { at, keys: Map(kid -> CryptoKey) }

function part(s) {
  return JSON.parse(new TextDecoder().decode(b64urlToBytes(s)));
}

async function teamKeys(team, fetchFn, now, force = false) {
  const hit = keyCache.get(team);
  if (hit && !force && now - hit.at < KEY_TTL_MS) return hit.keys;
  const res = await fetchFn(`https://${team}/cdn-cgi/access/certs`);
  if (!res.ok) throw new ApiError(503, 'auth-keys', 'The sign-in keys are not available.');
  const body = await res.json();
  const keys = new Map();
  for (const jwk of body.keys || []) {
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    keys.set(jwk.kid, key);
  }
  keyCache.set(team, { at: now, keys });
  return keys;
}

export function clearKeyCache() {
  keyCache.clear();
}

// Returns the email in a valid token. Throws ApiError 401 for a token that is not valid.
export async function verifyAccessJwt(token, env, { fetchFn = fetch, now = Date.now() } = {}) {
  const bad = (why) => new ApiError(401, 'auth', `Sign-in token: ${why}`);
  if (!env.ACCESS_TEAM || !env.ACCESS_AUD) throw new ApiError(500, 'auth-config', 'ACCESS_TEAM and ACCESS_AUD are not set.');
  const parts = String(token).split('.');
  if (parts.length !== 3) throw bad('bad form');
  let header;
  let payload;
  try {
    header = part(parts[0]);
    payload = part(parts[1]);
  } catch {
    throw bad('bad form');
  }
  if (header.alg !== 'RS256') throw bad('bad algorithm');
  let keys = await teamKeys(env.ACCESS_TEAM, fetchFn, now);
  if (!keys.has(header.kid)) keys = await teamKeys(env.ACCESS_TEAM, fetchFn, now, true); // the keys rotate
  const key = keys.get(header.kid);
  if (!key) throw bad('unknown key');
  const ok = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    key,
    b64urlToBytes(parts[2]),
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
  );
  if (!ok) throw bad('bad signature');
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!aud.includes(env.ACCESS_AUD)) throw bad('wrong audience');
  if (payload.iss !== `https://${env.ACCESS_TEAM}`) throw bad('wrong issuer');
  const sec = Math.floor(now / 1000);
  if (!payload.exp || payload.exp < sec) throw bad('expired');
  if (payload.nbf && payload.nbf > sec + 60) throw bad('not valid yet');
  if (!payload.email) throw bad('no email');
  return String(payload.email).toLowerCase();
}

function allowed(env, email) {
  const list = String(env.ALLOWED_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  return !list.length || list.includes(email);
}

// The email of the person who sends the request.
export async function userOf(request, env, deps = {}) {
  const host = new URL(request.url).hostname;
  if (env.DEV_USER && (host === 'localhost' || host === '127.0.0.1')) return String(env.DEV_USER).toLowerCase();
  const token = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!token) throw new ApiError(401, 'auth', 'Not signed in.');
  const email = await verifyAccessJwt(token, env, deps);
  if (!allowed(env, email)) throw new ApiError(403, 'not-allowed', 'This email has no access.');
  return email;
}
