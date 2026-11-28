import test from 'node:test';
import assert from 'node:assert/strict';
import { DemoTasks, Todoist, TodoistError, normalizeTask } from '../js/todoist.js';
import { defaultConfig, rankArea } from '../js/core.js';

const TODAY = '2026-11-28';
const cfg = () => ({ ...defaultConfig(TODAY), projectArea: { p1: 'work', p3: 'hide' } });
const projects = [{ id: 'p1', name: 'Anything' }, { id: 'p2', name: 'Errands' }, { id: 'p3', name: 'Someday' }];

test('normalizeTask: priority, area, dates', () => {
  const raw = {
    id: '6XGg', content: 'Buy milk', project_id: 'p1', priority: 4, checked: false,
    due: { date: '2026-12-01T09:30:00', is_recurring: true }, deadline: { date: '2026-12-03' }, added_at: '2026-11-01T00:00:00Z',
  };
  const t = normalizeTask(raw, cfg(), projects);
  assert.equal(t.pri, 1); // API 4 is P1 in the app
  assert.equal(t.area, 'work'); // from the project map
  assert.deepEqual([t.due, t.time, t.deadline, t.recurring], ['2026-12-01', '09:30', '2026-12-03', true]);
  assert.ok(t.url.endsWith('/6XGg'));
});

test('normalizeTask: flip setting, area guess, tasks to skip', () => {
  const base = { id: 'a', content: 'x', project_id: 'p2', priority: 4 };
  assert.equal(normalizeTask(base, { ...cfg(), flipPriority: true }, projects).pri, 4);
  assert.equal(normalizeTask(base, cfg(), projects).area, 'home');
  assert.equal(normalizeTask({ ...base, project_id: 'p9' }, cfg(), [{ id: 'p9', name: 'Office work' }]).area, 'work');
  assert.equal(normalizeTask({ ...base, project_id: 'p3' }, cfg(), projects), null); // hidden project
  assert.equal(normalizeTask({ ...base, checked: true }, cfg(), projects), null);
  assert.equal(normalizeTask({ ...base, user_id: 'me', responsible_uid: 'other' }, cfg(), projects), null);
  assert.equal(normalizeTask({ ...base, due: null }, cfg(), projects).due, null);
});

test('Todoist client: pages, auth header, close, errors', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => {
    calls.push({ url, opts });
    const res = (status, body) => ({ status, ok: status < 300, json: async () => body });
    if (opts.headers.Authorization !== 'Bearer tok') return res(401, {});
    if (url.includes('/tasks?') && !url.includes('cursor=')) return res(200, { results: [{ id: '1' }], next_cursor: 'c2' });
    if (url.includes('cursor=c2')) return res(200, { results: [{ id: '2' }], next_cursor: null });
    if (url.endsWith('/tasks/1/close')) return res(204, null);
    if (url.endsWith('/tasks/1')) return res(200, { id: '1' });
    return res(404, {});
  };
  const api = new Todoist({ token: 'tok', fetchFn });
  assert.deepEqual((await api.listTasks()).map((t) => t.id), ['1', '2']);
  assert.ok(calls[0].url.startsWith('https://api.todoist.com/api/v1/tasks?limit=200'));
  assert.equal(await api.close('1'), null);
  assert.equal(calls.at(-1).opts.method, 'POST');
  await api.setDue('1', '2026-12-01');
  assert.deepEqual(JSON.parse(calls.at(-1).opts.body), { due_date: '2026-12-01' });
  await assert.rejects(() => new Todoist({ token: 'bad', fetchFn }).listTasks(), (e) => e instanceof TodoistError && e.status === 401);
});

test('demo data: the late chore is first at home, and done moves it forward', async () => {
  const demo = new DemoTasks(TODAY);
  const load = async () => (await demo.listTasks()).map((r) => normalizeTask(r, defaultConfig(TODAY), demo.projects)).filter(Boolean);
  let home = rankArea(await load(), 'home', TODAY, [], 3);
  assert.equal(home.shown.length, 3);
  assert.ok(home.shown.every((x) => x.e.level === 1));
  const litter = home.shown.find((x) => x.task.title.includes('litter'));
  assert.equal(litter.e.state, 'late');
  await demo.close(litter.task.id);
  home = rankArea(await load(), 'home', TODAY, [], 3);
  assert.ok(!home.shown.some((x) => x.task.title.includes('litter')));
  await demo.quickAdd('Buy stamps p1 #Work');
  const added = (await load()).find((t) => t.title === 'Buy stamps');
  assert.deepEqual([added.pri, added.area], [1, 'work']);
});
