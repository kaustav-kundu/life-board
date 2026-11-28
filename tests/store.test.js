import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../js/store.js';
import { GitHubRemote, b64decode, b64encode } from '../js/remote.js';

// A small copy of localStorage.
function memStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    keys: () => [...m.keys()],
  };
}

// A small copy of the GitHub contents API, with ETag and sha checks.
function fakeGitHub() {
  const files = new Map(); // path -> { content, sha }
  let n = 0;
  const log = [];
  let failNextPut = 0;
  const res = (status, body, headers = {}) => ({
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
    headers: { get: (k) => headers[k.toLowerCase()] ?? null },
  });
  async function fetchFn(url, opts = {}) {
    const path = decodeURIComponent(url.split('/contents/')[1].split('?')[0]);
    const method = opts.method || 'GET';
    log.push(`${method} ${path}`);
    if (!String(opts.headers.Authorization).endsWith('good-token')) return res(401, {});
    const file = files.get(path);
    if (method === 'GET') {
      if (!file) return res(404, {});
      if (opts.headers['If-None-Match'] === `"${file.sha}"`) return res(304, null);
      return res(200, { content: file.content, sha: file.sha }, { etag: `"${file.sha}"` });
    }
    const body = JSON.parse(opts.body);
    if (failNextPut > 0) {
      failNextPut -= 1;
      return res(409, {});
    }
    if (file && body.sha !== file.sha) return res(409, {});
    if (!file && body.sha) return res(422, {});
    const sha = `sha${++n}`;
    files.set(path, { content: body.content, sha });
    return res(file ? 200 : 201, { content: { sha } });
  }
  return {
    fetchFn,
    files,
    log,
    failPuts: (k) => { failNextPut = k; },
    read: (path) => JSON.parse(b64decode(files.get(path).content)),
  };
}

function device(gh, clock, token = 'good-token') {
  const storage = memStorage();
  const changes = [];
  const remote = new GitHubRemote({ owner: 'me', repo: 'data', token, fetchFn: gh.fetchFn });
  const store = new Store({ storage, remote, now: () => clock.t, pushDelay: -1, onChange: (why) => changes.push(why) });
  return { store, storage, changes };
}

const DAY = '2026-11-28';
const noon = new Date(2026, 10, 28, 12, 0).getTime();

test('base64 keeps non-ASCII text', () => {
  assert.equal(b64decode(b64encode('café ✓ 日本')), 'café ✓ 日本');
});

test('works with no repo: data stays local', async () => {
  const store = new Store({ storage: memStorage(), now: () => noon, pushDelay: -1 });
  store.setHabit(DAY, 'walk', true);
  assert.equal(store.isDone('walk', DAY), true);
  assert.equal(await store.sync(), false);
  assert.equal(store.status, 'local');
  assert.deepEqual(store.config().habits, []);
  assert.equal(store.config().started, DAY);
});

test('first sync creates the files in an empty repo', async () => {
  const gh = fakeGitHub();
  const clock = { t: noon };
  const a = device(gh, clock);
  a.store.ensureConfig();
  a.store.setHabit(DAY, 'walk', true);
  await a.store.sync();
  assert.equal(a.store.status, 'ok');
  assert.equal(gh.read('habits/2026-11.json').days[DAY].h.walk.v, 1);
  assert.equal(gh.read('config.json').started, DAY);
});

test('the default config of a new device does not replace the shared config', async () => {
  const gh = fakeGitHub();
  const clock = { t: noon };
  const a = device(gh, clock);
  a.store.ensureConfig();
  a.store.setConfig((c) => { c.habits.push({ id: 'run', name: 'Run', since: DAY }); });
  await a.store.sync();
  clock.t += 5000;
  const b = device(gh, clock);
  b.store.ensureConfig();
  await b.store.sync();
  assert.equal(b.store.config().habits.length, 1);
  assert.equal(gh.read('config.json').habits.length, 1);
});

test('a second device receives the data, and unchanged files cost a 304', async () => {
  const gh = fakeGitHub();
  const clock = { t: noon };
  const a = device(gh, clock);
  a.store.setHabit(DAY, 'walk', true);
  a.store.setConfig((c) => { c.nowLimit = 5; });
  await a.store.sync();

  const b = device(gh, clock);
  await b.store.sync();
  assert.equal(b.store.isDone('walk', DAY), true);
  assert.equal(b.store.config().nowLimit, 5);
  assert.deepEqual(b.changes, ['remote']);

  gh.log.length = 0;
  await b.store.sync();
  assert.deepEqual(gh.log, ['GET config.json', 'GET habits/2026-11.json']); // no PUT
  assert.equal(b.changes.length, 1); // no new render
});

test('two devices edit offline: both edits survive', async () => {
  const gh = fakeGitHub();
  const clock = { t: noon };
  const a = device(gh, clock);
  const b = device(gh, clock);
  a.store.setHabit(DAY, 'walk', true);
  await a.store.sync();
  await b.store.sync();

  clock.t += 1000;
  a.store.setHabit(DAY, 'read', true);
  clock.t += 1000;
  b.store.setHabit(DAY, 'stretch', true);
  b.store.setNote(DAY, 'from the phone');
  clock.t += 1000;
  a.store.setHabit(DAY, 'walk', false); // newer than the first mark

  await a.store.sync();
  await b.store.sync(); // b has a stale sha: pull, merge, push
  await a.store.sync();

  for (const d of [a, b]) {
    assert.equal(d.store.isDone('walk', DAY), false);
    assert.equal(d.store.isDone('read', DAY), true);
    assert.equal(d.store.isDone('stretch', DAY), true);
    assert.equal(d.store.day(DAY).note.t, 'from the phone');
  }
  assert.equal(a.store.status, 'ok');
  assert.equal(b.store.status, 'ok');
});

test('a push conflict leads to a new pull and a second push', async () => {
  const gh = fakeGitHub();
  const clock = { t: noon };
  const a = device(gh, clock);
  a.store.setPicks(DAY, ['t1', 't2']);
  gh.failPuts(1);
  await a.store.sync();
  assert.equal(a.store.status, 'ok');
  assert.deepEqual(gh.read('habits/2026-11.json').days[DAY].picks.v, ['t1', 't2']);
});

test('a bad token gives the auth status and keeps the local data', async () => {
  const gh = fakeGitHub();
  const a = device(gh, { t: noon }, 'bad-token');
  a.store.setHabit(DAY, 'walk', true);
  await a.store.sync();
  assert.equal(a.store.status, 'auth');
  assert.equal(a.store.isDone('walk', DAY), true);
});

test('no network gives the offline status, and the next sync sends the change', async () => {
  const gh = fakeGitHub();
  let down = true;
  const storage = memStorage();
  const fetchFn = (...args) => (down ? Promise.reject(new TypeError('Failed to fetch')) : gh.fetchFn(...args));
  const store = new Store({ storage, remote: new GitHubRemote({ owner: 'me', repo: 'data', token: 'good-token', fetchFn }), now: () => noon, pushDelay: -1 });
  store.setHabit(DAY, 'walk', true);
  await store.sync();
  assert.equal(store.status, 'offline');
  down = false;
  await store.sync();
  assert.equal(store.status, 'ok');
  assert.equal(gh.read('habits/2026-11.json').days[DAY].h.walk.v, 1);
});

test('a reload reads the data from storage', () => {
  const storage = memStorage();
  const mk = () => new Store({ storage, now: () => noon, pushDelay: -1 });
  mk().setHabit(DAY, 'walk', true);
  assert.equal(mk().isDone('walk', DAY), true);
});

test('a new kind of remote reads every file again, and clearLocal empties the device', async () => {
  const gh = fakeGitHub();
  const a = device(gh, { t: noon });
  a.store.setRemote(a.store.remote, 'github');
  a.store.setHabit(DAY, 'walk', true);
  await a.store.sync();
  gh.log.length = 0;
  a.store.setRemote(a.store.remote, 'github'); // same kind: versions stay
  await a.store.sync();
  assert.ok(!gh.log.some((x) => x.startsWith('PUT')));
  a.store.setRemote(a.store.remote, 'other'); // new kind: the versions are gone
  assert.equal(a.store._rec('habits/2026-11.json').version, null);
  await a.store.sync(); // a full read gives the version back. Equal files need no push.
  assert.ok(a.store._rec('habits/2026-11.json').version);
  assert.ok(!gh.log.some((x) => x.startsWith('PUT')));
  a.store.clearLocal();
  assert.equal(a.store.isDone('walk', DAY), false);
  assert.ok(!a.storage.keys().some((k) => k.includes(':file:')));
});
