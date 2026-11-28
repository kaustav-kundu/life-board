// Task sources. Each source gives the same shape:
//   list()  -> { lists: [{ id, name }], tasks: [{ id, title, listId, pri, due, time, deadline, recurring, addedAt, url }] }
//   close(id), reopen(id), add(text), setDue(id, date)
// The board gives each task its area from the list (see withArea in js/core.js).
//
// Sources now: Todoist (the user's token), and the demo source (only with DEMO_TASKS=1, for wrangler dev).
// To add a source: write one more object with these methods, and pick it in taskSource().

import { todayYmd } from '../../js/core.js';
import { DemoTasks, Todoist, TodoistError, todoistList, todoistTask } from '../../js/todoist.js';
import { ApiError } from './http.js';
import { getSecret } from './secrets.js';

function todoistSource(api, cfg) {
  const opts = { flip: !!cfg.flipPriority, tz: cfg.tz || null };
  return {
    name: 'todoist',
    label: 'Todoist',
    async list() {
      const [raw, projects] = await Promise.all([api.listTasks(), api.listProjects()]);
      return { lists: projects.map(todoistList), tasks: raw.map((r) => todoistTask(r, opts)).filter(Boolean) };
    },
    close: (id) => api.close(id),
    reopen: (id) => api.reopen(id),
    add: (text) => api.quickAdd(text),
    setDue: (id, date) => api.setDue(id, date),
  };
}

const demos = new Map(); // email -> DemoTasks. Lives as long as the Worker instance.

export async function taskSource(env, email, cfg, deps = {}) {
  if (env.DEMO_TASKS === '1') {
    if (!demos.has(email)) demos.set(email, new DemoTasks(todayYmd(new Date(), 3, cfg.tz || null)));
    return { ...todoistSource(demos.get(email), cfg), name: 'demo', label: 'Demo tasks' };
  }
  const secret = await getSecret(env, email, 'todoist');
  if (!secret || !secret.token) return null;
  return todoistSource(new Todoist({ token: secret.token, fetchFn: deps.fetchFn || fetch }), cfg);
}

// Run a call to the source. Its errors become one API error that the board can show.
export async function fromSource(source, fn) {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof TodoistError && (err.status === 401 || err.status === 403)) {
      throw new ApiError(502, 'source-auth', `${source.label} refused the token. Save a new token in Settings.`);
    }
    if (err instanceof TodoistError) throw new ApiError(502, 'source-error', `${source.label} answered with HTTP ${err.status}.`);
    throw new ApiError(502, 'source-down', `${source.label} did not answer.`);
  }
}
