// The Todoist task source. The Worker calls Todoist with the user's token.
// The demo page uses DemoTasks, which has the same methods.
// Todoist API v1: https://developer.todoist.com/api/v1/

import { addDays, splitDue, withArea } from './core.js';

const TODOIST = 'https://api.todoist.com/api/v1';

export class TodoistError extends Error {
  constructor(status, what) {
    super(`Todoist: ${what} failed with HTTP ${status}`);
    this.status = status;
  }
}

export class Todoist {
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

// Convert a Todoist task to the shape that every task source gives.
// Returns null for a task to skip. tz: the user's time zone, for tasks with a time.
export function todoistTask(raw, { flip = false, tz = null } = {}) {
  if (raw.checked || raw.is_deleted) return null;
  if (raw.responsible_uid && raw.user_id && raw.responsible_uid !== raw.user_id) return null;
  const due = raw.due || {};
  const when = splitDue(due.datetime || due.date || null, tz);
  const level = Number(raw.priority) || 1;
  return {
    id: String(raw.id),
    title: raw.content || '',
    listId: raw.project_id ? String(raw.project_id) : null,
    // The API stores 4 for the top level, which the app shows as P1.
    pri: flip ? level : 5 - level,
    due: when.date,
    time: when.time,
    deadline: raw.deadline && raw.deadline.date ? raw.deadline.date.slice(0, 10) : null,
    recurring: !!due.is_recurring,
    addedAt: raw.added_at || raw.created_at || '',
    url: `https://app.todoist.com/app/task/${encodeURIComponent(raw.id)}`,
  };
}

export const todoistList = (p) => ({ id: String(p.id), name: p.name || '' });

// The Todoist task as the board uses it: the common shape plus the area.
export function normalizeTask(raw, cfg, projects) {
  return withArea(todoistTask(raw, { flip: cfg.flipPriority }), cfg, projects.map(todoistList));
}

// Sample tasks for the demo page (?demo). Same methods as Todoist. Nothing leaves the browser.
export class DemoTasks {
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
