import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { addDays, defaultConfig, todayYmd } from '../js/core.js';
import { areaFromParam, widgetModel } from '../js/widget-model.js';
import { OUT, buildWidget } from '../tools/build-widget.mjs';
import { runScript, texts } from './fake-scriptable.js';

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

test('the built widget file is up to date', () => {
  assert.equal(fs.readFileSync(OUT, 'utf8'), buildWidget(), 'Run: node tools/build-widget.mjs');
});

function liveData() {
  const today = todayYmd(new Date(), 3);
  const config = { ...defaultConfig('2026-01-01'), habits: [{ id: 'walk', name: 'Walk', since: '2025-01-01' }, { id: 'read', name: 'Read' }], projectArea: { p2: 'hide' } };
  const month = { v: 1, days: { [today]: { h: { walk: { v: 1, u: 1 } } } } };
  const tasks = [
    { id: '1', content: 'Clean the litter', project_id: 'p1', priority: 3, due: { date: addDays(today, -1) } },
    { id: '2', content: 'Hidden task', project_id: 'p2', priority: 4 },
    { id: '3', content: 'Read the plan', project_id: 'p1', priority: 1 },
  ];
  const projects = [{ id: 'p1', name: 'Home' }, { id: 'p2', name: 'Someday' }];
  const calls = [];
  const routes = (url, headers) => {
    calls.push({ url, headers });
    if (url.includes('api.todoist.com')) {
      if (headers.Authorization !== 'Bearer todo') return { status: 401, body: 'Unauthorized' };
      if (url.includes('/tasks?')) return { status: 200, body: { results: tasks, next_cursor: null } };
      if (url.includes('/projects?')) return { status: 200, body: { results: projects, next_cursor: null } };
    }
    if (url.includes('api.github.com')) {
      if (headers.Authorization !== 'Bearer gh') return { status: 401, body: '{}' };
      if (url.endsWith('/contents/config.json')) return { status: 200, body: config };
      if (url.endsWith(`/contents/habits/${today.slice(0, 7)}.json`)) return { status: 200, body: month };
    }
    return { status: 404, body: '{"message":"Not Found"}' };
  };
  const keychain = {
    'life-board.todoist': 'todo',
    'life-board.github': JSON.stringify({ owner: 'someone', repo: 'data', token: 'gh' }),
  };
  return { routes, keychain, calls };
}

test('script: every widget size draws the tasks and habits', async () => {
  for (const family of ['small', 'medium', 'large', 'extraLarge', 'accessoryRectangular', 'accessoryInline', 'accessoryCircular']) {
    const { routes, keychain, calls } = liveData();
    const r = await runScript({ family, routes, keychain });
    const all = texts(r.widget).join('\n');
    assert.ok(r.widget.url.startsWith('https://someone.github.io/life-board/'), family);
    assert.ok(!all.includes('Hidden task'), family);
    if (family === 'accessoryCircular') assert.match(all, /1\/2/);
    else assert.match(all, /Clean the litter/, family);
    if (['medium', 'large', 'extraLarge'].includes(family)) assert.match(all, /Walk/, family);
    assert.ok(calls.some((c) => c.headers.Accept === 'application/vnd.github.raw+json'));
  }
});

test('script: offline uses the last copy, and a bad token says so', async () => {
  const { routes, keychain } = liveData();
  const first = await runScript({ family: 'large', routes, keychain });
  const offline = await runScript({ family: 'large', routes: () => null, keychain, files: first.files });
  const all = texts(offline.widget).join('\n');
  assert.match(all, /Clean the litter/);
  assert.match(all, /Offline\. From \d\d:\d\d/);

  const bad = await runScript({ family: 'medium', routes, keychain: { 'life-board.todoist': 'wrong' } });
  assert.match(texts(bad.widget).join('\n'), /Todoist did not accept the token/);
  assert.equal(bad.widget.url, 'scriptable:///run/Life%20Board');

  const none = await runScript({ family: 'small', routes });
  assert.match(texts(none.widget).join('\n'), /Not set up/);
});

test('script: setup in the app saves the tokens in the Keychain', async () => {
  const { routes } = liveData();
  // Menu: Todoist token, Save. Menu: GitHub sync, Save. Menu: check, OK. Menu: Close.
  const r = await runScript({
    inApp: true,
    routes,
    answers: [0, { i: 0, typed: [' todo '] }, 1, { i: 0, typed: ['someone', 'data', 'gh'] }, 2, 0, -1],
  });
  assert.equal(r.store.get('life-board.todoist'), 'todo');
  assert.deepEqual(JSON.parse(r.store.get('life-board.github')), { owner: 'someone', repo: 'data', token: 'gh' });
  const check = r.alerts.find((a) => a.title === 'Connected');
  assert.ok(check, r.alerts.map((a) => `${a.title}: ${a.message}`).join('\n'));
  assert.match(check.message, /Todoist: 2 tasks on the board, from 2 projects\.\nGitHub: 2 habits\./);

  // Remove the tokens, then close.
  const removed = await runScript({ inApp: true, routes, keychain: Object.fromEntries(r.store), answers: [6, -1] });
  assert.equal(removed.store.size, 0);
});
