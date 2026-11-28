// Tokens of each user (task source, GitHub backup), encrypted in D1.
//
// The key is the Worker secret DATA_KEY: 32 random bytes in base64.
// AES-GCM binds each value to its user and name, so a row copied to another
// user does not decrypt. The API never sends a token back to a device.

import { ApiError, b64ToBytes, bytesToB64 } from './http.js';

export const SECRET_NAMES = ['todoist', 'github'];

async function dataKey(env) {
  if (!env.DATA_KEY) throw new ApiError(500, 'no-data-key', 'The Worker secret DATA_KEY is not set.');
  const raw = b64ToBytes(env.DATA_KEY);
  if (raw.length !== 32) throw new ApiError(500, 'bad-data-key', 'DATA_KEY must be 32 bytes in base64.');
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

const bound = (email, name) => new TextEncoder().encode(`${email}|${name}`);

export async function putSecret(env, email, name, value, now = Date.now()) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: bound(email, name) },
    await dataKey(env),
    new TextEncoder().encode(JSON.stringify(value)),
  );
  await env.DB.prepare(
    `INSERT INTO secrets (email, name, iv, data, updated) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (email, name) DO UPDATE SET iv = excluded.iv, data = excluded.data, updated = excluded.updated`,
  ).bind(email, name, bytesToB64(iv), bytesToB64(new Uint8Array(data)), now).run();
}

export async function getSecret(env, email, name) {
  const row = await env.DB.prepare('SELECT iv, data FROM secrets WHERE email = ? AND name = ?').bind(email, name).first();
  if (!row) return null;
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: b64ToBytes(row.iv), additionalData: bound(email, name) },
    await dataKey(env),
    b64ToBytes(row.data),
  );
  return JSON.parse(new TextDecoder().decode(plain));
}

export async function dropSecret(env, email, name) {
  await env.DB.prepare('DELETE FROM secrets WHERE email = ? AND name = ?').bind(email, name).run();
}

export async function secretNames(env, email) {
  const { results } = await env.DB.prepare('SELECT name FROM secrets WHERE email = ?').bind(email).all();
  return results.map((r) => r.name);
}
