// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: deep-green; icon-glyph: check-circle;

// Life Board widget for Scriptable. It shows today's habits and the top tasks,
// in the same order as the board.
// This file is built by tools/build-widget.mjs. Do not edit it. Edit the parts.
// Setup: run the script once in the Scriptable app and type the tokens.
// The tokens stay in the iOS Keychain of this device.
// Widget parameter: an area name such as "work" or "home" shows only that area.

// ===== js/core.js =====

// Pure logic for the board. No DOM, no network, no storage.
// Dates are local calendar dates in the form 'YYYY-MM-DD'.

const DAY_MS = 86400000;

// ---------- dates ----------

function ymd(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function parseYmd(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function addDays(s, n) {
  const d = parseYmd(s);
  d.setDate(d.getDate() + n);
  return ymd(d);
}

// Number of days from a to b. Positive if b is later.
function daysBetween(a, b) {
  return Math.round((parseYmd(b) - parseYmd(a)) / DAY_MS);
}

// The board's "today". A day starts at startHour, so 1 am still counts as yesterday.
function todayYmd(now = new Date(), startHour = 0) {
  return ymd(new Date(now.getTime() - startHour * 3600000));
}

function monthOf(s) {
  return s.slice(0, 7);
}

// Convert a Todoist due value to a local date and an optional time.
// Forms: 'YYYY-MM-DD', 'YYYY-MM-DDTHH:MM:SS' (floating), 'YYYY-MM-DDTHH:MM:SSZ' (UTC).
function splitDue(value) {
  if (!value) return { date: null, time: null };
  if (value.length <= 10) return { date: value, time: null };
  if (value.endsWith('Z')) {
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return { date: value.slice(0, 10), time: null };
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return { date: ymd(d), time: `${hh}:${mm}` };
  }
  return { date: value.slice(0, 10), time: value.slice(11, 16) || null };
}

// ---------- priority ----------

// The date that drives urgency: the earlier of the due date and the deadline.
function taskDate(task) {
  if (task.due && task.deadline) return task.due < task.deadline ? task.due : task.deadline;
  return task.due || task.deadline || null;
}

// Effective priority. Levels are 1 (do it) to 4 (can wait), as in the Todoist app.
// The date raises the level: 7 days left = 1 level, 2 days left = 2 levels,
// today or late = level 1.
function effective(task, today) {
  const base = clampLevel(task.pri ?? 4);
  const date = taskDate(task);
  if (!date) return { level: base, base, left: null, state: 'none' };
  const left = daysBetween(today, date);
  if (left < 0) return { level: 1, base, left, state: 'late' };
  if (left === 0) return { level: 1, base, left, state: 'today' };
  if (left <= 2) return { level: clampLevel(base - 2), base, left, state: 'soon' };
  if (left <= 7) return { level: clampLevel(base - 1), base, left, state: 'week' };
  return { level: base, base, left, state: 'later' };
}

function clampLevel(n) {
  return Math.min(4, Math.max(1, n));
}

// Sort order: effective level, then date (earliest first, none last),
// then the level the user set, then age (oldest first).
function compareTasks(a, b, today) {
  const ea = effective(a, today);
  const eb = effective(b, today);
  if (ea.level !== eb.level) return ea.level - eb.level;
  const da = taskDate(a);
  const db = taskDate(b);
  if (da !== db) {
    if (!da) return 1;
    if (!db) return -1;
    return da < db ? -1 : 1;
  }
  if (ea.base !== eb.base) return ea.base - eb.base;
  return String(a.addedAt || '').localeCompare(String(b.addedAt || ''));
}

// The short list for one area. Picked tasks come first, in pick order.
// Then the list fills to `limit` by effective priority.
function rankArea(tasks, area, today, picks = [], limit = 3) {
  const open = tasks.filter((t) => t.area === area);
  const byId = new Map(open.map((t) => [t.id, t]));
  const picked = picks.map((id) => byId.get(id)).filter(Boolean);
  const pickedIds = new Set(picked.map((t) => t.id));
  const rest = open
    .filter((t) => !pickedIds.has(t.id))
    .sort((a, b) => compareTasks(a, b, today));
  const shown = picked.map((t) => ({ task: t, e: effective(t, today), picked: true }));
  for (const t of rest) {
    if (shown.length >= limit) break;
    shown.push({ task: t, e: effective(t, today), picked: false });
  }
  const urgentHidden = rest
    .slice(Math.max(0, shown.length - picked.length))
    .filter((t) => ['late', 'today'].includes(effective(t, today).state)).length;
  return { shown, total: open.length, more: open.length - shown.length, urgentHidden };
}

// Eisenhower quadrant. Important = level 1 or 2 as set by the user.
// Urgent = late, due today, or due in 2 days or fewer.
function quadrant(task, today) {
  const e = effective(task, today);
  const important = e.base <= 2;
  const urgent = ['late', 'today', 'soon'].includes(e.state);
  if (important && urgent) return 'do';
  if (important) return 'schedule';
  if (urgent) return 'quick';
  return 'later';
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function shortDate(s) {
  const d = parseYmd(s);
  return `${MONTHS[d.getMonth()]} ${d.getDate()}`;
}

function dueLabel(task, today) {
  const date = taskDate(task);
  if (!date) return '';
  const left = daysBetween(today, date);
  const time = task.time && date === task.due ? ` ${task.time}` : '';
  if (left < 0) return `${-left} d late`;
  if (left === 0) return `today${time}`;
  if (left === 1) return `tomorrow${time}`;
  if (left <= 6) return `${WEEKDAYS[parseYmd(date).getDay()]}${time}`;
  return shortDate(date);
}

// Target date for the one-tap reschedule buttons.
function rescheduleDate(kind, today) {
  const dow = parseYmd(today).getDay();
  if (kind === 'today') return today;
  if (kind === 'tomorrow') return addDays(today, 1);
  if (kind === 'weekend') return dow === 6 ? addDays(today, 1) : addDays(today, 6 - dow);
  if (kind === 'nextweek') return addDays(today, ((8 - dow) % 7) || 7);
  throw new Error(`unknown reschedule kind: ${kind}`);
}

// ---------- config and habits ----------

// `started` is the first day of use. Before it, a day with no mark has no record.
// From it, a day with no mark counts as not done.
function defaultConfig(today) {
  return {
    v: 1,
    u: 0,
    started: today,
    dayStartHour: 3,
    nowLimit: 3,
    flipPriority: false,
    areas: [
      { id: 'work', name: 'Work' },
      { id: 'home', name: 'Home' },
    ],
    projectArea: {},
    habits: [],
  };
}

// First guess for a Todoist project that has no area yet.
function guessArea(projectName) {
  return /\b(work|job|office|research|career)\b/i.test(projectName || '') ? 'work' : 'home';
}

// State of one habit on one day:
//   future  after today
//   na      before the habit started
//   on/off  from the mark
//   nodata  no mark, before the first day of use (old history with gaps)
function dayState(habit, mark, date, today, started) {
  if (date > today) return 'future';
  if (habit.since && date < habit.since) return 'na';
  if (mark) return mark.v ? 'on' : 'off';
  return started && date < started ? 'nodata' : 'off';
}

function habitsOn(cfg, date) {
  return cfg.habits.filter((h) => !h.archived && (!h.since || h.since <= date));
}

function slug(name, taken = []) {
  const base = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'habit';
  let id = base;
  let n = 2;
  while (taken.includes(id)) id = `${base}-${n++}`;
  return id;
}

// Count of done days and of days that count, from `from` to `to` (both included).
// Only the states 'on' and 'off' count. stateOf(date) gives the state of a day.
function habitStats(stateOf, from, to) {
  let done = 0;
  let total = 0;
  let best = 0;
  let run = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const s = stateOf(d);
    if (s === 'on') {
      done += 1;
      total += 1;
      run += 1;
      if (run > best) best = run;
    } else {
      run = 0;
      if (s === 'off') total += 1;
    }
  }
  return { done, total, best, rate: total ? done / total : null };
}

// Current streak in days. A day that is not done yet today does not break it.
function streak(stateOf, today) {
  let d = stateOf(today) === 'on' ? today : addDays(today, -1);
  let n = 0;
  while (n < 2000 && stateOf(d) === 'on') {
    n += 1;
    d = addDays(d, -1);
  }
  return n;
}

// ---------- brief ----------

// The short text at the top of the Now view. Input:
//   hour            local hour, 0 to 23
//   habitsToday     [{ name, done, run }] for today
//   habitsYesterday [{ name, done }] for yesterday
//   hasTasks, dueToday, late, picksToday, picksTomorrow
function brief(x) {
  const part = x.hour < 12 ? 'morning' : x.hour < 17 ? 'afternoon' : 'evening';
  const lines = [];
  const names = (list) => list.map((h) => h.name).join(', ');
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

  if (part === 'morning' && x.habitsYesterday.length) {
    const n = x.habitsYesterday.length;
    const missed = x.habitsYesterday.filter((h) => !h.done);
    let text = `Yesterday: ${n - missed.length} of ${plural(n, 'habit')}.`;
    if (missed.length && missed.length < n) text += ` Missed: ${names(missed)}.`;
    lines.push(text);
  }
  if (part !== 'morning' && x.habitsToday.length) {
    const left = x.habitsToday.filter((h) => !h.done);
    lines.push(left.length ? `Still open today: ${names(left)}.` : 'All habits are done today.');
  }
  const top = [...x.habitsToday].sort((a, b) => b.run - a.run)[0];
  if (top && top.run >= 3) lines.push(`${top.name} is at ${top.run} days in a row.`);

  let needsPlan = false;
  if (x.hasTasks) {
    if (x.dueToday && x.late) lines.push(`${plural(x.dueToday, 'task')} due today, and ${x.late} late.`);
    else if (x.dueToday) lines.push(`${plural(x.dueToday, 'task')} due today.`);
    else if (x.late) lines.push(`${plural(x.late, 'task')} late.`);
    else lines.push('Nothing is due today.');
    if (part === 'evening') {
      needsPlan = x.picksTomorrow === 0;
      lines.push(needsPlan ? 'Tomorrow has no plan yet.' : `${x.picksTomorrow} picked for tomorrow.`);
    } else {
      needsPlan = x.picksToday === 0;
      lines.push(needsPlan ? 'Nothing is picked for today yet.' : `${x.picksToday} picked for today.`);
    }
  }
  return { part, hello: `Good ${part}.`, lines, needsPlan };
}

// ---------- merge (last write wins for each record) ----------

function emptyMonth() {
  return { v: 1, days: {} };
}

function lww(a, b) {
  if (!b) return { rec: a, side: 'local' };
  if (!a) return { rec: b, side: 'remote' };
  if ((a.u || 0) > (b.u || 0)) return { rec: a, side: 'local' };
  if ((b.u || 0) > (a.u || 0)) return { rec: b, side: 'remote' };
  return { rec: b, side: 'same' };
}

// Returns the merged data. remoteStale: the remote copy needs a push.
// localStale: the local copy changed, so the screen needs a new render.
function mergeMonth(local, remote) {
  const out = emptyMonth();
  let remoteStale = false;
  let localStale = false;
  const note = (side) => {
    if (side === 'local') remoteStale = true;
    if (side === 'remote') localStale = true;
  };
  const L = (local && local.days) || {};
  const R = (remote && remote.days) || {};
  for (const date of new Set([...Object.keys(L), ...Object.keys(R)])) {
    const a = L[date] || {};
    const b = R[date] || {};
    const day = {};
    const ids = new Set([...Object.keys(a.h || {}), ...Object.keys(b.h || {})]);
    if (ids.size) day.h = {};
    for (const id of ids) {
      const r = lww((a.h || {})[id], (b.h || {})[id]);
      day.h[id] = r.rec;
      note(r.side);
    }
    for (const key of ['note', 'picks']) {
      if (a[key] || b[key]) {
        const r = lww(a[key], b[key]);
        day[key] = r.rec;
        note(r.side);
      }
    }
    out.days[date] = day;
  }
  return { data: out, remoteStale, localStale };
}

function mergeConfig(local, remote) {
  const r = lww(local, remote);
  return { data: r.rec, remoteStale: r.side === 'local', localStale: r.side === 'remote' };
}

// ===== js/todoist.js =====

// Task source. Todoist holds the tasks. The board reads them and sends changes back.
// Todoist API v1: https://developer.todoist.com/api/v1/
// The API allows browser calls (CORS) with a personal token.


const TODOIST = 'https://api.todoist.com/api/v1';

class TodoistError extends Error {
  constructor(status, what) {
    super(`Todoist: ${what} failed with HTTP ${status}`);
    this.status = status;
  }
}

class Todoist {
  constructor({ token, fetchFn }) {
    this.token = token;
    this.fetchFn = fetchFn;
  }

  async _req(path, { method = 'GET', query, body } = {}) {
    const qs = query ? `?${new URLSearchParams(query)}` : '';
    const headers = { Authorization: `Bearer ${this.token}` };
    if (body) headers['Content-Type'] = 'application/json';
    const res = await this.fetchFn(`${TODOIST}${path}${qs}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
    });
    if (!res.ok) throw new TodoistError(res.status, `${method} ${path}`);
    if (res.status === 204) return null;
    return res.json();
  }

  // Read all pages. A page holds 200 records at most.
  async _all(path) {
    const out = [];
    let cursor = null;
    for (let page = 0; page < 30; page += 1) {
      const query = { limit: '200' };
      if (cursor) query.cursor = cursor;
      const body = await this._req(path, { query });
      const items = Array.isArray(body) ? body : body.results || [];
      out.push(...items);
      cursor = Array.isArray(body) ? null : body.next_cursor;
      if (!cursor) break;
    }
    return out;
  }

  listTasks() {
    return this._all('/tasks');
  }

  listProjects() {
    return this._all('/projects');
  }

  // For a recurring task, Todoist moves the task to its next date.
  close(id) {
    return this._req(`/tasks/${encodeURIComponent(id)}/close`, { method: 'POST' });
  }

  reopen(id) {
    return this._req(`/tasks/${encodeURIComponent(id)}/reopen`, { method: 'POST' });
  }

  // Todoist reads the text: "Call vet tomorrow p2 #Home".
  quickAdd(text) {
    return this._req('/tasks/quick', { method: 'POST', body: { text } });
  }

  setDue(id, date) {
    return this._req(`/tasks/${encodeURIComponent(id)}`, { method: 'POST', body: { due_date: date } });
  }
}

// Convert a Todoist task to the form the board uses. Returns null for a task to skip.
function normalizeTask(raw, cfg, projects) {
  if (raw.checked || raw.is_deleted) return null;
  if (raw.responsible_uid && raw.user_id && raw.responsible_uid !== raw.user_id) return null;
  const project = projects.find((p) => p.id === raw.project_id);
  const area = (cfg.projectArea || {})[raw.project_id] || guessArea(project && project.name);
  if (area === 'hide') return null;
  const due = raw.due || {};
  const when = splitDue(due.datetime || due.date || null);
  const level = Number(raw.priority) || 1;
  return {
    id: String(raw.id),
    title: raw.content || '',
    area,
    // The API stores 4 for the top level, which the app shows as P1.
    pri: cfg.flipPriority ? level : 5 - level,
    due: when.date,
    time: when.time,
    deadline: raw.deadline && raw.deadline.date ? raw.deadline.date.slice(0, 10) : null,
    recurring: !!due.is_recurring,
    project: project ? project.name : '',
    projectId: raw.project_id || null,
    addedAt: raw.added_at || raw.created_at || '',
    url: `https://app.todoist.com/app/task/${encodeURIComponent(raw.id)}`,
  };
}

// Sample tasks for the demo page (?demo). Same methods as Todoist. Nothing leaves the browser.
class DemoTasks {
  constructor(today) {
    const d = (n) => ({ date: addDays(today, n), is_recurring: false });
    const r = (n) => ({ date: addDays(today, n), is_recurring: true });
    this.n = 100;
    this.projects = [
      { id: 'p-work', name: 'Work' },
      { id: 'p-home', name: 'Home' },
      { id: 'p-self', name: 'Personal' },
    ];
    const t = (id, content, project_id, priority, due = null, extra = {}) =>
      ({ id, content, project_id, priority, due, checked: false, added_at: `2026-11-${10 + this.n++ % 18}`, ...extra });
    this.tasks = [
      t('d1', 'Send the weekly update', 'p-work', 4, d(2)),
      t('d2', 'Review the design document', 'p-work', 3, d(6)),
      t('d3', 'Reply to the planning thread', 'p-work', 2, d(0)),
      t('d4', 'Read the project plan', 'p-work', 2),
      t('d5', 'Delete the old branches', 'p-work', 1),
      t('d6', 'Draft the quarter summary', 'p-work', 3, d(12)),
      t('d7', 'Clean the cat litter', 'p-home', 2, r(-1)),
      t('d8', 'Take out the trash', 'p-home', 2, r(1)),
      t('d9', 'Renew the car registration', 'p-self', 1, d(5)),
      t('d10', 'Book the dentist', 'p-self', 1, null, { deadline: { date: addDays(today, 2) } }),
      t('d11', 'Plan date night', 'p-home', 3, d(3)),
      t('d12', 'Sort the garage shelf', 'p-home', 1),
      t('d13', 'Pay the water bill', 'p-home', 2, d(9)),
      t('d14', 'Call the bank about the fee', 'p-self', 1, d(-3)),
    ];
  }

  async listTasks() {
    return this.tasks.filter((x) => !x.checked).map((x) => ({ ...x }));
  }

  async listProjects() {
    return this.projects.map((p) => ({ ...p }));
  }

  async close(id) {
    const task = this.tasks.find((x) => x.id === id);
    if (!task) return;
    if (task.due && task.due.is_recurring) task.due = { ...task.due, date: addDays(task.due.date, 4) };
    else task.checked = true;
  }

  async reopen(id) {
    const task = this.tasks.find((x) => x.id === id);
    if (task) task.checked = false;
  }

  async quickAdd(text) {
    const level = /\bp([1-4])\b/i.exec(text);
    const project = /#(\w+)/.exec(text);
    const found = project && this.projects.find((p) => p.name.toLowerCase() === project[1].toLowerCase());
    this.tasks.push({
      id: `d${this.n++}`,
      content: text.replace(/\bp[1-4]\b/i, '').replace(/#\w+/, '').trim(),
      project_id: found ? found.id : 'p-home',
      priority: level ? 5 - Number(level[1]) : 1,
      due: null,
      checked: false,
      added_at: new Date().toISOString(),
    });
  }

  async setDue(id, date) {
    const task = this.tasks.find((x) => x.id === id);
    if (task) task.due = { date, is_recurring: false };
  }
}

// ===== js/widget-model.js =====

// What the phone widget shows. Pure logic, shared with the Scriptable script.
// Input: normalized tasks, the config, the month file of today, and today.
// `area` limits the tasks to one area ('work', 'home'). Null shows all areas.


const MAX_ROWS = 8;

function row(x, today) {
  return {
    id: x.task.id,
    title: x.task.title,
    url: x.task.url,
    label: dueLabel(x.task, today),
    state: x.e.state,
    level: x.e.level,
    picked: x.picked,
  };
}

// Find an area from the widget parameter. The match is on the id or the name.
function areaFromParam(cfg, param) {
  const p = String(param || '').trim().toLowerCase();
  if (!p) return null;
  const found = cfg.areas.find((a) => a.id.toLowerCase() === p || a.name.toLowerCase() === p);
  return found ? found.id : null;
}

function widgetModel({ tasks, cfg, month, today, area = null }) {
  const day = (month && month.days && month.days[today]) || {};
  const marks = day.h || {};
  const picks = (day.picks && day.picks.v) || [];
  const habits = habitsOn(cfg, today).map((h) => ({
    id: h.id,
    name: h.name,
    done: !!(marks[h.id] && marks[h.id].v),
  }));

  const pool = area ? tasks.filter((t) => t.area === area) : tasks;
  const areas = cfg.areas
    .filter((a) => !area || a.id === area)
    .map((a) => {
      const r = rankArea(pool, a.id, today, picks, MAX_ROWS);
      return { id: a.id, name: a.name, rows: r.shown.map((x) => row(x, today)), total: r.total };
    });

  // One list over all shown areas, for the small and Lock Screen widgets.
  const merged = rankArea(pool.map((t) => ({ ...t, area: '*' })), '*', today, picks, MAX_ROWS);
  const states = pool.map((t) => effective(t, today).state);

  return {
    today,
    habits,
    habitsLeft: habits.filter((h) => !h.done).length,
    areas,
    top: merged.shown.map((x) => row(x, today)),
    total: pool.length,
    late: states.filter((s) => s === 'late').length,
    dueToday: states.filter((s) => s === 'today').length,
  };
}

// ===== widget/main.js =====

// ---------- Scriptable part ----------
// Needs from the shared part: todayYmd, defaultConfig, normalizeTask, widgetModel, areaFromParam.

const KEY_TODOIST = 'life-board.todoist';
const KEY_GITHUB = 'life-board.github';
const CACHE_FILE = 'life-board-widget-cache.json';
const REFRESH_MIN = 15;

// ----- settings in the iOS Keychain -----

function readSettings() {
  const todoist = Keychain.contains(KEY_TODOIST) ? Keychain.get(KEY_TODOIST) : '';
  let github = null;
  if (Keychain.contains(KEY_GITHUB)) {
    try {
      github = JSON.parse(Keychain.get(KEY_GITHUB));
    } catch (e) {
      github = null;
    }
  }
  return { todoist, github: github && github.owner && github.repo && github.token ? github : null };
}

function boardUrl(settings) {
  const owner = settings.github ? settings.github.owner : '';
  return owner ? `https://${owner}.github.io/life-board/#now` : null;
}

// ----- network -----

class LoadError extends Error {
  constructor(source, status, text) {
    super(text);
    this.source = source;
    this.status = status;
  }
}

async function getText(url, headers, source) {
  const req = new Request(url);
  req.headers = headers;
  req.timeoutInterval = 20;
  let body;
  try {
    body = await req.loadString();
  } catch (e) {
    throw new LoadError(source, 0, `${source} did not answer.`);
  }
  const status = req.response ? req.response.statusCode : 0;
  return { status, body };
}

async function todoistAll(token, path) {
  const out = [];
  let cursor = null;
  for (let page = 0; page < 30; page += 1) {
    const qs = `limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const r = await getText(`https://api.todoist.com/api/v1${path}?${qs}`, { Authorization: `Bearer ${token}` }, 'Todoist');
    if (r.status === 401 || r.status === 403) throw new LoadError('Todoist', r.status, 'Todoist did not accept the token.');
    if (r.status >= 300) throw new LoadError('Todoist', r.status, `Todoist sent HTTP ${r.status}.`);
    const body = JSON.parse(r.body);
    out.push(...(Array.isArray(body) ? body : body.results || []));
    cursor = Array.isArray(body) ? null : body.next_cursor;
    if (!cursor) break;
  }
  return out;
}

// Returns the parsed file, or null if the file does not exist.
async function githubFile(gh, path) {
  const url = `https://api.github.com/repos/${encodeURIComponent(gh.owner)}/${encodeURIComponent(gh.repo)}/contents/${path}`;
  const r = await getText(url, {
    Authorization: `Bearer ${gh.token}`,
    Accept: 'application/vnd.github.raw+json',
    'X-GitHub-Api-Version': '2022-11-28',
  }, 'GitHub');
  if (r.status === 404) return null;
  if (r.status === 401 || r.status === 403) throw new LoadError('GitHub', r.status, 'GitHub did not accept the token.');
  if (r.status >= 300) throw new LoadError('GitHub', r.status, `GitHub sent HTTP ${r.status}.`);
  return JSON.parse(r.body);
}

async function loadFresh(settings, now) {
  let cfg = null;
  if (settings.github) {
    cfg = await githubFile(settings.github, 'config.json');
    if (!cfg) throw new LoadError('GitHub', 404, 'GitHub: the repo or config.json is not there.');
  }
  cfg = cfg || defaultConfig(todayYmd(now, 3));
  const today = todayYmd(now, cfg.dayStartHour ?? 3);
  const [month, rawTasks, projects] = await Promise.all([
    settings.github ? githubFile(settings.github, `habits/${today.slice(0, 7)}.json`) : null,
    settings.todoist ? todoistAll(settings.todoist, '/tasks') : [],
    settings.todoist ? todoistAll(settings.todoist, '/projects') : [],
  ]);
  const tasks = rawTasks.map((raw) => normalizeTask(raw, cfg, projects)).filter(Boolean);
  return { at: now.toISOString(), cfg, month, tasks, projects: projects.length };
}

function cachePath() {
  const fm = FileManager.local();
  return fm.joinPath(fm.documentsDirectory(), CACHE_FILE);
}

function readCache() {
  const fm = FileManager.local();
  const path = cachePath();
  if (!fm.fileExists(path)) return null;
  try {
    return JSON.parse(fm.readString(path));
  } catch (e) {
    return null;
  }
}

// Fresh data if the network works, else the last copy with the error.
async function loadData(settings, now) {
  try {
    const data = await loadFresh(settings, now);
    FileManager.local().writeString(cachePath(), JSON.stringify(data));
    return { data, error: null };
  } catch (e) {
    return { data: readCache(), error: e };
  }
}

// ----- look -----

const dyn = (light, dark) => Color.dynamic(new Color(light), new Color(dark));
const COL = {
  paper: dyn('#f6f2ea', '#161512'),
  ink: dyn('#211e1a', '#ece6d9'),
  ink2: dyn('#6b655b', '#a8a193'),
  ink3: dyn('#a59e91', '#6e685d'),
  line: dyn('#e1dacc', '#2e2b25'),
  moss: dyn('#3f6b52', '#86b996'),
  ember: dyn('#b5452a', '#ee8a66'),
  onFill: dyn('#f6f2ea', '#161512'),
};
const serif = (size) => new Font('IowanOldStyle-Roman', size);
const sans = (size) => Font.systemFont(size);
const sansBold = (size) => Font.semiboldSystemFont(size);

function text(parent, value, font, color, lines = 1) {
  const t = parent.addText(value);
  t.font = font;
  t.textColor = color;
  t.lineLimit = lines;
  return t;
}

function hstack(parent, spacing = 0) {
  const s = parent.addStack();
  s.layoutHorizontally();
  s.centerAlignContent();
  s.spacing = spacing;
  return s;
}

function vstack(parent, spacing = 0) {
  const s = parent.addStack();
  s.layoutVertically();
  s.spacing = spacing;
  return s;
}

function circle(parent, size, fill, ring) {
  const c = parent.addStack();
  c.size = new Size(size, size);
  c.cornerRadius = size / 2;
  if (fill) c.backgroundColor = fill;
  if (ring) {
    c.borderWidth = 1.5;
    c.borderColor = ring;
  }
  return c;
}

// A habit mark: a moss circle with a check when done, a ring when open.
function habitMark(parent, size, done) {
  const c = circle(parent, size, done ? COL.moss : null, done ? null : COL.ink3);
  if (done) {
    c.layoutHorizontally();
    c.centerAlignContent();
    c.addSpacer();
    const img = c.addImage(SFSymbol.named('checkmark').image);
    img.tintColor = COL.onFill;
    img.imageSize = new Size(size * 0.5, size * 0.5);
    c.addSpacer();
  }
  return c;
}

const isNow = (r) => r.level === 1;

// label: the width of the date label in points, or 0 for no label.
function taskRow(parent, r, { size = 13, label = 56, link = true } = {}) {
  const s = hstack(parent, 7);
  if (link && r.url) s.url = r.url;
  circle(s, 6, isNow(r) ? COL.ember : COL.ink3);
  text(s, r.title, sans(size), COL.ink);
  s.addSpacer();
  if (label && r.label) {
    // A fixed width keeps the label whole. The title is cut instead.
    const box = hstack(s, 0);
    box.size = new Size(label, 0);
    box.addSpacer();
    const t = text(box, r.label, sans(size - 2), isNow(r) ? COL.ember : COL.ink2);
    t.minimumScaleFactor = 0.75;
  }
  return s;
}

function dateHead(parent, now, big, month = 'long') {
  const v = vstack(parent, 0);
  text(v, now.toLocaleDateString(undefined, { weekday: 'long' }).toUpperCase(), sansBold(big ? 11 : 10), COL.ember);
  text(v, now.toLocaleDateString(undefined, { month, day: 'numeric' }), serif(big ? 24 : 20), COL.ink).minimumScaleFactor = 0.7;
  return v;
}

function hhmm(iso) {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function footer(parent, m, state) {
  const parts = [];
  if (m.late) parts.push(`${m.late} late`);
  if (m.dueToday) parts.push(`${m.dueToday} due today`);
  parts.push(`${m.total} open`);
  const when = state.error ? `Offline. From ${hhmm(state.data.at)}` : `Updated ${hhmm(state.data.at)}`;
  const f = hstack(parent, 0);
  text(f, parts.join(' · '), sans(10), COL.ink2);
  f.addSpacer();
  text(f, when, sans(10), state.error ? COL.ember : COL.ink3);
}

function emptyLine(parent, m) {
  text(parent, m.total ? 'Nothing more to show.' : 'No open tasks.', sans(12), COL.ink2);
}

// ----- one layout for each widget size -----

function drawSmall(w, m, now) {
  dateHead(w, now, false);
  w.addSpacer(6);
  if (m.habits.length) {
    const h = hstack(w, 5);
    for (const x of m.habits.slice(0, 7)) habitMark(h, 14, x.done);
    w.addSpacer(8);
  }
  const list = vstack(w, 5);
  for (const r of m.top.slice(0, m.habits.length ? 3 : 4)) taskRow(list, r, { size: 12, label: 0, link: false });
  if (!m.top.length) emptyLine(list, m);
  w.addSpacer();
}

function drawMedium(w, m, now, state) {
  const body = hstack(w, 14);
  body.topAlignContent();
  const left = vstack(body, 6);
  left.size = new Size(90, 0);
  dateHead(left, now, false, 'short');
  for (const x of m.habits.slice(0, 4)) {
    const h = hstack(left, 6);
    habitMark(h, 13, x.done);
    text(h, x.name, sans(12), x.done ? COL.ink2 : COL.ink);
  }
  left.addSpacer();
  const right = vstack(body, 7);
  for (const r of m.top.slice(0, 5)) taskRow(right, r, { size: 13, label: 46 });
  if (!m.top.length) emptyLine(right, m);
  right.addSpacer();
  if (state.error) text(right, `Offline. From ${hhmm(state.data.at)}`, sans(10), COL.ember);
}

function drawLarge(w, m, now, state, wide) {
  const head = hstack(w, 10);
  head.topAlignContent();
  dateHead(head, now, true);
  head.addSpacer();
  const habits = vstack(head, 5);
  for (const x of m.habits.slice(0, 5)) {
    const h = hstack(habits, 6);
    text(h, x.name, sans(12), x.done ? COL.ink2 : COL.ink);
    habitMark(h, 13, x.done);
  }
  w.addSpacer(12);

  const areas = m.areas.filter((a) => a.rows.length || m.areas.length === 1);
  const rowsEach = areas.length > 1 && !wide ? 4 : 8;
  const cols = wide ? hstack(w, 20) : vstack(w, 14);
  if (wide) cols.topAlignContent();
  for (const a of areas) {
    const col = vstack(cols, 7);
    const rule = col.addStack();
    rule.layoutHorizontally();
    rule.size = new Size(0, 1);
    rule.backgroundColor = COL.ink;
    rule.addSpacer();
    text(col, a.name.toUpperCase(), sansBold(10), COL.ink2);
    for (const r of a.rows.slice(0, rowsEach)) taskRow(col, r, { size: 13, label: 68 });
    if (!a.rows.length) emptyLine(col, m);
    const more = a.total - Math.min(a.rows.length, rowsEach);
    if (more > 0) text(col, `${more} more`, sans(10), COL.ink3);
  }
  if (!areas.length) emptyLine(w, m);
  w.addSpacer();
  footer(w, m, state);
}

function drawRectangular(w, m) {
  const list = m.top.slice(0, 3);
  if (!list.length) {
    text(w, 'No open tasks', sansBold(13), Color.white());
    return;
  }
  for (const r of list) text(w, `${isNow(r) ? '● ' : '○ '}${r.title}`, sans(13), Color.white());
}

function drawCircular(w, m) {
  w.addAccessoryWidgetBackground = true;
  const n = m.habits.length;
  const done = n - m.habitsLeft;
  const c = vstack(w, 0);
  const line = (value, font) => {
    const s = hstack(c, 0);
    s.addSpacer();
    text(s, value, font, Color.white());
    s.addSpacer();
  };
  c.addSpacer();
  line(n ? `${done}/${n}` : `${m.top.length}`, Font.boldRoundedSystemFont(16));
  line(n ? 'habits' : 'tasks', sans(9));
  c.addSpacer();
}

function inlineText(m) {
  const parts = [];
  if (m.habits.length) parts.push(m.habitsLeft ? `${m.habitsLeft} habits open` : 'Habits done');
  if (m.top.length) parts.push(m.top[0].title);
  return parts.join(' · ') || 'No open tasks';
}

function messageWidget(title, lines, url) {
  const w = new ListWidget();
  w.backgroundColor = COL.paper;
  w.setPadding(14, 14, 14, 14);
  text(w, title, serif(17), COL.ink);
  w.addSpacer(6);
  for (const l of lines) text(w, l, sans(12), COL.ink2, 3);
  w.addSpacer();
  if (url) w.url = url;
  return w;
}

function runUrl() {
  return `scriptable:///run/${encodeURIComponent(Script.name())}`;
}

// Build the widget for one family. state = { data, error }.
function buildWidget(family, state, settings, param, now) {
  if (!settings.todoist && !settings.github) {
    return messageWidget('Life Board', ['Not set up.', 'Tap here, then type the tokens.'], runUrl());
  }
  if (!state.data) {
    const why = state.error ? state.error.message : 'No data yet.';
    return messageWidget('Life Board', [why, 'Tap here to check the tokens.'], runUrl());
  }
  const d = state.data;
  const today = todayYmd(now, d.cfg.dayStartHour ?? 3);
  const m = widgetModel({ tasks: d.tasks, cfg: d.cfg, month: d.month, today, area: areaFromParam(d.cfg, param) });

  const w = new ListWidget();
  const url = boardUrl(settings);
  if (url) w.url = url;
  w.refreshAfterDate = new Date(now.getTime() + REFRESH_MIN * 60000);

  if (family === 'accessoryInline') {
    text(w, inlineText(m), sans(12), Color.white());
    return w;
  }
  if (family === 'accessoryRectangular') {
    drawRectangular(w, m);
    return w;
  }
  if (family === 'accessoryCircular') {
    drawCircular(w, m);
    return w;
  }

  w.backgroundColor = COL.paper;
  if (family === 'small') {
    w.setPadding(14, 14, 12, 14);
    drawSmall(w, m, now);
  } else if (family === 'medium') {
    w.setPadding(14, 16, 12, 16);
    drawMedium(w, m, now, state);
  } else {
    w.setPadding(16, 16, 12, 16);
    drawLarge(w, m, now, state, family === 'extraLarge');
  }
  return w;
}

// ----- setup in the Scriptable app -----

async function ask(title, message, fields, okLabel = 'Save') {
  const a = new Alert();
  a.title = title;
  a.message = message;
  for (const f of fields) {
    if (f.secure) a.addSecureTextField(f.hint, f.value || '');
    else a.addTextField(f.hint, f.value || '');
  }
  a.addAction(okLabel);
  a.addCancelAction('Cancel');
  const i = await a.present();
  if (i !== 0) return null;
  return fields.map((_, n) => a.textFieldValue(n).trim());
}

async function tell(title, message) {
  const a = new Alert();
  a.title = title;
  a.message = message;
  a.addAction('OK');
  await a.present();
}

async function setTodoist() {
  const v = await ask('Todoist token', 'In Todoist, open Settings, Integrations, Developer. Copy the API token and paste it here.', [
    { hint: 'API token', secure: true },
  ]);
  if (v && v[0]) Keychain.set(KEY_TODOIST, v[0]);
}

async function setGithub(current) {
  const v = await ask('GitHub sync', 'The same user, private repo, and fine-grained token as in the board. The token needs Contents read access.', [
    { hint: 'GitHub user', value: current ? current.owner : '' },
    { hint: 'Private repo', value: current ? current.repo : '' },
    { hint: current ? 'Token (empty keeps the saved one)' : 'Token', secure: true },
  ]);
  if (!v || !v[0] || !v[1]) return;
  const token = v[2] || (current ? current.token : '');
  if (!token) return;
  Keychain.set(KEY_GITHUB, JSON.stringify({ owner: v[0], repo: v[1], token }));
}

async function check(settings) {
  const now = new Date();
  try {
    const d = await loadFresh(settings, now);
    FileManager.local().writeString(cachePath(), JSON.stringify(d));
    const lines = [];
    lines.push(settings.todoist ? `Todoist: ${d.tasks.length} tasks on the board, from ${d.projects} projects.` : 'Todoist: not set up.');
    lines.push(settings.github ? `GitHub: ${d.cfg.habits.filter((h) => !h.archived).length} habits.` : 'GitHub: not set up. The widget shows no habits.');
    await tell('Connected', lines.join('\n'));
  } catch (e) {
    await tell('Not connected', e.message);
  }
}

async function menu() {
  for (;;) {
    const settings = readSettings();
    const a = new Alert();
    a.title = 'Life Board widget';
    a.message = [
      `Todoist: ${settings.todoist ? 'token saved' : 'not set up'}`,
      `GitHub: ${settings.github ? `${settings.github.owner}/${settings.github.repo}` : 'not set up'}`,
    ].join('\n');
    const actions = [
      ['Todoist token', () => setTodoist()],
      ['GitHub sync', () => setGithub(settings.github)],
      ['Check the connection', () => check(settings)],
      ['Preview small', () => preview('small')],
      ['Preview medium', () => preview('medium')],
      ['Preview large', () => preview('large')],
    ];
    for (const [label] of actions) a.addAction(label);
    a.addDestructiveAction('Remove the tokens');
    a.addCancelAction('Close');
    const i = await a.presentSheet();
    if (i === -1) return;
    if (i === actions.length) {
      for (const k of [KEY_TODOIST, KEY_GITHUB]) if (Keychain.contains(k)) Keychain.remove(k);
      continue;
    }
    await actions[i][1]();
  }
}

async function preview(family) {
  const settings = readSettings();
  const now = new Date();
  const state = await loadData(settings, now);
  const w = buildWidget(family, state, settings, args.widgetParameter, now);
  if (family === 'small') await w.presentSmall();
  else if (family === 'medium') await w.presentMedium();
  else await w.presentLarge();
}

// ----- run -----

if (config.runsInWidget || config.runsInAccessoryWidget) {
  const settings = readSettings();
  const now = new Date();
  const state = settings.todoist || settings.github ? await loadData(settings, now) : { data: null, error: null };
  Script.setWidget(buildWidget(config.widgetFamily, state, settings, args.widgetParameter, now));
} else if (config.runsInApp) {
  await menu();
}
Script.complete();
