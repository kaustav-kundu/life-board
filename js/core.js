// Pure logic for the board. No DOM, no network, no storage.
// Dates are local calendar dates in the form 'YYYY-MM-DD'.

export const DAY_MS = 86400000;

// ---------- dates ----------

export function ymd(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function parseYmd(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function addDays(s, n) {
  const d = parseYmd(s);
  d.setDate(d.getDate() + n);
  return ymd(d);
}

// Number of days from a to b. Positive if b is later.
export function daysBetween(a, b) {
  return Math.round((parseYmd(b) - parseYmd(a)) / DAY_MS);
}

// The calendar date of a moment in a time zone such as 'Europe/Berlin'.
// No zone, or a zone this runtime does not know: the local zone of the runtime.
export function ymdIn(date, tz) {
  if (!tz) return ymd(date);
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
  } catch {
    return ymd(date);
  }
}

// The board's "today". A day starts at startHour, so 1 am still counts as yesterday.
// The server gives tz, because its own clock is in UTC.
export function todayYmd(now = new Date(), startHour = 0, tz = null) {
  return ymdIn(new Date(now.getTime() - startHour * 3600000), tz);
}

export function monthOf(s) {
  return s.slice(0, 7);
}

// Convert a Todoist due value to a local date and an optional time.
// Forms: 'YYYY-MM-DD', 'YYYY-MM-DDTHH:MM:SS' (floating), 'YYYY-MM-DDTHH:MM:SSZ' (UTC).
export function splitDue(value, tz = null) {
  if (!value) return { date: null, time: null };
  if (value.length <= 10) return { date: value, time: null };
  if (value.endsWith('Z')) {
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return { date: value.slice(0, 10), time: null };
    return { date: ymdIn(d, tz), time: hhmmIn(d, tz) };
  }
  return { date: value.slice(0, 10), time: value.slice(11, 16) || null };
}

function hhmmIn(d, tz) {
  if (tz) {
    try {
      return new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
    } catch {
      // Fall through to the local zone.
    }
  }
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

// ---------- priority ----------

// The date that drives urgency: the earlier of the due date and the deadline.
export function taskDate(task) {
  if (task.due && task.deadline) return task.due < task.deadline ? task.due : task.deadline;
  return task.due || task.deadline || null;
}

// Effective priority. Levels are 1 (do it) to 4 (can wait), as in the Todoist app.
// The date raises the level: 7 days left = 1 level, 2 days left = 2 levels,
// today or late = level 1.
export function effective(task, today) {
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
export function compareTasks(a, b, today) {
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
export function rankArea(tasks, area, today, picks = [], limit = 3) {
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
export function quadrant(task, today) {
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

export function shortDate(s) {
  const d = parseYmd(s);
  return `${MONTHS[d.getMonth()]} ${d.getDate()}`;
}

export function dueLabel(task, today) {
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
export function rescheduleDate(kind, today) {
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
export function defaultConfig(today) {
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

// First guess for a task list (a Todoist project) that has no area yet.
export function guessArea(listName) {
  return /\b(work|job|office|research|career)\b/i.test(listName || '') ? 'work' : 'home';
}

// Give a task from any task source its area. Returns null for a task in a hidden list.
// A task has: id, title, listId, pri, due, time, deadline, recurring, addedAt, url.
export function withArea(task, cfg, lists) {
  if (!task) return null;
  const list = lists.find((l) => l.id === task.listId);
  const area = (cfg.projectArea || {})[task.listId] || guessArea(list && list.name);
  if (area === 'hide') return null;
  return { ...task, area, project: list ? list.name : '', projectId: task.listId };
}

// State of one habit on one day:
//   future  after today
//   na      before the habit started
//   on/off  from the mark
//   nodata  no mark, before the first day of use (old history with gaps)
export function dayState(habit, mark, date, today, started) {
  if (date > today) return 'future';
  if (habit.since && date < habit.since) return 'na';
  if (mark) return mark.v ? 'on' : 'off';
  return started && date < started ? 'nodata' : 'off';
}

export function habitsOn(cfg, date) {
  return cfg.habits.filter((h) => !h.archived && (!h.since || h.since <= date));
}

export function slug(name, taken = []) {
  const base = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'habit';
  let id = base;
  let n = 2;
  while (taken.includes(id)) id = `${base}-${n++}`;
  return id;
}

// Count of done days and of days that count, from `from` to `to` (both included).
// Only the states 'on' and 'off' count. stateOf(date) gives the state of a day.
export function habitStats(stateOf, from, to) {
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
export function streak(stateOf, today) {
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
export function brief(x) {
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

export function emptyMonth() {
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
export function mergeMonth(local, remote) {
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

export function mergeConfig(local, remote) {
  const r = lww(local, remote);
  return { data: r.rec, remoteStale: r.side === 'local', localStale: r.side === 'remote' };
}
