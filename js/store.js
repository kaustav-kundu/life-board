// Habit data, notes, daily picks, and config.
// Each device keeps a full local copy and works offline.
// If a GitHub repo is set, the store merges with JSON files in that repo.
//
// Files in the repo:
//   config.json          habits, areas, board settings
//   habits/YYYY-MM.json  one file for each month: check marks, notes, picks

import { defaultConfig, emptyMonth, mergeConfig, mergeMonth, monthOf, todayYmd } from './core.js';

const GITHUB = 'https://api.github.com';

export function b64encode(text) {
  let bin = '';
  for (const byte of new TextEncoder().encode(text)) bin += String.fromCharCode(byte);
  return btoa(bin);
}

export function b64decode(b64) {
  const bin = atob(String(b64).replace(/\s/g, ''));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

class HttpError extends Error {
  constructor(status, what) {
    super(`${what} failed with HTTP ${status}`);
    this.status = status;
  }
}

const clone = (x) => JSON.parse(JSON.stringify(x));

export class Store {
  constructor({ storage, fetchFn, ns = 'lb', onChange = () => {}, onStatus = () => {}, now = () => Date.now(), pushDelay = 2500 }) {
    this.storage = storage;
    this.fetchFn = fetchFn;
    this.ns = ns;
    this.onChange = onChange;
    this.onStatus = onStatus;
    this.now = now;
    this.pushDelay = pushDelay;
    this.mem = new Map();
    this.queue = Promise.resolve();
    this.timer = null;
    this.status = 'local';
    this.statusText = '';
    this.lastSync = 0;
  }

  // ---------- local files ----------

  _key(path) {
    return `${this.ns}:file:${path}`;
  }

  _rec(path) {
    if (this.mem.has(path)) return this.mem.get(path);
    let rec = null;
    try {
      rec = JSON.parse(this.storage.getItem(this._key(path)));
    } catch {
      rec = null;
    }
    this.mem.set(path, rec);
    return rec;
  }

  _put(path, rec) {
    this.mem.set(path, rec);
    this.storage.setItem(this._key(path), JSON.stringify(rec));
    const paths = this._paths();
    if (!paths.includes(path)) {
      paths.push(path);
      this.storage.setItem(`${this.ns}:paths`, JSON.stringify(paths));
    }
  }

  _paths() {
    try {
      return JSON.parse(this.storage.getItem(`${this.ns}:paths`)) || [];
    } catch {
      return [];
    }
  }

  // Another tab changed the storage. Read it again on the next access.
  dropCache() {
    this.mem.clear();
  }

  _today() {
    const rec = this._rec('config.json');
    const hour = rec && rec.data ? rec.data.dayStartHour ?? 3 : 3;
    return todayYmd(new Date(this.now()), hour);
  }

  _empty(path) {
    return path === 'config.json' ? defaultConfig(this._today()) : emptyMonth();
  }

  _read(path) {
    const rec = this._rec(path);
    return rec && rec.data ? rec.data : this._empty(path);
  }

  _write(path, data) {
    const rec = this._rec(path) || {};
    this._put(path, { ...rec, data, dirty: true, rev: (rec.rev || 0) + 1 });
    if (this.connected() && this.pushDelay >= 0) {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.sync(), this.pushDelay);
    }
  }

  // ---------- config ----------

  config() {
    return this._read('config.json');
  }

  // Save the default config on the first run, so that all devices share one copy.
  // Its time stamp is 0, so a config in the repo always wins.
  ensureConfig() {
    const rec = this._rec('config.json');
    if (!rec || !rec.data) this._put('config.json', { data: this._empty('config.json'), dirty: true, rev: 1 });
  }

  // Change the config with a function. Example: setConfig((c) => { c.nowLimit = 5; })
  setConfig(change) {
    const cfg = clone(this.config());
    change(cfg);
    cfg.u = this.now();
    this._write('config.json', cfg);
  }

  // ---------- days ----------

  static monthPath(date) {
    return `habits/${monthOf(date)}.json`;
  }

  day(date) {
    return this._read(Store.monthPath(date)).days[date] || {};
  }

  // The saved mark { v, u } of a habit on a day, or undefined.
  mark(habitId, date) {
    return (this.day(date).h || {})[habitId];
  }

  isDone(habitId, date) {
    const mark = this.mark(habitId, date);
    return !!(mark && mark.v);
  }

  _setDay(date, change) {
    const path = Store.monthPath(date);
    const data = clone(this._read(path));
    const day = data.days[date] || (data.days[date] = {});
    change(day);
    this._write(path, data);
  }

  setHabit(date, habitId, done) {
    this._setDay(date, (day) => {
      day.h = day.h || {};
      day.h[habitId] = { v: done ? 1 : 0, u: this.now() };
    });
  }

  setNote(date, text) {
    this._setDay(date, (day) => {
      day.note = { t: text, u: this.now() };
    });
  }

  picks(date) {
    const p = this.day(date).picks;
    return p && Array.isArray(p.v) ? p.v : [];
  }

  setPicks(date, ids) {
    this._setDay(date, (day) => {
      day.picks = { v: ids, u: this.now() };
    });
  }

  exportAll() {
    const files = {};
    for (const path of this._paths()) files[path] = this._read(path);
    if (!files['config.json']) files['config.json'] = this.config();
    return files;
  }

  // ---------- GitHub sync ----------

  syncSettings() {
    try {
      return JSON.parse(this.storage.getItem(`${this.ns}:sync`)) || {};
    } catch {
      return {};
    }
  }

  setSyncSettings(settings) {
    if (settings) this.storage.setItem(`${this.ns}:sync`, JSON.stringify(settings));
    else this.storage.removeItem(`${this.ns}:sync`);
    // Forget the remote versions. The next sync reads each file again.
    for (const path of this._paths()) {
      const rec = this._rec(path);
      if (rec) this._put(path, { ...rec, sha: null, etag: null, dirty: !!rec.data });
    }
    this._setStatus(this.connected() ? 'syncing' : 'local', '');
  }

  connected() {
    const s = this.syncSettings();
    return !!(s.owner && s.repo && s.token);
  }

  _setStatus(status, text = '') {
    this.status = status;
    this.statusText = text;
    this.onStatus(status, text);
  }

  // Merge local files with the repo. Returns a promise that never rejects.
  sync(extraPaths = []) {
    if (!this.connected()) {
      this._setStatus('local');
      return Promise.resolve(false);
    }
    this.queue = this.queue.then(() => this._syncAll(extraPaths));
    return this.queue;
  }

  async _syncAll(extraPaths) {
    this._setStatus('syncing');
    const paths = new Set(['config.json', Store.monthPath(this._today()), ...extraPaths]);
    for (const path of this._paths()) {
      const rec = this._rec(path);
      if (rec && rec.dirty) paths.add(path);
    }
    let localChanged = false;
    try {
      for (const path of paths) {
        if (await this._syncFile(path)) localChanged = true;
      }
      this.lastSync = this.now();
      this._setStatus('ok');
    } catch (err) {
      if (err instanceof HttpError && (err.status === 401 || err.status === 403)) {
        this._setStatus('auth', 'GitHub refused the token.');
      } else if (err instanceof HttpError && err.status === 404) {
        this._setStatus('error', 'GitHub did not find the repo, or the token cannot write to it.');
      } else if (err instanceof HttpError) {
        this._setStatus('error', err.message);
      } else {
        this._setStatus('offline', 'No connection. Changes stay on this device until the next sync.');
      }
    }
    if (localChanged) this.onChange('remote');
    return localChanged;
  }

  _headers() {
    return {
      Authorization: `Bearer ${this.syncSettings().token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    };
  }

  _url(path) {
    const s = this.syncSettings();
    const branch = s.branch ? `?ref=${encodeURIComponent(s.branch)}` : '';
    return `${GITHUB}/repos/${encodeURIComponent(s.owner)}/${encodeURIComponent(s.repo)}/contents/${path}${branch}`;
  }

  // Pull, merge, and push one file. Returns true if the local copy changed.
  async _syncFile(path) {
    let localChanged = false;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      if (await this._pull(path)) localChanged = true;
      const rec = this._rec(path);
      if (!rec || !rec.dirty) return localChanged;
      if (await this._push(path)) return localChanged;
      // The repo changed between the pull and the push. Pull again.
    }
    throw new HttpError(409, `Sync of ${path}`);
  }

  async _pull(path) {
    const before = this._rec(path) || {};
    const headers = this._headers();
    if (before.etag) headers['If-None-Match'] = before.etag;
    const res = await this.fetchFn(this._url(path), { headers, cache: 'no-store' });
    if (res.status === 304) return false;
    if (res.status === 404) {
      // The file is not in the repo yet. Push the local copy, if there is one.
      const rec = this._rec(path);
      if (rec && rec.data) this._put(path, { ...rec, sha: null, etag: null, dirty: true });
      return false;
    }
    if (!res.ok) throw new HttpError(res.status, `Read of ${path}`);
    const body = await res.json();
    const remote = JSON.parse(b64decode(body.content));
    const rec = this._rec(path) || {};
    const local = rec.data || this._empty(path);
    const m = path === 'config.json' ? mergeConfig(local, remote) : mergeMonth(local, remote);
    this._put(path, {
      data: m.data,
      sha: body.sha,
      etag: res.headers.get('etag'),
      dirty: m.remoteStale,
      rev: (rec.rev || 0) + (m.localStale ? 1 : 0),
    });
    return m.localStale;
  }

  // Returns true if the push worked, false on a version conflict.
  async _push(path) {
    const rec = this._rec(path);
    const rev = rec.rev || 0;
    const body = {
      message: `Update ${path}`,
      content: b64encode(`${JSON.stringify(rec.data, null, 1)}\n`),
    };
    if (rec.sha) body.sha = rec.sha;
    const branch = this.syncSettings().branch;
    if (branch) body.branch = branch;
    const res = await this.fetchFn(this._url(path).split('?')[0], {
      method: 'PUT',
      headers: { ...this._headers(), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (res.status === 409 || res.status === 422) return false;
    if (!res.ok) throw new HttpError(res.status, `Write of ${path}`);
    const out = await res.json();
    const cur = this._rec(path);
    // If the user changed the file during the push, it stays dirty.
    this._put(path, { ...cur, sha: out.content.sha, etag: null, dirty: (cur.rev || 0) !== rev });
    return true;
  }
}
