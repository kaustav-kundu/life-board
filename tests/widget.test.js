import test from 'node:test';
import assert from 'node:assert/strict';
import { addDays, defaultConfig } from '../js/core.js';
import { areaFromParam, widgetModel } from '../js/widget-model.js';
import { handle } from '../worker/src/app.js';
import { runScript, texts } from './fake-scriptable.js';
import { fakeD1, fakeTodoist, routeFetch, testEnv } from './fake-cloud.js';

const TODAY = '2026-11-28';

function setup(today = TODAY) {
  const cfg = {
    ...defaultConfig('2026-01-01'),
    habits: [
      { id: 'walk', name: 'Walk', since: '2025-01-01' },
      { id: 'read', name: 'Read', since: '2025-01-01' },
      { id: 'later', name: 'Later', since: addDays(today, 30) },
      { id: 'old', name: 'Old', archived: true },
    ],
  };
  const month = { v: 1, days: { [today]: { h: { walk: { v: 1, u: 5 } }, picks: { v: ['h9'], u: 5 } } } };
  const t = (id, title, area, pri, due = null) => ({ id, title, area, pri, due, time: null, deadline: null, url: `u/${id}`, addedAt: '' });
  const tasks = [
    t('w1', 'Send the update', 'work', 2, today),
    t('w2', 'Read the plan', 'work', 3),
    t('h1', 'Clean the litter', 'home', 2, addDays(today, -1)),
    t('h2', 'Sort the shelf', 'home', 4),
    t('h9', 'Picked chore', 'home', 4),
  ];
  return { cfg, month, tasks, today };
}

test('widgetModel: habits, picks first, counts', () => {
  const m = widgetModel(setup());
  assert.deepEqual(m.habits.map((h) => [h.id, h.done]), [['walk', true], ['read', false]]);
  assert.equal(m.habitsLeft, 1);
  assert.equal(m.top[0].id, 'h9'); // a pick for today comes first
  assert.deepEqual(m.top.slice(1, 3).map((r) => r.id), ['h1', 'w1']); // late, then today
  assert.deepEqual([m.late, m.dueToday, m.total], [1, 1, 5]);
  assert.deepEqual(m.areas.map((a) => [a.id, a.rows.length, a.total]), [['work', 2, 2], ['home', 3, 3]]);
  assert.equal(m.top[1].label, '1 d late');
});

test('widgetModel: one area from the widget parameter', () => {
  const s = setup();
  assert.equal(areaFromParam(s.cfg, ' Work '), 'work');
  assert.equal(areaFromParam(s.cfg, 'home'), 'home');
  assert.equal(areaFromParam(s.cfg, 'garden'), null);
  assert.equal(areaFromParam(s.cfg, ''), null);
  const m = widgetModel({ ...s, area: 'work' });
  assert.deepEqual(m.areas.map((a) => a.id), ['work']);
  assert.deepEqual(m.top.map((r) => r.id), ['w1', 'w2']);
  assert.equal(m.total, 2);
});

// A Worker with one user, Todoist connected, and a widget key.
async function board() {
  const todoist = fakeTodoist();
  const fetchFn = routeFetch({ certs: { keys: [] } }, todoist);
  const env = testEnv(fakeD1(), { DEV_USER: 'me@example.com' });
  const call = (method, path, body) => handle(new Request(`http://localhost/api/${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  }), env, { fetchFn });
  const today = new Date().toISOString().slice(0, 10);
  await call('PUT', 'files/config.json', {
    data: { ...defaultConfig('2026-01-01'), habits: [{ id: 'walk', name: 'Walk' }, { id: 'read', name: 'Read' }], projectArea: { p3: 'hide' }, dayStartHour: 0, tz: 'UTC' },
    base: null,
  });
  await call('PUT', `files/habits/${today.slice(0, 7)}.json`, { data: { v: 1, days: { [today]: { h: { walk: { v: 1, u: 1 } } } } }, base: null });
  await call('PUT', 'secrets/todoist', { token: 'tok-good' });
  const { key } = await (await call('POST', 'widget-keys', { label: 'iPhone' })).json();
  // The widget's network: the Worker on the board address, as a stranger on the internet.
  const routes = async (url, headers) => {
    if (!url.startsWith('https://board.example.com/')) return null;
    const res = await handle(new Request(url, { headers }), env, { fetchFn });
    return { status: res.status, body: await res.text() };
  };
  const keychain = { 'life-board.widget': JSON.stringify({ url: 'https://board.example.com', key }) };
  return { routes, keychain, key, todoist };
}

test('script: every widget size draws the tasks and habits from the Worker', async () => {
  const b = await board();
  for (const family of ['small', 'medium', 'large', 'extraLarge', 'accessoryRectangular', 'accessoryInline', 'accessoryCircular']) {
    const r = await runScript({ family, routes: b.routes, keychain: b.keychain });
    const all = texts(r.widget).join('\n');
    assert.equal(r.widget.url, 'https://board.example.com/#now', family);
    assert.ok(!all.includes('Someday task'), family); // in a hidden list
    if (family === 'accessoryCircular') assert.match(all, /1\/2/);
    else assert.match(all, /Clean the litter/, family);
    if (['medium', 'large', 'extraLarge'].includes(family)) assert.match(all, /Walk/, family);
  }
  const work = await runScript({ family: 'large', routes: b.routes, keychain: b.keychain, param: 'work' });
  assert.ok(!texts(work.widget).join('\n').includes('Clean the litter'));
});

test('script: offline uses the last copy, and bad setups say why', async () => {
  const b = await board();
  const first = await runScript({ family: 'large', routes: b.routes, keychain: b.keychain });
  const offline = await runScript({ family: 'large', routes: () => null, keychain: b.keychain, files: first.files });
  const all = texts(offline.widget).join('\n');
  assert.match(all, /Clean the litter/);
  assert.match(all, /Offline\. From \d\d:\d\d/);

  const badKey = { 'life-board.widget': JSON.stringify({ url: 'https://board.example.com', key: 'lbw_wrong' }) };
  const bad = await runScript({ family: 'medium', routes: b.routes, keychain: badKey });
  assert.match(texts(bad.widget).join('\n'), /widget key is not valid/);
  assert.equal(bad.widget.url, 'scriptable:///run/Life%20Board');

  // Cloudflare Access answers with its sign-in page when the Bypass rule is missing.
  const login = await runScript({ family: 'medium', routes: async () => ({ status: 200, body: '<html>Sign in</html>' }), keychain: b.keychain });
  assert.match(texts(login.widget).join('\n'), /Bypass rule/);

  const none = await runScript({ family: 'small', routes: b.routes });
  assert.match(texts(none.widget).join('\n'), /Not set up/);

  b.todoist.state.down = true;
  const noTasks = await runScript({ family: 'large', routes: b.routes, keychain: b.keychain });
  assert.match(texts(noTasks.widget).join('\n'), /Todoist did not answer/);
});

test('script: setup in the app saves the address and key, and removes old tokens', async () => {
  const b = await board();
  // Menu: Board and key, Save, then the check says OK. Menu: Close.
  const r = await runScript({
    inApp: true,
    routes: b.routes,
    keychain: { 'life-board.todoist': 'old-token', 'life-board.github': '{}' },
    answers: [0, { i: 0, typed: ['board.example.com/', b.key] }, 0, -1],
  });
  assert.deepEqual(JSON.parse(r.store.get('life-board.widget')), { url: 'https://board.example.com', key: b.key });
  assert.ok(!r.store.has('life-board.todoist') && !r.store.has('life-board.github'));
  const check = r.alerts.find((a) => a.title === 'Connected');
  assert.ok(check, r.alerts.map((a) => `${a.title}: ${a.message}`).join('\n'));
  assert.match(check.message, /2 habits today, 2 open tasks\./);

  const removed = await runScript({ inApp: true, routes: b.routes, keychain: Object.fromEntries(r.store), answers: [5, -1] });
  assert.equal(removed.store.size, 0);
});
