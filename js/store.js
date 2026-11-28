// Habit data, notes, daily picks, and config.
// Each device keeps a full local copy and works offline.
// With a remote (see remote.js), the store merges the local files with the remote files.
//
// Files:
//   config.json          habits, areas, board settings
//   habits/YYYY-MM.json  one file for each month: check marks, notes, picks

import { defaultConfig, emptyMonth, mergeConfig, mergeMonth, monthOf, todayYmd } from './core.js';
import { HttpError } from './remote.js';

const clone = (x) => JSON.parse(JSON.stringify(x));

export class Store {
  constructor({ storage, remote = null, ns = 'lb', onChange = () => {}, onStatus = () => {}, now = () => Date.now(), pushDelay = 2500 }) {
    this.storage = storage;
    this.remote = remote;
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

    // ---------- sync ----------

  connected() {
    return !!this.remote;
  }

  // Use a new remote. kind names it, for example 'worker'. A new kind forgets the
  // remote versions, so the next sync reads each file again.
  setRemote(remote, kind = null) {
    this.remote = remote;
    const key = `${this.ns}:remote`;
    if (kind && this.storage.getItem(key) !== kind) {
      for (const path of this._paths()) {
        const rec = this._rec(path);
        if (rec) this._put(path, { data: rec.data, rev: rec.rev, version: null, etag: null, dirty: !!rec.data });
      }
      this.storage.setItem(key, kind);
    }
    this._setStatus(remote ? 'syncing' : 'local', '');
  }

  // Remove every local file. Use it when a different person signs in on this device.
  clearLocal() {
    for (const path of this._paths()) this.storage.removeItem(this._key(path));
    this.storage.removeItem(`${this.ns}:paths`);
    this.storage.removeItem(`${this.ns}:remote`);
    this.mem.clear();
  }

  _setStatus(status, text = '') {
    this.status = status;
    this.statusText = text;
    this.onStatus(status, text);
  }

  // Merge local files with the remote. Returns a promise that never rejects.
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
        this._setStatus('auth', this.remote.authText);
      } else if (err instanceof HttpError) {
        this._setStatus('error', err.message);
      } else {
        this._setStatus('offline', 'No connection. Changes stay on this device until the next sync.');
      }
    }
    if (localChanged) this.onChange('remote');
    return localChanged;
  }

  // Pull, merge, and push one file. Returns true if the local copy changed.
  async _syncFile(path) {
    let localChanged = false;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      if (await this._pull(path)) localChanged = true;
      const rec = this._rec(path);
      if (!rec || !rec.dirty) return localChanged;
      if (await this._push(path)) return localChanged;
      // The remote changed between the pull and the push. Pull again.
    }
    throw new HttpError(409, `Sync of ${path}`);
  }

  async _pull(path) {
    const before = this._rec(path) || {};
    const r = await this.remote.get(path, before.etag || null);
    if (r.status === 304) return false;
    if (r.status === 404) {
      // The remote has no copy yet. Push the local copy, if there is one.
      const rec = this._rec(path);
      if (rec && rec.data) this._put(path, { ...rec, version: null, etag: null, dirty: true });
      return false;
    }
    const rec = this._rec(path) || {};
    const local = rec.data || this._empty(path);
    const m = path === 'config.json' ? mergeConfig(local, r.data) : mergeMonth(local, r.data);
    this._put(path, {
      data: m.data,
      version: r.version,
      etag: r.etag || null,
      dirty: m.remoteStale,
      rev: (rec.rev || 0) + (m.localStale ? 1 : 0),
    });
    return m.localStale;
  }

  // Returns true if the push worked, false if the remote changed first.
  async _push(path) {
    const rec = this._rec(path);
    const rev = rec.rev || 0;
    const r = await this.remote.put(path, rec.data, rec.version || null);
    if (!r.ok) return false;
    const cur = this._rec(path);
    // If the user changed the file during the push, it stays dirty.
    this._put(path, { ...cur, version: r.version, etag: null, dirty: (cur.rev || 0) !== rev });
    return true;
  }
}
