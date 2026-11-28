// The API of the board. Every route except /api/widget needs a signed-in user,
// and every query filters by that user's email. Other paths are the board's files.
//
// deps: { fetchFn, now } so that tests can replace the network and the clock.

import { userOf } from './auth.js';
import { backupUser } from './backup.js';
import { FILE_PATH, readFile, userDay, writeFile } from './files.js';
import { ApiError, json, readJson } from './http.js';
import { SECRET_NAMES, dropSecret, getSecret, putSecret, secretNames } from './secrets.js';
import { fromSource, taskSource } from './tasks.js';
import { createWidgetKey, dropWidgetKey, listWidgetKeys, widgetData, widgetUser } from './widget.js';
import { GitHubRemote } from '../../js/remote.js';
import { Todoist } from '../../js/todoist.js';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export async function handle(request, env, deps = {}) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
  try {
    return await route(request, url, env, deps);
  } catch (err) {
    if (err instanceof ApiError) return json({ error: err.code, message: err.message }, err.status);
    console.error(err);
    return json({ error: 'server', message: 'The server failed.' }, 500);
  }
}

// A write from another site must not use the user's sign-in cookie.
function checkWrite(request, url) {
  if (request.method === 'GET') return;
  const origin = request.headers.get('Origin');
  if (origin && origin !== url.origin) throw new ApiError(403, 'origin', 'Writes come only from the board.');
  const type = request.headers.get('Content-Type') || '';
  if (request.method !== 'DELETE' && !type.startsWith('application/json')) throw new ApiError(415, 'type', 'Send JSON.');
}

async function route(request, url, env, deps) {
  const now = deps.now ?? Date.now();
  const path = url.pathname.slice('/api/'.length);
  const method = request.method;

  if (path === 'widget' && method === 'GET') {
    const email = await widgetUser(env.DB, request, now);
    return json(await widgetData(env, email, url.searchParams.get('area'), deps));
  }

  const email = await userOf(request, env, deps);
  checkWrite(request, url);

  if (path === 'me' && method === 'GET') return json(await me(env, email, deps));

  // ----- files -----
  if (path.startsWith('files/')) {
    const file = path.slice('files/'.length);
    if (!FILE_PATH.test(file)) throw new ApiError(404, 'no-file', 'No such file.');
    if (method === 'GET') {
      const f = await readFile(env.DB, email, file);
      if (!f) return json({ error: 'no-file', message: 'No such file.' }, 404);
      const etag = `"v${f.version}"`;
      if (request.headers.get('If-None-Match') === etag) return new Response(null, { status: 304, headers: { ETag: etag } });
      return json(f, 200, { ETag: etag });
    }
    if (method === 'PUT') {
      const body = await readJson(request);
      if (!body || typeof body.data !== 'object' || body.data === null || Array.isArray(body.data)) {
        throw new ApiError(400, 'bad-file', 'The file must be a JSON object.');
      }
      const r = await writeFile(env.DB, email, file, body.data, body.base, now);
      if (!r.ok) return json({ error: 'conflict', message: 'Another device wrote first.' }, 409);
      return json({ version: r.version });
    }
  }

  // ----- secrets: accepted, never sent back -----
  if (path.startsWith('secrets/')) {
    const name = path.slice('secrets/'.length);
    if (!SECRET_NAMES.includes(name)) throw new ApiError(404, 'no-secret', 'No such setting.');
    if (method === 'DELETE') {
      await dropSecret(env, email, name);
      return json({ ok: true });
    }
    if (method === 'PUT') {
      const value = await checkSecret(name, await readJson(request, 4096), deps);
      await putSecret(env, email, name, value, now);
      return json({ ok: true });
    }
  }

  // ----- tasks -----
  if (path === 'tasks' || path.startsWith('tasks/')) {
    const { cfg } = await userDay(env.DB, email, new Date(now));
    const source = await taskSource(env, email, cfg, deps);
    if (!source) return json({ source: null, lists: [], tasks: [] });
    if (path === 'tasks' && method === 'GET') {
      const r = await fromSource(source, () => source.list());
      return json({ source: { name: source.name, label: source.label }, ...r });
    }
    if (path === 'tasks' && method === 'POST') {
      const body = await readJson(request, 4096);
      const text = String(body.text || '').trim();
      if (!text) throw new ApiError(400, 'no-text', 'The task has no text.');
      await fromSource(source, () => source.add(text.slice(0, 500)));
      return json({ ok: true });
    }
    const m = /^tasks\/([^/]+)\/(close|reopen|due)$/.exec(path);
    if (m && method === 'POST') {
      const id = decodeURIComponent(m[1]);
      if (m[2] === 'due') {
        const body = await readJson(request, 1024);
        if (!DATE.test(String(body.date))) throw new ApiError(400, 'bad-date', 'The date must be YYYY-MM-DD.');
        await fromSource(source, () => source.setDue(id, body.date));
      } else {
        await fromSource(source, () => source[m[2]](id));
      }
      return json({ ok: true });
    }
  }

  // ----- backup -----
  if (path === 'backup' && method === 'POST') return json(await backupUser(env, email, deps));

  // ----- widget keys -----
  if (path === 'widget-keys' && method === 'POST') {
    const body = await readJson(request, 1024);
    return json(await createWidgetKey(env.DB, email, body.label, now));
  }
  const wk = /^widget-keys\/([\w-]+)$/.exec(path);
  if (wk && method === 'DELETE') {
    await dropWidgetKey(env.DB, email, wk[1]);
    return json({ ok: true });
  }

  throw new ApiError(404, 'no-route', 'No such API route.');
}

// Check a token before it is saved, so that a wrong token shows at once.
async function checkSecret(name, body, deps) {
  const fetchFn = deps.fetchFn || fetch;
  const str = (v) => String(v || '').trim();
  if (name === 'todoist') {
    const token = str(body.token);
    if (!token) throw new ApiError(400, 'no-token', 'Type the token.');
    try {
      await new Todoist({ token, fetchFn }).listProjects();
    } catch (err) {
      throw new ApiError(400, 'bad-token', err.status === 401 || err.status === 403 ? 'Todoist refused this token.' : 'Todoist did not answer. Try again.');
    }
    return { token };
  }
  const value = { owner: str(body.owner), repo: str(body.repo), token: str(body.token) };
  if (!value.owner || !value.repo || !value.token) throw new ApiError(400, 'no-token', 'Type the user, the repo, and the token.');
  const r = await new GitHubRemote({ ...value, fetchFn }).get('config.json', null).catch((err) => ({ status: err.status || 0 }));
  if (r.status !== 200 && r.status !== 404) {
    throw new ApiError(400, 'bad-token', r.status === 401 || r.status === 403 ? 'GitHub refused this token.' : 'GitHub did not find the repo with this token.');
  }
  return value;
}

async function me(env, email, deps) {
  const names = await secretNames(env, email);
  let backup = null;
  if (names.includes('github')) {
    const gh = await getSecret(env, email, 'github');
    const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM files WHERE email = ? AND backed_up < version').bind(email).first();
    backup = { owner: gh.owner, repo: gh.repo, waiting: row ? row.n : 0 };
  }
  const { cfg } = await userDay(env.DB, email);
  const source = await taskSource(env, email, cfg, deps);
  return {
    email,
    source: source ? { name: source.name, label: source.label } : null,
    secrets: names,
    backup,
    widgetKeys: await listWidgetKeys(env.DB, email),
  };
}

