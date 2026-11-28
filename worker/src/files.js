// The data files of each user, in D1. Same files and format as the GitHub repo:
//   config.json, habits/YYYY-MM.json
// Each file has a version. A write names the version it starts from (base).
// If another device wrote first, the write fails with 409. The board then pulls,
// merges, and writes again.

import { defaultConfig, monthOf, todayYmd } from '../../js/core.js';

export const FILE_PATH = /^(config\.json|habits\/\d{4}-(0[1-9]|1[0-2])\.json)$/;

export async function readFile(db, email, path) {
  const row = await db.prepare('SELECT body, version FROM files WHERE email = ? AND path = ?').bind(email, path).first();
  return row ? { data: JSON.parse(row.body), version: row.version } : null;
}

// Returns { ok: true, version } or { ok: false } when the base version is old.
export async function writeFile(db, email, path, data, base, now = Date.now()) {
  const body = JSON.stringify(data);
  if (base === null || base === undefined) {
    const r = await db.prepare(
      'INSERT INTO files (email, path, body, version, updated) VALUES (?, ?, ?, 1, ?) ON CONFLICT (email, path) DO NOTHING',
    ).bind(email, path, body, now).run();
    return r.meta.changes === 1 ? { ok: true, version: 1 } : { ok: false };
  }
  const r = await db.prepare(
    'UPDATE files SET body = ?, version = version + 1, updated = ? WHERE email = ? AND path = ? AND version = ?',
  ).bind(body, now, email, path, Number(base)).run();
  return r.meta.changes === 1 ? { ok: true, version: Number(base) + 1 } : { ok: false };
}

export async function listFiles(db, email) {
  const { results } = await db.prepare('SELECT path, version, backed_up FROM files WHERE email = ? ORDER BY path').bind(email).all();
  return results;
}

// The config of a user, the time zone, today, and the month file of today.
export async function userDay(db, email, now = new Date()) {
  const cfgFile = await readFile(db, email, 'config.json');
  const cfg = cfgFile ? cfgFile.data : defaultConfig(todayYmd(now, 3));
  const today = todayYmd(now, cfg.dayStartHour ?? 3, cfg.tz || null);
  const monthFile = await readFile(db, email, `habits/${monthOf(today)}.json`);
  return { cfg, today, month: monthFile ? monthFile.data : null };
}
