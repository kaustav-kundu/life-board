import test from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../worker/src/app.js';
import { clearKeyCache } from '../worker/src/auth.js';
import { runBackups } from '../worker/src/backup.js';
import { getSecret } from '../worker/src/secrets.js';
import { Store } from '../js/store.js';
import { WorkerRemote } from '../js/remote.js';
import { fakeAccess, fakeD1, fakeGitHub, fakeTodoist, routeFetch, testEnv } from './fake-cloud.js';

const BOARD = 'https://board.example.com';

async function setup(envExtra = {}) {
  clearKeyCache();
  const access = await fakeAccess();
  const todoist = fakeTodoist();
  const github = fakeGitHub();
  const fetchFn = routeFetch(access, todoist, github);
  const env = testEnv(fakeD1(), envExtra);
  const tokens = {};
  // Call the Worker as a signed-in user.
  async function call(email, method, path, body, headers = {}) {
    if (email && !tokens[email]) tokens[email] = await access.token(email);
    const h = { ...headers };
    if (email) h['Cf-Access-Jwt-Assertion'] = tokens[email];
    if (body !== undefined) h['Content-Type'] = h['Content-Type'] || 'application/json';
    const req = new Request(`${BOARD}/api/${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    const r = await handle(req, env, { fetchFn });
    const text = await r.text();
    return { status: r.status, headers: r.headers, text, body: text ? JSON.parse(text) : null };
  }
  return { env, access, todoist, github, fetchFn, call };
}

const A = 'Alex@Example.com';
const B = 'partner@example.com';

test('auth: only a valid Access token gets in', async () => {
  const s = await setup();
  assert.equal((await s.call(null, 'GET', 'me')).status, 401);
  const me = await s.call(A, 'GET', 'me');
  assert.equal(me.status, 200);
  assert.equal(me.body.email, 'alex@example.com');

  const other = await fakeAccess(); // a token signed by another key
  const forged = await other.token(A);
  assert.equal((await s.call(null, 'GET', 'me', undefined, { 'Cf-Access-Jwt-Assertion': forged })).status, 401);
  for (const extra of [{ aud: ['other-aud'] }, { exp: 10 }, { iss: 'https://evil.example' }]) {
    const t = await s.access.token(A, extra);
    assert.equal((await s.call(null, 'GET', 'me', undefined, { 'Cf-Access-Jwt-Assertion': t })).status, 401, JSON.stringify(extra));
  }
});

test('auth: ALLOWED_EMAILS limits users, and DEV_USER works only on localhost', async () => {
  const s = await setup({ ALLOWED_EMAILS: 'alex@example.com', DEV_USER: 'dev@example.com' });
  assert.equal((await s.call(A, 'GET', 'me')).status, 200);
  assert.equal((await s.call(B, 'GET', 'me')).status, 403);
  // DEV_USER on a public host: ignored, so no token means 401.
  assert.equal((await s.call(null, 'GET', 'me')).status, 401);
  const local = await handle(new Request('http://localhost:8787/api/me'), s.env, { fetchFn: s.fetchFn });
  assert.equal((await local.json()).email, 'dev@example.com');
});

test('files: versions, conflicts, ETag, and path rules', async () => {
  const { call } = await setup();
  assert.equal((await call(A, 'GET', 'files/config.json')).status, 404);
  assert.deepEqual((await call(A, 'PUT', 'files/config.json', { data: { v: 1 }, base: null })).body, { version: 1 });
  assert.equal((await call(A, 'PUT', 'files/config.json', { data: { v: 2 }, base: null })).status, 409);
  assert.deepEqual((await call(A, 'PUT', 'files/config.json', { data: { v: 2 }, base: 1 })).body, { version: 2 });
  assert.equal((await call(A, 'PUT', 'files/config.json', { data: { v: 3 }, base: 1 })).status, 409);
  const got = await call(A, 'GET', 'files/config.json');
  assert.deepEqual(got.body, { data: { v: 2 }, version: 2 });
  assert.equal((await call(A, 'GET', 'files/config.json', undefined, { 'If-None-Match': got.headers.get('etag') })).status, 304);
  for (const bad of ['files/../x', 'files/habits/2026-13.json', 'files/notes.txt']) {
    assert.equal((await call(A, 'GET', bad)).status, 404, bad);
  }
  assert.equal((await call(A, 'PUT', 'files/habits/2026-11.json', { data: [1], base: null })).status, 400);
});

test('files: writes from another site or without JSON are refused', async () => {
  const { call } = await setup();
  assert.equal((await call(A, 'PUT', 'files/config.json', { data: {}, base: null }, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await call(A, 'PUT', 'files/config.json', { data: {}, base: null }, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await call(A, 'PUT', 'files/config.json', { data: {}, base: null }, { Origin: BOARD })).status, 200);
});

test('users are kept apart: files, secrets, tasks, widget', async () => {
  const s = await setup();
  await s.call(A, 'PUT', 'files/config.json', { data: { habits: [{ id: 'walk', name: 'Walk' }] }, base: null });
  await s.call(A, 'PUT', 'secrets/todoist', { token: 'tok-good' });
  assert.equal((await s.call(B, 'GET', 'files/config.json')).status, 404);
  const meB = await s.call(B, 'GET', 'me');
  assert.deepEqual([meB.body.secrets, meB.body.source], [[], null]);
  assert.deepEqual((await s.call(B, 'GET', 'tasks')).body, { source: null, lists: [], tasks: [] });
  // B writes the same path. A's file stays as it is.
  await s.call(B, 'PUT', 'files/config.json', { data: { habits: [] }, base: null });
  assert.equal((await s.call(A, 'GET', 'files/config.json')).body.data.habits.length, 1);
});

test('secrets: checked, encrypted, bound to the user, never sent back', async () => {
  const s = await setup();
  assert.equal((await s.call(A, 'PUT', 'secrets/todoist', { token: 'tok-bad' })).status, 400);
  assert.equal((await s.call(A, 'PUT', 'secrets/todoist', { token: 'tok-good' })).status, 200);
  assert.equal((await s.call(A, 'PUT', 'secrets/github', { owner: 'me', repo: 'data', token: 'gh-good' })).status, 200);
  assert.equal((await s.call(A, 'PUT', 'secrets/github', { owner: 'me', repo: 'data', token: 'gh-bad' })).status, 400);
  assert.equal((await s.call(A, 'PUT', 'secrets/other', { token: 'x' })).status, 404);

  const me = await s.call(A, 'GET', 'me');
  assert.deepEqual(me.body.secrets.sort(), ['github', 'todoist']);
  assert.deepEqual(me.body.backup, { owner: 'me', repo: 'data', waiting: 0 });
  for (const path of ['me', 'tasks']) {
    const r = await s.call(A, 'GET', path);
    assert.ok(!r.text.includes('tok-good') && !r.text.includes('gh-good'), path);
  }
  const rows = s.env.DB.sqlite.prepare('SELECT * FROM secrets').all();
  assert.ok(!JSON.stringify(rows).includes('tok-good'));

  // A row copied to another user does not decrypt.
  s.env.DB.sqlite.prepare("INSERT INTO secrets (email, name, iv, data, updated) SELECT ?, name, iv, data, updated FROM secrets WHERE email = ? AND name = 'todoist'")
    .run(B, 'alex@example.com');
  await assert.rejects(() => getSecret(s.env, B, 'todoist'));
  assert.deepEqual(await getSecret(s.env, 'alex@example.com', 'todoist'), { token: 'tok-good' });

  await s.call(A, 'DELETE', 'secrets/todoist');
  assert.deepEqual((await s.call(A, 'GET', 'me')).body.secrets, ['github']);
});

test('tasks: list, close, reopen, move, add, and source errors', async () => {
  const s = await setup();
  await s.call(A, 'PUT', 'secrets/todoist', { token: 'tok-good' });
  const r = await s.call(A, 'GET', 'tasks');
  assert.equal(r.body.source.name, 'todoist');
  assert.equal(r.body.lists.length, 3);
  const t1 = r.body.tasks.find((t) => t.id === 't1');
  assert.deepEqual([t1.title, t1.listId, t1.pri, t1.due, t1.recurring], ['Clean the litter', 'p1', 2, '2026-11-27', true]);

  assert.equal((await s.call(A, 'POST', 'tasks/t2/close', {})).status, 200);
  assert.ok(!(await s.call(A, 'GET', 'tasks')).body.tasks.some((t) => t.id === 't2'));
  await s.call(A, 'POST', 'tasks/t2/reopen', {});
  assert.equal((await s.call(A, 'POST', 'tasks/t2/due', { date: 'soon' })).status, 400);
  assert.equal((await s.call(A, 'POST', 'tasks', { text: '' })).status, 400);
  await s.call(A, 'POST', 'tasks', { text: 'Buy stamps p1' });
  assert.ok(s.todoist.state.calls.includes('POST /tasks/quick'));

  s.todoist.state.down = true;
  const down = await s.call(A, 'GET', 'tasks');
  assert.deepEqual([down.status, down.body.error], [502, 'source-down']);
});

test('the store syncs two devices through the Worker', async () => {
  const s = await setup({ DEV_USER: 'alex@example.com' });
  const viaWorker = (url, opts) => {
    const { cache, credentials, redirect, ...rest } = opts;
    return handle(new Request(`http://localhost:8787${url}`, rest), s.env, { fetchFn: s.fetchFn });
  };
  const mem = () => {
    const m = new Map();
    return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
  };
  const clock = { t: new Date(2026, 10, 28, 12).getTime() };
  const dev = () => new Store({ storage: mem(), remote: new WorkerRemote({ fetchFn: viaWorker }), now: () => clock.t, pushDelay: -1 });
  const a = dev();
  const b = dev();
  a.ensureConfig();
  a.setConfig((c) => { c.habits.push({ id: 'walk', name: 'Walk' }); });
  a.setHabit('2026-11-28', 'walk', true);
  await a.sync();
  assert.equal(a.status, 'ok');
  b.ensureConfig();
  await b.sync();
  assert.equal(b.config().habits.length, 1);
  clock.t += 1000;
  a.setNote('2026-11-28', 'from the Mac');
  clock.t += 1000;
  b.setHabit('2026-11-28', 'read', true);
  await a.sync();
  await b.sync(); // b's version is old: 409, pull, merge, push
  await a.sync();
  for (const d of [a, b]) {
    assert.equal(d.day('2026-11-28').note.t, 'from the Mac');
    assert.equal(d.isDone('read', '2026-11-28'), true);
    assert.equal(d.isDone('walk', '2026-11-28'), true);
  }
});

test('backup: writes changed files to the user repo, then only new changes', async () => {
  const s = await setup();
  await s.call(A, 'PUT', 'files/config.json', { data: { habits: [] }, base: null });
  await s.call(A, 'PUT', 'files/habits/2026-11.json', { data: { v: 1, days: {} }, base: null });
  assert.deepEqual((await s.call(A, 'POST', 'backup', {})).body, { written: 0, files: 0, error: 'No backup repo is set.' });
  await s.call(A, 'PUT', 'secrets/github', { owner: 'me', repo: 'data', token: 'gh-good' });
  assert.equal((await s.call(A, 'GET', 'me')).body.backup.waiting, 2);
  assert.deepEqual((await s.call(A, 'POST', 'backup', {})).body, { written: 2, files: 2, error: null });
  assert.deepEqual(s.github.read('config.json'), { habits: [] });
  assert.deepEqual((await s.call(A, 'POST', 'backup', {})).body, { written: 0, files: 0, error: null });
  await s.call(A, 'PUT', 'files/config.json', { data: { habits: [{ id: 'x' }] }, base: 1 });
  const nightly = await runBackups(s.env, { fetchFn: s.fetchFn });
  assert.deepEqual(nightly['alex@example.com'], { written: 1, files: 1, error: null });
  assert.equal(s.github.read('config.json').habits.length, 1);
});

test('widget: a key gives the widget data without Access, and a removed key stops', async () => {
  const s = await setup();
  const today = new Date().toISOString().slice(0, 10);
  await s.call(A, 'PUT', 'files/config.json', {
    data: { areas: [{ id: 'work', name: 'Work' }, { id: 'home', name: 'Home' }], habits: [{ id: 'walk', name: 'Walk' }], projectArea: { p3: 'hide' }, dayStartHour: 0, tz: 'UTC' },
    base: null,
  });
  await s.call(A, 'PUT', `files/habits/${today.slice(0, 7)}.json`, { data: { v: 1, days: { [today]: { h: { walk: { v: 1, u: 1 } } } } }, base: null });
  await s.call(A, 'PUT', 'secrets/todoist', { token: 'tok-good' });
  const made = await s.call(A, 'POST', 'widget-keys', { label: 'iPhone' });
  assert.match(made.body.key, /^lbw_/);
  assert.equal((await s.call(A, 'GET', 'me')).body.widgetKeys[0].label, 'iPhone');

  const widget = (key, q = '') => handle(new Request(`${BOARD}/api/widget${q}`, { headers: key ? { Authorization: `Bearer ${key}` } : {} }), s.env, { fetchFn: s.fetchFn });
  const r = await widget(made.body.key);
  assert.equal(r.status, 200);
  const w = await r.json();
  assert.deepEqual(w.model.habits, [{ id: 'walk', name: 'Walk', done: true }]);
  assert.deepEqual(w.model.top.map((x) => x.id), ['t1', 't2']); // t3 is in a hidden list
  assert.equal(w.model.top[0].label, `${(Date.parse(today) - Date.parse('2026-11-27')) / 864e5} d late`.replace(/^0 d late$/, 'today'));
  const work = await (await widget(made.body.key, '?area=work')).json();
  assert.deepEqual(work.model.top.map((x) => x.id), ['t2']);
  assert.equal((await widget(null)).status, 401);
  assert.equal((await widget('lbw_wrong')).status, 401);
  await s.call(A, 'DELETE', `widget-keys/${made.body.id}`);
  assert.equal((await widget(made.body.key)).status, 401);
});

test('paths outside /api are the board files', async () => {
  const { env } = await setup();
  const r = await handle(new Request(`${BOARD}/`), env);
  assert.equal(await r.text(), 'the board page');
});
