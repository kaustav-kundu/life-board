// Stand-ins for the cloud parts in Worker tests: D1, Access tokens, Todoist, GitHub.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { b64decode } from '../js/remote.js';
import { bytesToB64, bytesToB64url } from '../worker/src/http.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// D1 on Node's own SQLite, with the same migrations.
export function fakeD1() {
  const db = new DatabaseSync(':memory:');
  const dir = path.join(ROOT, 'worker/migrations');
  for (const f of fs.readdirSync(dir).sort()) db.exec(fs.readFileSync(path.join(dir, f), 'utf8'));
  const stmt = (sql, args) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
  });
  return { prepare: (sql) => stmt(sql, []), sqlite: db };
}

export const TEAM = 'team.cloudflareaccess.com';
export const AUD = 'aud-123';

// An Access team: a key pair, the certs answer, and signed tokens.
export async function fakeAccess() {
  const pair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  );
  const jwk = { ...(await crypto.subtle.exportKey('jwk', pair.publicKey)), kid: 'k1' };
  const enc = (o) => bytesToB64url(new TextEncoder().encode(JSON.stringify(o)));
  async function token(email, extra = {}, key = pair.privateKey) {
    const head = enc({ alg: 'RS256', kid: 'k1', typ: 'JWT' });
    const now = Math.floor(Date.now() / 1000);
    const body = enc({ aud: [AUD], iss: `https://${TEAM}`, email, exp: now + 3600, iat: now, ...extra });
    const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(`${head}.${body}`));
    return `${head}.${body}.${bytesToB64url(new Uint8Array(sig))}`;
  }
  return { token, certs: { keys: [jwk] } };
}

const res = (status, body, headers = {}) => new Response(body === null ? null : JSON.stringify(body), { status, headers });

// Todoist API v1 for one good token.
export function fakeTodoist(token = 'tok-good') {
  const state = {
    tasks: [
      { id: 't1', content: 'Clean the litter', project_id: 'p1', priority: 3, due: { date: '2026-11-27', is_recurring: true }, checked: false },
      { id: 't2', content: 'Send the update', project_id: 'p2', priority: 4, due: null, checked: false },
      { id: 't3', content: 'Someday task', project_id: 'p3', priority: 1, due: null, checked: false },
    ],
    projects: [{ id: 'p1', name: 'Home' }, { id: 'p2', name: 'Work' }, { id: 'p3', name: 'Someday' }],
    calls: [],
    down: false,
  };
  async function fetchFn(url, opts = {}) {
    const method = opts.method || 'GET';
    state.calls.push(`${method} ${url.replace('https://api.todoist.com/api/v1', '')}`);
    if (state.down) throw new TypeError('fetch failed');
    if (opts.headers.Authorization !== `Bearer ${token}`) return res(401, {});
    if (url.includes('/tasks?')) return res(200, { results: state.tasks.filter((t) => !t.checked), next_cursor: null });
    if (url.includes('/projects?')) return res(200, { results: state.projects, next_cursor: null });
    const m = /\/tasks\/(\w+)\/(close|reopen)$/.exec(url);
    if (m) {
      const t = state.tasks.find((x) => x.id === m[1]);
      if (t) t.checked = m[2] === 'close';
      return res(204, null);
    }
    if (url.endsWith('/tasks/quick')) {
      state.tasks.push({ id: `t${state.tasks.length + 1}`, content: JSON.parse(opts.body).text, project_id: 'p1', priority: 1, checked: false });
      return res(200, {});
    }
    return res(404, {});
  }
  return { state, fetchFn, match: (url) => url.startsWith('https://api.todoist.com/') };
}

// GitHub contents API for one repo and one good token.
export function fakeGitHub({ owner = 'me', repo = 'data', token = 'gh-good' } = {}) {
  const files = new Map();
  let n = 0;
  const log = [];
  async function fetchFn(url, opts = {}) {
    const method = opts.method || 'GET';
    const m = new RegExp(`^https://api.github.com/repos/${owner}/${repo}/contents/([^?]+)`).exec(url);
    if (!m) return res(404, {});
    const p = decodeURIComponent(m[1]);
    log.push(`${method} ${p}`);
    if (opts.headers.Authorization !== `Bearer ${token}`) return res(401, {});
    const file = files.get(p);
    if (method === 'GET') return file ? res(200, { content: file.content, sha: file.sha }) : res(404, {});
    const body = JSON.parse(opts.body);
    if (file && body.sha !== file.sha) return res(409, {});
    const sha = `sha${++n}`;
    files.set(p, { content: body.content, sha });
    return res(200, { content: { sha } });
  }
  return { files, log, fetchFn, match: (url) => url.startsWith('https://api.github.com/'), read: (p) => JSON.parse(b64decode(files.get(p).content)) };
}

// One fetch for the Worker that sends each call to the right stand-in.
export function routeFetch(access, ...services) {
  return async (url, opts = {}) => {
    if (url === `https://${TEAM}/cdn-cgi/access/certs`) return res(200, access.certs);
    for (const s of services) if (s.match(url)) return s.fetchFn(url, opts);
    throw new Error(`No stand-in for ${url}`);
  };
}

export function testEnv(db, extra = {}) {
  return {
    DB: db,
    DATA_KEY: bytesToB64(crypto.getRandomValues(new Uint8Array(32))),
    ACCESS_TEAM: TEAM,
    ACCESS_AUD: AUD,
    ASSETS: { fetch: async () => new Response('the board page') },
    ...extra,
  };
}
