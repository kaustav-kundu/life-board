// The phone widget. It signs in with a widget key, not with Cloudflare Access,
// because a widget cannot show a sign-in page. The Access policy lets the path
// /api/widget through (Bypass). This file checks the key.
//
// A key is shown once. D1 keeps only its SHA-256 hash.

import { withArea } from '../../js/core.js';
import { widgetModel, areaFromParam } from '../../js/widget-model.js';
import { userDay } from './files.js';
import { ApiError, bytesToB64url, sha256Hex } from './http.js';
import { fromSource, taskSource } from './tasks.js';

const PREFIX = 'lbw_';

export async function createWidgetKey(db, email, label, now = Date.now()) {
  const key = PREFIX + bytesToB64url(crypto.getRandomValues(new Uint8Array(32)));
  const id = bytesToB64url(crypto.getRandomValues(new Uint8Array(6)));
  await db.prepare('INSERT INTO widget_keys (id, hash, email, label, created) VALUES (?, ?, ?, ?, ?)')
    .bind(id, await sha256Hex(key), email, String(label || 'Widget').slice(0, 40), now).run();
  return { id, key };
}

export async function listWidgetKeys(db, email) {
  const { results } = await db.prepare('SELECT id, label, created, used FROM widget_keys WHERE email = ? ORDER BY created').bind(email).all();
  return results;
}

export async function dropWidgetKey(db, email, id) {
  await db.prepare('DELETE FROM widget_keys WHERE email = ? AND id = ?').bind(email, id).run();
}

export async function widgetUser(db, request, now = Date.now()) {
  const m = /^Bearer\s+(\S+)$/.exec(request.headers.get('Authorization') || '');
  if (!m || !m[1].startsWith(PREFIX)) throw new ApiError(401, 'widget-key', 'The widget key is missing.');
  const hash = await sha256Hex(m[1]);
  const row = await db.prepare('SELECT id, email FROM widget_keys WHERE hash = ?').bind(hash).first();
  if (!row) throw new ApiError(401, 'widget-key', 'The widget key is not valid. Make a new one in Settings.');
  await db.prepare('UPDATE widget_keys SET used = ? WHERE id = ?').bind(now, row.id).run();
  return row.email;
}

// What the widget shows, computed here with the same code as the board.
export async function widgetData(env, email, area, deps = {}) {
  const now = deps.now ? new Date(deps.now) : new Date();
  const { cfg, today, month } = await userDay(env.DB, email, now);
  let tasks = [];
  let error = null;
  const source = await taskSource(env, email, cfg, deps);
  if (source) {
    try {
      const r = await fromSource(source, () => source.list());
      tasks = r.tasks.map((t) => withArea(t, cfg, r.lists)).filter(Boolean);
    } catch (err) {
      error = err.message;
    }
  }
  const model = widgetModel({ tasks, cfg, month, today, area: areaFromParam(cfg, area) });
  return { model, at: now.toISOString(), error, source: source ? source.label : null };
}
