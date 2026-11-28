// Remote copies of the data files. The store syncs with one of them.
//
// Each remote has the same methods:
//   get(path, etag)            -> { status: 304 } | { status: 404 } | { status: 200, data, version, etag }
//   put(path, data, version)   -> { ok: true, version } | { ok: false }   (false = the remote changed)
// Other HTTP answers throw HttpError. A network failure throws the fetch error.
//
// WorkerRemote: the board's own Worker (/api/files). The board uses this one.
// GitHubRemote: a GitHub repo (contents API). The Worker uses it for the nightly backup.

export class HttpError extends Error {
  constructor(status, what) {
    super(`${what} failed with HTTP ${status}`);
    this.status = status;
  }
}

export function b64encode(text) {
  let bin = '';
  for (const byte of new TextEncoder().encode(text)) bin += String.fromCharCode(byte);
  return btoa(bin);
}

export function b64decode(b64) {
  const bin = atob(String(b64).replace(/\s/g, ''));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

// The text of a data file, as it is in the repo.
export const fileText = (data) => `${JSON.stringify(data, null, 1)}\n`;

export class WorkerRemote {
  constructor({ fetchFn, base = '' }) {
    this.fetchFn = fetchFn;
    this.base = base;
    this.authText = 'Sign in again to sync.';
  }

  async _fetch(path, opts) {
    // A Cloudflare Access session that ended answers with a redirect to the sign-in page.
    const res = await this.fetchFn(`${this.base}/api/files/${path}`, { ...opts, cache: 'no-store', credentials: 'same-origin', redirect: 'manual' });
    if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400 && res.status !== 304)) throw new HttpError(401, `Sync of ${path}`);
    return res;
  }

  async get(path, etag) {
    const res = await this._fetch(path, { headers: etag ? { 'If-None-Match': etag } : {} });
    if (res.status === 304 || res.status === 404) return { status: res.status };
    if (!res.ok) throw new HttpError(res.status, `Read of ${path}`);
    const body = await res.json();
    return { status: 200, data: body.data, version: body.version, etag: res.headers.get('etag') };
  }

  async put(path, data, version) {
    const res = await this._fetch(path, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data, base: version ?? null }),
    });
    if (res.status === 409) return { ok: false };
    if (!res.ok) throw new HttpError(res.status, `Write of ${path}`);
    const body = await res.json();
    return { ok: true, version: body.version };
  }
}

export class GitHubRemote {
  constructor({ owner, repo, token, branch = null, fetchFn }) {
    Object.assign(this, { owner, repo, token, branch, fetchFn });
    this.authText = 'GitHub refused the token.';
  }

  _url(path) {
    return `https://api.github.com/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}/contents/${path}`;
  }

  _headers() {
    return {
      Authorization: `Bearer ${this.token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'life-board',
    };
  }

  async get(path, etag) {
    const headers = this._headers();
    if (etag) headers['If-None-Match'] = etag;
    const ref = this.branch ? `?ref=${encodeURIComponent(this.branch)}` : '';
    const res = await this.fetchFn(this._url(path) + ref, { headers, cache: 'no-store' });
    if (res.status === 304 || res.status === 404) return { status: res.status };
    if (!res.ok) throw new HttpError(res.status, `Read of ${path}`);
    const body = await res.json();
    return { status: 200, data: JSON.parse(b64decode(body.content)), version: body.sha, etag: res.headers.get('etag') };
  }

  async put(path, data, version, message = `Update ${path}`) {
    const body = { message, content: b64encode(fileText(data)) };
    if (version) body.sha = version;
    if (this.branch) body.branch = this.branch;
    const res = await this.fetchFn(this._url(path), {
      method: 'PUT',
      headers: { ...this._headers(), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (res.status === 409 || res.status === 422) return { ok: false };
    if (!res.ok) throw new HttpError(res.status, `Write of ${path}`);
    const out = await res.json();
    return { ok: true, version: out.content.sha };
  }
}
