// Screens and events. Logic is in core.js, data in store.js.
// The board runs on its Worker (see worker/). The Worker signs the user in,
// keeps the data files and the tokens, and calls the task source.
// On GitHub Pages, and with ?demo, the board runs the demo with no server.

import * as C from './core.js';
import { WorkerRemote } from './remote.js';
import { Store } from './store.js';
import { DemoTasks, todoistList, todoistTask } from './todoist.js';

const DEMO = new URLSearchParams(location.search).has('demo') || location.hostname.endsWith('github.io');
const NS = DEMO ? 'lbdemo' : 'lb';
const VIEWS = ['now', 'plan', 'trends', 'settings'];
const WIDGET_URL = 'widget/Life%20Board.js';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Task titles can hold Markdown. Show the link text only.
const plain = (s) => String(s ?? '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\*\*([^*]+)\*\*/g, '$1');
const netFetch = (...args) => fetch(...args);

const ICON = {
  check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.6l4.4 4.4L19 7.4"/></svg>',
  star: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.8l2.5 5.2 5.7.8-4.1 4 1 5.7-5.1-2.7-5.1 2.7 1-5.7-4.1-4 5.7-.8z"/></svg>',
};

function lsGet(key, fallback) {
  try {
    const v = JSON.parse(localStorage.getItem(key));
    return v ?? fallback;
  } catch {
    return fallback;
  }
}

// ---------- state ----------

const saved = lsGet(`${NS}:ui`, {});
const ui = {
  view: VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'now',
  range: saved.range || 'month',
  wake: !!saved.wake,
  year: null, // year view: null = this year
  when: null, // plan target: null = pick by time of day
  filter: 'all',
  moveId: null,
  open: {},
  just: null, // habit mark that the user changed in this render
  newKey: null, // a widget key that Settings shows once
};
const saveUi = () => localStorage.setItem(`${NS}:ui`, JSON.stringify({ range: ui.range, wake: ui.wake }));

const store = new Store({
  storage: localStorage,
  ns: NS,
  onChange: () => render(),
  onStatus: () => renderStatus(),
});

// Old versions kept tokens on the device. The Worker keeps them now.
// This also runs on the GitHub Pages demo, where the first version kept them.
for (const ns of ['lb', 'lbdemo']) for (const key of [`${ns}:sync`, `${ns}:todoist`]) localStorage.removeItem(key);

// ---------- API of the Worker ----------

class ApiFail extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function apiCall(path, method = 'GET', body) {
  let res;
  try {
    res = await netFetch(`/api/${path}`, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
      redirect: 'manual',
      cache: 'no-store',
    });
  } catch {
    throw new ApiFail(0, 'offline', 'No connection.');
  }
  // An ended Cloudflare Access session answers with a redirect to the sign-in page.
  if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) throw new ApiFail(401, 'auth', 'Sign in again.');
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiFail(res.status, out.error || 'error', out.message || `The server answered with HTTP ${res.status}.`);
  return out;
}

// The signed-in user: email, task source, saved secrets, backup, widget keys.
const ME = { status: DEMO ? 'demo' : 'loading', email: '', source: null, secrets: [], backup: null, widgetKeys: [] };

async function loadMe() {
  if (DEMO) return;
  try {
    Object.assign(ME, await apiCall('me'), { status: 'ok' });
  } catch (err) {
    ME.status = err.code === 'auth' || err.status === 401 || err.status === 403 ? 'auth' : 'offline';
    ME.message = err.message;
  }
}

const today = () => C.todayYmd(new Date(), store.config().dayStartHour ?? 3);

if (DEMO && !localStorage.getItem(`${NS}:file:config.json`)) seedDemo();
store.ensureConfig();

// Demo page only: sample habits with 10 months of check marks.
function seedDemo() {
  const t = C.todayYmd(new Date(), 3);
  const start = C.addDays(t, -300);
  store.setConfig((c) => {
    c.started = start;
    c.habits = [
      { id: 'walk', name: 'Walk', since: start },
      { id: 'read', name: 'Read', since: start },
      { id: 'stretch', name: 'Stretch', since: C.addDays(t, -120) },
    ];
  });
  const odds = { walk: 0.9, read: 0.74, stretch: 0.58 };
  let seed = 11;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let d = start; d < t; d = C.addDays(d, 1)) {
    for (const [id, p] of Object.entries(odds)) {
      if (id === 'stretch' && d < C.addDays(t, -120)) continue;
      if (rand() < p) store.setHabit(d, id, true);
    }
  }
}

// State of a habit on a day: on, off, nodata, na, future.
function stateOf(habit, t) {
  const started = store.config().started;
  return (d) => C.dayState(habit, store.mark(habit.id, d), d, t, started);
}

// ---------- tasks ----------

// Tasks in the common shape of all task sources (see worker/src/tasks.js).
// status: none (no source), ok, auth (the source refused the token), error.
const T = { lists: [], tasks: [], label: 'the task app', status: 'none', error: '', at: 0, seq: 0, sig: '' };

// The same methods on the demo page (sample tasks in the browser) and on the Worker.
let demoTasks = null;
const source = DEMO
  ? {
    async list() {
      demoTasks = demoTasks || new DemoTasks(today());
      const opts = { flip: !!store.config().flipPriority };
      const [raw, projects] = await Promise.all([demoTasks.listTasks(), demoTasks.listProjects()]);
      return { source: { name: 'demo', label: 'Demo tasks' }, lists: projects.map(todoistList), tasks: raw.map((r) => todoistTask(r, opts)).filter(Boolean) };
    },
    close: (id) => demoTasks.close(id),
    reopen: (id) => demoTasks.reopen(id),
    add: (text) => demoTasks.quickAdd(text),
    setDue: (id, date) => demoTasks.setDue(id, date),
  }
  : {
    list: () => apiCall('tasks'),
    close: (id) => apiCall(`tasks/${encodeURIComponent(id)}/close`, 'POST', {}),
    reopen: (id) => apiCall(`tasks/${encodeURIComponent(id)}/reopen`, 'POST', {}),
    add: (text) => apiCall('tasks', 'POST', { text }),
    setDue: (id, date) => apiCall(`tasks/${encodeURIComponent(id)}/due`, 'POST', { date }),
  };

function loadTaskCache() {
  const c = DEMO ? null : lsGet(`${NS}:tasks`, null);
  if (c && c.tasks) Object.assign(T, { lists: c.lists || [], tasks: c.tasks, label: c.label || T.label, at: c.at || 0, status: 'ok' });
}

async function loadTasks() {
  const seq = ++T.seq;
  const before = `${T.status}|${T.sig}`;
  try {
    const r = await source.list();
    if (seq !== T.seq) return;
    if (!r.source) {
      Object.assign(T, { lists: [], tasks: [], status: 'none', error: '', at: 0, sig: '' });
      localStorage.removeItem(`${NS}:tasks`);
    } else {
      Object.assign(T, { lists: r.lists, tasks: r.tasks, label: r.source.label, at: Date.now(), status: 'ok', error: '' });
      T.sig = JSON.stringify([T.lists, T.tasks]);
      if (!DEMO) localStorage.setItem(`${NS}:tasks`, JSON.stringify({ lists: T.lists, tasks: T.tasks, label: T.label, at: T.at }));
    }
  } catch (err) {
    if (seq !== T.seq) return;
    T.status = err.code === 'source-auth' ? 'auth' : 'error';
    T.error = err.code === 'offline' ? 'No connection. The list can be old.' : err.message;
  }
  if (`${T.status}|${T.sig}` !== before) render();
}

function tasks() {
  const cfg = store.config();
  return T.tasks.map((t) => C.withArea(t, cfg, T.lists)).filter(Boolean);
}

// Change the screen first, then tell the task source, then read the list again.
async function change(optimistic, send, failText) {
  optimistic();
  T.sig = '';
  render(true);
  try {
    await send(source);
  } catch {
    toast(failText);
  }
  await loadTasks();
}

// ---------- render ----------

let pending = false;

function isTyping() {
  const el = document.activeElement;
  return !!el && $('#view').contains(el) && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) && el.type !== 'checkbox';
}

// force = the user did something. Without force, a render waits until the user stops typing.
function render(force = false) {
  if (!force && isTyping()) {
    pending = true;
    return;
  }
  pending = false;
  const t = today();
  const date = C.parseYmd(t);
  $('#dow').textContent = date.toLocaleDateString(undefined, { weekday: 'long' });
  $('#date').textContent = date.toLocaleDateString(undefined, { month: 'long', day: 'numeric' });
  for (const b of document.querySelectorAll('nav [data-view]')) {
    if (b.dataset.view === ui.view) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
  document.body.dataset.view = ui.view;
  $('#view').innerHTML = (DEMO ? `<p class="banner">Demo data. Nothing leaves this browser. ${location.hostname.endsWith('github.io') ? 'Your own board runs on your Cloudflare Worker.' : '<a href="./">Leave the demo</a>'}</p>` : '')
    + { now: viewNow, plan: viewPlan, trends: viewTrends, settings: viewSettings }[ui.view](t);
  ui.just = null;
  renderStatus();
}

function renderStatus() {
  const label = DEMO ? 'Demo' : {
    local: 'This device only', syncing: 'Syncing', ok: 'Synced', offline: 'Offline', auth: 'Sign in again', error: 'Sync problem',
  }[store.status];
  const btn = $('#sync');
  btn.dataset.status = DEMO ? 'local' : store.status;
  btn.title = store.statusText || 'Sync now';
  const at = !DEMO && store.status === 'ok' && store.lastSync
    ? ` · ${new Date(store.lastSync).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`
    : '';
  $('#sync-text').textContent = label + at;
}

const seg = (act, current, options, label) => `<div class="seg" role="group" aria-label="${esc(label)}">${options
  .map(([value, text]) => `<button data-act="${act}" data-value="${esc(value)}" aria-pressed="${value === current}">${esc(text)}</button>`)
  .join('')}</div>`;

function taskRow(task, t, opt = {}) {
  const e = C.effective(task, t);
  const label = C.dueLabel(task, t);
  const id = esc(task.id);
  const title = esc(plain(task.title));
  const picked = (opt.picks || []).includes(task.id);
  const meta = [
    `<span class="lv lv${e.level}">P${e.level}</span>`,
    label ? `<span class="due ${e.state}">${esc(label)}</span>` : '',
    e.level < e.base ? `<span>was P${e.base}</span>` : '',
    task.recurring ? '<span>repeats</span>' : '',
    opt.plan && task.project ? `<span>${esc(task.project)}</span>` : '',
    !opt.plan && picked ? '<span class="pickmark">picked</span>' : '',
  ].join('');
  const tools = opt.plan
    ? `<div class="tools">
        ${task.recurring ? '' : `<button class="link" data-act="move" data-id="${id}" aria-expanded="${ui.moveId === task.id}">Move</button>`}
        <button class="star" data-act="pick" data-id="${id}" aria-pressed="${picked}" aria-label="Pick for ${esc(opt.whenLabel)}: ${title}">${ICON.star}</button>
      </div>`
    : '';
  const move = opt.plan && ui.moveId === task.id
    ? `<div class="moves" role="group" aria-label="Move to">${[['today', 'Today'], ['tomorrow', 'Tomorrow'], ['weekend', 'Weekend'], ['nextweek', 'Next week']]
      .map(([k, text]) => `<button data-act="resched" data-id="${id}" data-value="${k}">${text}</button>`).join('')}</div>`
    : '';
  return `<li class="task lv${e.level}">
    <button class="check" data-act="done" data-id="${id}" aria-label="Mark done: ${title}">${ICON.check}</button>
    <div class="body">
      ${opt.plan ? `<a class="title" href="${esc(task.url)}" target="_blank" rel="noopener">${title}</a>` : `<span class="title">${title}</span>`}
      <div class="meta">${meta}</div>
      ${move}
    </div>
    ${tools}
  </li>`;
}

function taskGate() {
  if (T.status === 'none') {
    return `<section class="notice">
      <h2 class="rule">Tasks</h2>
      <p>Connect a task app in Settings to see your tasks here. Habits work without it.</p>
      <p><button class="primary" data-act="view" data-view="settings">Open Settings</button> <a class="btn" href="?demo">See the demo</a></p>
    </section>`;
  }
  if (T.status === 'auth') {
    return `<section class="notice"><h2 class="rule">Tasks</h2><p>${esc(T.error)} Save a new token in Settings.</p>
      <p><button class="primary" data-act="view" data-view="settings">Open Settings</button></p></section>`;
  }
  if (!T.at && T.status === 'error') {
    return `<section class="notice"><h2 class="rule">Tasks</h2><p>${esc(T.error)} The board tries again each minute.</p>
      <p><button data-act="sync-now">Try now</button></p></section>`;
  }
  if (!T.at) return '<section class="notice"><h2 class="rule">Tasks</h2><p>Loading the tasks.</p></section>';
  return '';
}

const stale = () => (T.status === 'error' ? `<p class="hint warn">${esc(T.error)}</p>` : '');

// ----- Now -----

function viewNow(t) {
  const cfg = store.config();
  const habits = C.habitsOn(cfg, t);
  const yesterday = C.addDays(t, -1);
  const gate = taskGate();
  const all = gate ? [] : tasks();
  const picks = store.picks(t);
  const live = (ids) => ids.filter((id) => all.some((x) => x.id === id)).length;

  const runs = new Map(habits.map((h) => [h.id, C.streak(stateOf(h, t), t)]));
  const b = C.brief({
    hour: new Date().getHours(),
    habitsToday: habits.map((h) => ({ name: h.name, done: store.isDone(h.id, t), run: runs.get(h.id) })),
    habitsYesterday: C.habitsOn(cfg, yesterday)
      .filter((h) => ['on', 'off'].includes(stateOf(h, t)(yesterday)))
      .map((h) => ({ name: h.name, done: store.isDone(h.id, yesterday) })),
    hasTasks: !gate,
    dueToday: all.filter((x) => C.effective(x, t).state === 'today').length,
    late: all.filter((x) => C.effective(x, t).state === 'late').length,
    picksToday: live(picks),
    picksTomorrow: live(store.picks(C.addDays(t, 1))),
  });
  const briefHtml = `<p class="brief"><span class="hello">${esc(b.hello)}</span> ${b.lines.map(esc).join(' ')}${
    b.needsPlan ? ' <button data-act="view" data-view="plan">Open Plan</button>' : ''}</p>`;

  const doneCount = habits.filter((h) => store.isDone(h.id, t)).length;
  const habitHtml = habits.map((h) => {
    const on = store.isDone(h.id, t);
    const st = stateOf(h, t);
    const run = runs.get(h.id);
    const dots = [6, 5, 4, 3, 2, 1, 0].map((n) => `<i class="${st(C.addDays(t, -n))}"></i>`).join('');
    return `<button class="habit${ui.just === `${h.id}|${t}` ? ' just' : ''}" data-act="habit" data-id="${esc(h.id)}" data-date="${t}" aria-pressed="${on}">
      <span class="stamp">${ICON.check}</span>
      <span class="hname">${esc(h.name)}</span>
      <span class="dots" aria-hidden="true">${dots}</span>
      <span class="run">${run >= 2 ? `${run} days` : ''}</span>
    </button>`;
  }).join('');

  const areas = gate || `<div class="cols">${cfg.areas.map((a) => {
    const r = C.rankArea(all, a.id, t, picks, cfg.nowLimit || 3);
    const rows = r.shown.map((x) => taskRow(x.task, t, { picks })).join('');
    const more = r.more > 0
      ? `<button class="more" data-act="view" data-view="plan">${r.more} more in Plan${r.urgentHidden ? `, ${r.urgentHidden} due or late` : ''}</button>`
      : '';
    return `<section class="area">
      <h2 class="rule">${esc(a.name)} <span class="count">${r.shown.length} of ${r.total}</span></h2>
      ${rows ? `<ol class="tasks">${rows}</ol>` : '<p class="empty">Nothing open.</p>'}
      ${more}
    </section>`;
  }).join('')}</div>`;

  const quick = gate ? '' : `<form class="quick" data-form="quick">
      <input name="text" aria-label="Add a task" placeholder="Add a task: Call the vet tomorrow p2 #Home" autocomplete="off" enterkeyhint="send">
      <button>Add</button>
    </form>`;

  const note = (store.day(t).note || {}).t || '';
  return `
    ${briefHtml}
    <section class="habits" aria-label="Habits today">
      <h2>Habits <span class="count">${doneCount} of ${habits.length} today</span></h2>
      ${habitHtml ? `<div class="stamps">${habitHtml}</div>` : '<p class="empty">No habits yet. Add the first one in Settings.</p>'}
    </section>
    ${areas}
    ${stale()}
    ${quick}
    <section class="note">
      <label for="note">Thoughts</label>
      <textarea id="note" data-note="${t}" rows="3" placeholder="A line about today">${esc(note)}</textarea>
    </section>`;
}

// ----- Plan -----

function planTarget(t) {
  const when = ui.when || (new Date().getHours() >= 15 ? 'tomorrow' : 'today');
  return { when, date: when === 'today' ? t : C.addDays(t, 1), label: when };
}

const QUADS = [
  ['do', 'Do first', 'important · urgent'],
  ['schedule', 'Schedule', 'important · not urgent'],
  ['quick', 'Fit in', 'urgent · less important'],
  ['later', 'Later', 'not urgent · less important'],
];

function viewPlan(t) {
  const gate = taskGate();
  if (gate) return gate;
  const cfg = store.config();
  const target = planTarget(t);
  const picks = store.picks(target.date);
  const all = tasks();
  const lateCount = all.filter((x) => C.effective(x, t).state === 'late').length;
  if (ui.filter === 'late' && !lateCount) ui.filter = 'all';
  const shown = all.filter((x) => (ui.filter === 'all' ? true : ui.filter === 'late' ? C.effective(x, t).state === 'late' : x.area === ui.filter));
  const rowOpt = { plan: true, picks, whenLabel: target.label };

  const limit = cfg.nowLimit || 3;
  const counts = cfg.areas.map((a) => {
    const n = all.filter((x) => x.area === a.id && picks.includes(x.id)).length;
    return `<span class="${n > limit ? 'over' : ''}">${esc(a.name)} ${n} of ${limit}</span>`;
  }).join(' · ');
  const pickedTasks = picks.map((id) => all.find((x) => x.id === id)).filter(Boolean);
  const pickedHtml = pickedTasks.length
    ? `<section class="picked"><h2 class="rule">Picked for ${target.label} <span class="count">${counts}</span></h2>
        <ol class="tasks">${pickedTasks.map((x) => taskRow(x, t, { ...rowOpt, plan: true })).join('')}</ol></section>`
    : `<p class="hint">Tap a star to pick a task for ${target.label}. The plan is ${limit} for each area.</p>`;

  const filters = [['all', 'All'], ...cfg.areas.map((a) => [a.id, a.name])];
  if (lateCount) filters.push(['late', `Late ${lateCount}`]);

  const quads = QUADS.map(([key, name, sub]) => {
    const list = shown.filter((x) => C.quadrant(x, t) === key && !pickedTasks.includes(x)).sort((a, b) => C.compareTasks(a, b, t));
    const open = ui.open[key];
    const rows = (open ? list : list.slice(0, 6)).map((x) => taskRow(x, t, rowOpt)).join('');
    const toggle = list.length > 6
      ? `<button class="more" data-act="open" data-value="${key}">${open ? 'Show fewer' : `Show all ${list.length}`}</button>`
      : '';
    return `<section class="quad">
      <header><h3>${name}</h3><span class="sub">${sub}</span><span class="count">${list.length}</span></header>
      ${rows ? `<ol class="tasks">${rows}</ol>` : '<p class="empty">Empty.</p>'}
      ${toggle}
    </section>`;
  }).join('');

  return `
    <div class="bar">
      <span class="barlabel">Plan for</span>
      ${seg('when', target.when, [['today', 'Today'], ['tomorrow', 'Tomorrow']], 'Plan for')}
      <span class="barlabel">Show</span>
      ${seg('filter', ui.filter, filters, 'Show')}
    </div>
    ${stale()}
    ${pickedHtml}
    <div class="matrix">${quads}</div>`;
}

// ----- Trends -----

function trendWindow(t) {
  if (ui.range === 'year') {
    const year = ui.year || Number(t.slice(0, 4));
    const from = `${year}-01-01`;
    const to = `${year}-12-31`;
    return {
      year, from, to,
      start: C.addDays(from, -C.parseYmd(from).getDay()),
      end: C.addDays(to, 6 - C.parseYmd(to).getDay()),
    };
  }
  const weeks = { week: 1, month: 5, quarter: 13 }[ui.range];
  const end = C.addDays(t, 6 - C.parseYmd(t).getDay()); // Saturday of this week
  const start = C.addDays(end, -(weeks * 7 - 1)); // a Sunday
  return { start, end, from: start, to: end };
}

// First year with data: the earliest start among the habits.
function firstYear(t) {
  const cfg = store.config();
  const dates = [cfg.started, ...cfg.habits.map((h) => h.since)].filter(Boolean);
  return Number((dates.sort()[0] || t).slice(0, 4));
}

function trendPaths() {
  const t = today();
  const { from, to } = trendWindow(t);
  const paths = new Set([Store.monthPath(t)]);
  for (let d = from; d <= to && d <= t; d = C.addDays(d, 14)) paths.add(Store.monthPath(d));
  if (to <= t) paths.add(Store.monthPath(to));
  return [...paths];
}

function viewTrends(t) {
  const cfg = store.config();
  const w = trendWindow(t);
  const live = cfg.habits.filter((h) => !h.archived);
  const started = live.filter((h) => !h.since || h.since <= t);
  const upcoming = live.filter((h) => h.since && h.since > t);
  const dense = ui.range === 'quarter' || ui.range === 'year';
  const days = [];
  for (let d = w.start; d <= w.end; d = C.addDays(d, 1)) days.push(d);
  const weeks = days.length / 7;

  const monthRow = dense
    ? `<div class="months" style="--weeks:${weeks}" aria-hidden="true">${Array.from({ length: weeks }, (_, i) => {
      const week = days.slice(i * 7, i * 7 + 7);
      // Label the week that holds the first day of a month, and the first week.
      const first = week.find((d) => d.endsWith('-01') && d >= w.from && d <= w.to) || (i === 0 ? week.find((d) => d >= w.from) : null);
      return first ? `<span style="grid-column:${i + 1}">${MONTHS[Number(first.slice(5, 7)) - 1]}</span>` : '';
    }).join('')}</div>`
    : '';

  const names = { on: 'done', off: 'not done', nodata: 'no record', na: 'before the start', future: 'not yet', pad: '' };
  const rows = started.map((h) => {
    const st = stateOf(h, t);
    const s = C.habitStats(st, w.from, w.to);
    const run = C.streak(st, t);
    const cells = days.map((d) => {
      const state = d < w.from || d > w.to ? 'pad' : st(d);
      if (dense) return `<i class="${state}"${state === 'pad' ? '' : ` title="${esc(C.shortDate(d))}: ${names[state]}"`}></i>`;
      const num = C.parseYmd(d).getDate();
      const cls = `cell ${state}${d === t ? ' today' : ''}`;
      const what = `${h.name}, ${C.shortDate(d)}: ${names[state]}`;
      if (['future', 'na', 'pad'].includes(state)) return `<span class="${cls}" title="${esc(what)}">${num}</span>`;
      return `<button class="${cls}" data-act="habit" data-id="${esc(h.id)}" data-date="${d}" aria-pressed="${state === 'on'}" aria-label="${esc(what)}">${num}</button>`;
    }).join('');
    const facts = [
      s.total ? `${s.done} of ${s.total} days` : 'No days with a record',
      ui.range === 'year' || ui.range === 'quarter' ? (s.best >= 2 ? `best run ${s.best} days` : '') : (run >= 2 ? `${run} days in a row` : ''),
    ].filter(Boolean).join('<br>');
    const grid = dense
      ? `${monthRow}<div class="dense ${ui.range}" style="--weeks:${weeks}">${cells}</div>`
      : `<div class="dow7" aria-hidden="true"><span>S</span><span>M</span><span>T</span><span>W</span><span>T</span><span>F</span><span>S</span></div><div class="days">${cells}</div>`;
    return `<article class="trend">
      <div class="tinfo">
        <h3>${esc(h.name)}</h3>
        <div class="rate">${s.rate === null ? '–' : `${Math.round(s.rate * 100)}<small>%</small>`}</div>
        <p class="sub">${facts}</p>
      </div>
      <div class="tgrid${ui.range === 'quarter' ? ' narrow' : ''}">${grid}</div>
    </article>`;
  }).join('');

  const thisYear = Number(t.slice(0, 4));
  const year = w.year || thisYear;
  const stepper = ui.range === 'year'
    ? `<div class="yearstep">
        <button data-act="year" data-value="${year - 1}" aria-label="Year before" ${year <= firstYear(t) ? 'disabled' : ''}>‹</button>
        <strong>${year}</strong>
        <button data-act="year" data-value="${year + 1}" aria-label="Year after" ${year >= thisYear ? 'disabled' : ''}>›</button>
      </div>`
    : `<span class="hint">${esc(C.shortDate(w.from))} to ${esc(C.shortDate(w.to))}</span>`;
  const legend = dense
    ? '<div class="legend"><span><i class="on"></i>Done</span><span><i></i>Not done</span><span><i class="nodata"></i>No record</span></div>'
    : '<p class="hint">Tap a day to correct it.</p>';
  const soon = upcoming.map((h) => `<li>${esc(h.name)} starts ${esc(C.shortDate(h.since))}, ${h.since.slice(0, 4)}.</li>`).join('');

  return `
    <div class="bar">
      ${seg('range', ui.range, [['week', 'Week'], ['month', '5 weeks'], ['quarter', '13 weeks'], ['year', 'Year']], 'Range')}
      ${stepper}
    </div>
    <div class="trendlist">${rows || '<p class="empty">No habits yet. Add the first one in Settings.</p>'}</div>
    ${rows ? legend : ''}
    ${soon ? `<ul class="hint">${soon}</ul>` : ''}`;
}

// ----- Settings -----

let widgetText = null;

function fetchWidget() {
  return fetch(WIDGET_URL, { cache: 'no-store' }).then((r) => {
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.text();
  });
}

// The older copy command. It works in some browsers that block the clipboard API.
function oldCopy(text) {
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.cssText = 'position:fixed;top:0;opacity:0';
  document.body.append(area);
  area.select();
  area.setSelectionRange(0, text.length);
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch (e) {
    ok = false;
  }
  area.remove();
  return ok;
}

// ----- Settings sections that need the Worker -----

function accountSection() {
  if (ME.status === 'auth') {
    return `<section><h2 class="rule">Account</h2><p class="sub">The sign-in ended.</p>
      <p><button class="primary" data-act="reload">Sign in again</button></p></section>`;
  }
  if (ME.status !== 'ok') return `<section><h2 class="rule">Account</h2><p class="sub">${ME.status === 'loading' ? 'Loading.' : 'No connection. Changes stay on this device.'}</p></section>`;
  return `<section>
      <h2 class="rule">Account</h2>
      <p class="sub">Signed in as ${esc(ME.email)}. Your habits, tokens, and settings belong to this login only.</p>
      <p><a class="btn" href="/cdn-cgi/access/logout">Sign out</a></p>
    </section>`;
}

function demoSection() {
  return `<section>
      <h2 class="rule">Tasks and sync</h2>
      <p class="sub">This is the demo, so it connects to nothing.</p>
      ${location.hostname.endsWith('github.io') ? '<p class="hint">Your own board runs on your Cloudflare Worker. The README of the code repo says how to set it up.</p>' : `<p><a href="${esc(location.pathname)}#settings">Open the real board</a> to connect them.</p>`}
    </section>`;
}

function taskSection() {
  const has = ME.secrets.includes('todoist');
  const problem = T.status === 'auth' || T.status === 'error' ? `<p class="hint warn">${esc(T.error)}</p>` : '';
  return `<section>
      <h2 class="rule">Tasks</h2>
      <p class="sub">${has ? 'Todoist is connected.' : 'Connect Todoist to see your tasks on the board.'}</p>
      ${problem}
      <form data-form="todoist" class="stack">
        <label>Todoist API token <input type="password" name="token" autocomplete="off" placeholder="${has ? 'Saved. Type a new one to replace it.' : 'From Todoist: Settings, Integrations, Developer'}"></label>
        <div class="row"><button class="primary">Save</button>${has ? '<button type="button" data-act="secret-off" data-name="todoist">Remove</button>' : ''}</div>
      </form>
      <p class="hint">The server keeps the token encrypted, and sends it only to Todoist. No device keeps it. More task apps can come later.</p>
    </section>`;
}

function backupSection() {
  const b = ME.backup;
  const state = b ? `Backup to ${esc(b.owner)}/${esc(b.repo)}. ${b.waiting ? `${b.waiting} files wait for the next backup.` : 'All files are backed up.'}` : 'No backup yet.';
  return `<section>
      <h2 class="rule">Backup to GitHub</h2>
      <p class="sub">${state} The server writes changed files to your private repo each night.</p>
      <form data-form="github" class="stack">
        <label>GitHub user <input name="owner" value="${esc(b ? b.owner : '')}" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
        <label>Private repo <input name="repo" value="${esc(b ? b.repo : '')}" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
        <label>Token <input type="password" name="token" autocomplete="off" placeholder="${b ? 'Saved. Type a new one to replace it.' : 'Fine-grained token for this repo only'}"></label>
        <div class="row"><button class="primary">Save</button>${b ? '<button type="button" data-act="backup-now">Back up now</button><button type="button" data-act="secret-off" data-name="github">Remove</button>' : ''}</div>
      </form>
      <p class="hint">Give the token access to this one repo, with Contents set to read and write.</p>
    </section>`;
}

function widgetSection() {
  const keys = ME.widgetKeys.map((k) => `<li><span>${esc(k.label)} <span class="hint">${k.used ? `used ${esc(new Date(k.used).toLocaleDateString())}` : 'not used yet'}</span></span>
      <button data-act="widget-key-drop" data-id="${esc(k.id)}">Remove</button></li>`).join('');
  const fresh = ui.newKey
    ? `<div class="newkey"><p class="sub">Your new widget key. It shows only now.</p>
        <input readonly value="${esc(ui.newKey)}" aria-label="New widget key">
        <div class="row"><button class="primary" data-act="copy-key">Copy the key</button></div></div>`
    : '';
  return `<section>
      <h2 class="rule">Phone widget</h2>
      <p class="sub">The widget shows today's habits and the top tasks on the Home Screen and the Lock Screen. It runs in the free app Scriptable.</p>
      <ol class="steps">
        <li>Install Scriptable from the App Store.</li>
        <li>Copy the script. In Scriptable, tap +, paste, and name the script Life Board.</li>
        <li>Make a widget key here, and copy it.</li>
        <li>Run the script once in Scriptable. Paste the board address and the key.</li>
        <li>Add a Scriptable widget to the Home Screen. Edit it and choose the script Life Board.</li>
      </ol>
      <div class="row"><button data-act="copy-widget">Copy the widget script</button><a href="${WIDGET_URL}" target="_blank" rel="noopener">Open the script</a></div>
      <form data-form="widget-key" class="row">
        <input name="label" placeholder="Name, such as iPhone" aria-label="Name of the widget key" maxlength="40">
        <button class="primary">Make a widget key</button>
      </form>
      ${fresh}
      ${keys ? `<ul class="rows">${keys}</ul>` : ''}
      <p class="hint">Board address: ${esc(location.origin)}. A key reads only what the widget shows. Widget parameter: type work or home to show one area.</p>
    </section>`;
}

function viewSettings(t) {
  if (!widgetText) fetchWidget().then((text) => { widgetText = text; }).catch(() => {});
  const cfg = store.config();
  const habitRows = cfg.habits.map((h) => `<li class="${h.archived ? 'archived' : ''}">
      <input data-change="habit-name" data-id="${esc(h.id)}" value="${esc(h.name)}" aria-label="Habit name">
      <label>Start <input type="date" data-change="habit-since" data-id="${esc(h.id)}" value="${esc(h.since || '')}"></label>
      <button data-act="habit-archive" data-id="${esc(h.id)}">${h.archived ? 'Restore' : 'Archive'}</button>
    </li>`).join('');

  const hours = Array.from({ length: 7 }, (_, i) => `<option value="${i}" ${i === (cfg.dayStartHour ?? 3) ? 'selected' : ''}>${i === 0 ? 'midnight' : `${i} am`}</option>`).join('');
  const limits = [1, 2, 3, 4, 5, 6, 7].map((n) => `<option ${n === (cfg.nowLimit || 3) ? 'selected' : ''}>${n}</option>`).join('');

  const areaOptions = [...cfg.areas.map((a) => [a.id, a.name]), ['hide', 'Hide']];
  const projectRows = T.lists.map((p) => {
    const cur = (cfg.projectArea || {})[p.id] || C.guessArea(p.name);
    return `<li><span>${esc(p.name)}</span><select data-change="project-area" data-id="${esc(p.id)}" aria-label="Area for ${esc(p.name)}">${areaOptions
      .map(([v, name]) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(name)}</option>`).join('')}</select></li>`;
  }).join('');

  return `
    <div class="settings">
    ${DEMO ? '' : accountSection()}
    <section>
      <h2 class="rule">Habits</h2>
      ${habitRows ? `<ul class="rows">${habitRows}</ul>` : ''}
      <form data-form="habit-add" class="row">
        <input name="name" placeholder="New habit" aria-label="New habit name" required>
        <label>Start <input type="date" name="since" value="${t}"></label>
        <button class="primary">Add</button>
      </form>
      <p class="hint">A habit shows on the board from its start date. An archived habit keeps its history.</p>
    </section>
    <section>
      <h2 class="rule">Board</h2>
      <div class="stack">
        <label>Tasks for each area on Now <select data-change="cfg-limit">${limits}</select></label>
        <label>A day starts at <select data-change="cfg-hour">${hours}</select></label>
        <label class="checkline"><input type="checkbox" data-change="wake" ${ui.wake ? 'checked' : ''}> Keep the screen on while the board is open (this device)</label>
        <label class="checkline"><input type="checkbox" data-change="cfg-flip" ${cfg.flipPriority ? 'checked' : ''}> My priorities look reversed (P1 shows as P4)</label>
      </div>
    </section>
    ${DEMO ? demoSection() : taskSection()}
    ${projectRows ? `<section><h2 class="rule">Lists</h2><p class="sub">Choose where each list of ${esc(T.label)} shows.</p><ul class="rows">${projectRows}</ul></section>` : ''}
    ${DEMO ? '' : backupSection()}
    ${DEMO ? '' : widgetSection()}
    <section>
      <h2 class="rule">Data</h2>
      <p class="sub">Save a copy of the habits, notes, and settings. The copy has no tokens.</p>
      <button data-act="export">Export as JSON</button>
    </section>
    </div>`;
}

// ---------- toast ----------

let toastTimer = null;
let undoFn = null;

function toast(text, undo = null) {
  const el = $('#toast');
  undoFn = undo;
  el.hidden = true;
  el.innerHTML = `<span>${esc(text)}</span>${undo ? '<button data-act="undo">Undo</button>' : ''}`;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; undoFn = null; }, undo ? 7000 : 3500);
}

// ---------- actions ----------

const ACTIONS = {
  view(el) {
    ui.view = el.dataset.view;
    ui.moveId = null;
    history.replaceState(null, '', ui.view === 'now' ? location.pathname + location.search : `#${ui.view}`);
    showView();
    if (ui.view === 'trends') store.sync(trendPaths());
  },
  'sync-now'() {
    if (store.status === 'auth') location.reload();
    else refresh();
  },
  habit(el) {
    const { id, date } = el.dataset;
    store.setHabit(date, id, !store.isDone(id, date));
    ui.just = `${id}|${date}`;
    render(true);
  },
  done(el) {
    const task = tasks().find((x) => x.id === el.dataset.id);
    const row = el.closest('.task');
    if (!task || row.classList.contains('leaving')) return;
    row.classList.add('leaving');
    setTimeout(() => change(
      () => { T.tasks = T.tasks.filter((x) => x.id !== task.id); },
      (a) => a.close(task.id),
      `${T.label} did not accept the change. The task is still open.`,
    ), 400);
    const undo = task.recurring ? null : async () => {
      try {
        await source.reopen(task.id);
      } catch {
        toast(`${T.label} did not reopen the task.`);
      }
      loadTasks();
    };
    toast(task.recurring ? `Done. ${T.label} sets the next date for "${plain(task.title)}".` : `Done: ${plain(task.title)}`, undo);
  },
  pick(el) {
    const t = today();
    const target = planTarget(t);
    const { id } = el.dataset;
    const picks = store.picks(target.date);
    const next = picks.includes(id) ? picks.filter((x) => x !== id) : [...picks, id];
    store.setPicks(target.date, next);
    if (next.length > picks.length) {
      const cfg = store.config();
      const all = tasks();
      const task = all.find((x) => x.id === id);
      const area = cfg.areas.find((a) => a.id === (task && task.area));
      const n = all.filter((x) => task && x.area === task.area && next.includes(x.id)).length;
      if (area && n > (cfg.nowLimit || 3)) toast(`${n} picked for ${area.name}. The plan is ${cfg.nowLimit || 3}.`);
    }
    render(true);
  },
  move(el) {
    ui.moveId = ui.moveId === el.dataset.id ? null : el.dataset.id;
    render(true);
  },
  resched(el) {
    const { id, value } = el.dataset;
    const date = C.rescheduleDate(value, today());
    ui.moveId = null;
    change(
      () => {
        const t = T.tasks.find((x) => x.id === id);
        if (t) Object.assign(t, { due: date, time: null });
      },
      (a) => a.setDue(id, date),
      `${T.label} did not accept the new date.`,
    );
    toast(`Moved to ${C.shortDate(date)}`);
  },
  when(el) {
    ui.when = el.dataset.value;
    render(true);
  },
  filter(el) {
    ui.filter = el.dataset.value;
    render(true);
  },
  range(el) {
    ui.range = el.dataset.value;
    saveUi();
    render(true);
    store.sync(trendPaths());
  },
  year(el) {
    ui.year = Number(el.dataset.value);
    render(true);
    store.sync(trendPaths());
  },
  open(el) {
    ui.open[el.dataset.value] = !ui.open[el.dataset.value];
    render(true);
  },
  'habit-archive'(el) {
    store.setConfig((c) => {
      const h = c.habits.find((x) => x.id === el.dataset.id);
      if (h) h.archived = !h.archived;
    });
    render(true);
  },
  async 'secret-off'(el) {
    try {
      await apiCall(`secrets/${el.dataset.name}`, 'DELETE');
    } catch (err) {
      toast(err.message);
    }
    await loadMe();
    if (el.dataset.name === 'todoist') {
      localStorage.removeItem(`${NS}:tasks`);
      await loadTasks();
    }
    render(true);
  },
  async 'backup-now'() {
    toast('Backing up.');
    try {
      const r = await apiCall('backup', 'POST', {});
      toast(r.error ? `Backup: ${r.error}` : `Backup done. ${r.written} files written.`);
    } catch (err) {
      toast(err.message);
    }
    await loadMe();
    render(true);
  },
  async 'widget-key-drop'(el) {
    try {
      await apiCall(`widget-keys/${encodeURIComponent(el.dataset.id)}`, 'DELETE');
    } catch (err) {
      toast(err.message);
    }
    await loadMe();
    render(true);
  },
  async 'copy-key'() {
    try {
      await navigator.clipboard.writeText(ui.newKey);
      toast('The key is copied.');
    } catch {
      toast(oldCopy(ui.newKey) ? 'The key is copied.' : 'Select the key and copy it.');
    }
  },
  reload() {
    location.reload();
  },
  export() {
    const blob = new Blob([JSON.stringify(store.exportAll(), null, 1)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `life-board-${today()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  },
  // Safari allows a copy only during the tap. Settings loads the script first,
  // so the copy can start at once. If the script is not loaded yet, it goes in as a promise.
  async 'copy-widget'() {
    const done = () => toast('The widget script is copied. Paste it into a new script in Scriptable.');
    try {
      if (widgetText) {
        await navigator.clipboard.writeText(widgetText);
      } else {
        const blob = fetchWidget().then((t) => new Blob([t], { type: 'text/plain' }));
        await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })]);
      }
      done();
    } catch (e) {
      if (widgetText && oldCopy(widgetText)) return done();
      console.warn('copy-widget:', e);
      toast('The copy did not work. Open the script and copy it from there.');
    }
  },
  undo() {
    const fn = undoFn;
    $('#toast').hidden = true;
    undoFn = null;
    if (fn) fn();
  },
};

// Draw a view that the user opened, with the short entry motion.
function showView() {
  render(true);
  const view = $('#view');
  view.classList.remove('enter');
  // A hidden page does not run animations, so the content would stay invisible.
  if (document.visibilityState === 'visible') {
    void view.offsetWidth;
    view.classList.add('enter');
  }
  window.scrollTo(0, 0);
}

const FORMS = {
  quick(form) {
    const text = form.elements.text.value.trim();
    if (!text) return;
    form.elements.text.value = '';
    change(() => {}, (a) => a.add(text), `${T.label} did not add the task.`);
    toast(`Sent to ${T.label}`);
  },
  'habit-add'(form) {
    const name = form.elements.name.value.trim();
    if (!name) return;
    const since = form.elements.since.value || today();
    store.setConfig((c) => {
      c.habits.push({ id: C.slug(name, c.habits.map((h) => h.id)), name, since });
    });
    render(true);
    toast(since > today() ? `${name} starts ${C.shortDate(since)}.` : `${name} is on the board.`);
  },
  async todoist(form) {
    const token = form.elements.token.value.trim();
    if (!token) return;
    form.elements.token.value = '';
    try {
      await apiCall('secrets/todoist', 'PUT', { token });
      toast('Todoist is connected.');
    } catch (err) {
      toast(err.message);
    }
    await loadMe();
    T.at = 0;
    render(true);
    await loadTasks();
  },
  async github(form) {
    const value = {
      owner: form.elements.owner.value.trim(),
      repo: form.elements.repo.value.trim(),
      token: form.elements.token.value.trim(),
    };
    if (!value.owner || !value.repo || !value.token) {
      toast('Fill in the user, the repo, and the token.');
      return;
    }
    form.elements.token.value = '';
    try {
      await apiCall('secrets/github', 'PUT', value);
      toast('The backup repo is saved.');
    } catch (err) {
      toast(err.message);
    }
    await loadMe();
    render(true);
  },
  async 'widget-key'(form) {
    try {
      const r = await apiCall('widget-keys', 'POST', { label: form.elements.label.value.trim() || 'Widget' });
      ui.newKey = r.key;
    } catch (err) {
      toast(err.message);
    }
    await loadMe();
    render(true);
  },
};

const CHANGES = {
  'habit-name'(el) {
    const name = el.value.trim();
    if (!name) return;
    store.setConfig((c) => {
      const h = c.habits.find((x) => x.id === el.dataset.id);
      if (h) h.name = name;
    });
  },
  'habit-since'(el) {
    store.setConfig((c) => {
      const h = c.habits.find((x) => x.id === el.dataset.id);
      if (h) h.since = el.value || null;
    });
  },
  'cfg-limit'(el) {
    store.setConfig((c) => { c.nowLimit = Number(el.value) || 3; });
  },
  'cfg-hour'(el) {
    store.setConfig((c) => { c.dayStartHour = Number(el.value) || 0; });
    render(true);
  },
  'cfg-flip'(el) {
    store.setConfig((c) => { c.flipPriority = el.checked; });
    // The server reads the priorities with this setting, so it needs the new config first.
    store.sync().then(loadTasks);
  },
  'project-area'(el) {
    store.setConfig((c) => {
      c.projectArea = c.projectArea || {};
      c.projectArea[el.dataset.id] = el.value;
    });
  },
  wake(el) {
    ui.wake = el.checked;
    saveUi();
    applyWake();
  },
};

document.addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-act]');
  if (el && ACTIONS[el.dataset.act]) ACTIONS[el.dataset.act](el);
});

document.addEventListener('submit', (ev) => {
  const form = ev.target.closest('[data-form]');
  if (!form) return;
  ev.preventDefault();
  FORMS[form.dataset.form](form);
});

document.addEventListener('change', (ev) => {
  const el = ev.target.closest('[data-change]');
  if (el && CHANGES[el.dataset.change]) CHANGES[el.dataset.change](el);
});

// The note saves a short time after the last key, and when the field loses focus.
let noteTimer = null;
let noteFlush = null;

document.addEventListener('input', (ev) => {
  const el = ev.target.closest('[data-note]');
  if (!el) return;
  clearTimeout(noteTimer);
  noteFlush = () => {
    store.setNote(el.dataset.note, el.value);
    noteFlush = null;
  };
  noteTimer = setTimeout(() => noteFlush && noteFlush(), 800);
});

document.addEventListener('focusout', () => {
  clearTimeout(noteTimer);
  if (noteFlush) noteFlush();
  if (pending) setTimeout(() => render(), 0);
});

// ---------- keep the screen on ----------

let wakeLock = null;

async function applyWake() {
  try {
    if (ui.wake && 'wakeLock' in navigator && document.visibilityState === 'visible') {
      wakeLock = await navigator.wakeLock.request('screen');
    } else if (wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch {
    wakeLock = null; // The browser refused. The screen follows the device setting.
  }
}

// ---------- start ----------

// Learn who is signed in, then sync with the Worker. A different person on this
// device starts with an empty local copy, so that no data mixes.
async function connect() {
  if (DEMO) return;
  await loadMe();
  if (ME.status === 'auth') {
    store._setStatus('auth', 'Sign in again to sync.');
    return;
  }
  if (ME.status !== 'ok') return;
  const last = localStorage.getItem(`${NS}:email`);
  if (last && last !== ME.email) {
    store.clearLocal();
    store.ensureConfig();
    localStorage.removeItem(`${NS}:tasks`);
    Object.assign(T, { lists: [], tasks: [], status: 'none', at: 0, sig: '' });
  }
  localStorage.setItem(`${NS}:email`, ME.email);
  if (!store.connected()) store.setRemote(new WorkerRemote({ fetchFn: netFetch }), 'worker');
}

// The server needs the time zone of the user to know which day it is.
// The board saves it only after a sync, so that a new device cannot replace the shared config.
function saveZone() {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (tz && store.status === 'ok' && store.config().tz !== tz) store.setConfig((c) => { c.tz = tz; });
}

async function refresh() {
  if (!DEMO && ME.status !== 'ok') {
    await connect();
    render();
  }
  if (!DEMO && store.status === 'auth' && ME.status === 'auth') return;
  await store.sync(ui.view === 'trends' ? trendPaths() : []);
  saveZone();
  loadTasks();
}

loadTaskCache();
showView();
applyWake();
connect().then(() => {
  render();
  return refresh();
});

let lastDay = today();
let lastHour = new Date().getHours();
setInterval(() => {
  const t = today();
  const hour = new Date().getHours();
  if (t !== lastDay || hour !== lastHour) {
    lastDay = t;
    lastHour = hour;
    render(); // a new day, or a new part of the day for the brief
  }
}, 30000);

setInterval(() => {
  if (document.visibilityState === 'visible') refresh();
}, 60000);

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    refresh();
    applyWake();
    render();
  }
});

window.addEventListener('storage', () => {
  store.dropCache();
  render();
});

window.addEventListener('online', refresh);

window.addEventListener('hashchange', () => {
  const next = VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'now';
  if (next !== ui.view) {
    ui.view = next;
    showView();
  }
});

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
