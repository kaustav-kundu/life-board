// Backup to GitHub. Each night, and on "Back up now", the Worker writes each
// changed file of a user to that user's own private repo. The repo then keeps the
// full history. Settings for each user: the secret 'github' = { owner, repo, token }.

import { GitHubRemote } from '../../js/remote.js';
import { getSecret } from './secrets.js';

// Returns { written, files, error }. error is a short text, or null.
export async function backupUser(env, email, deps = {}) {
  const gh = await getSecret(env, email, 'github');
  if (!gh || !gh.owner || !gh.repo || !gh.token) return { written: 0, files: 0, error: 'No backup repo is set.' };
  const remote = new GitHubRemote({ ...gh, fetchFn: deps.fetchFn || fetch });
  const { results } = await env.DB.prepare(
    'SELECT path, body, version FROM files WHERE email = ? AND backed_up < version ORDER BY path',
  ).bind(email).all();
  let written = 0;
  try {
    for (const row of results) {
      const data = JSON.parse(row.body);
      let done = false;
      for (let attempt = 0; attempt < 3 && !done; attempt += 1) {
        const cur = await remote.get(row.path, null);
        const sha = cur.status === 200 ? cur.version : null;
        done = (await remote.put(row.path, data, sha, `Backup ${row.path}`)).ok;
      }
      if (!done) throw new Error(`GitHub kept changing ${row.path}.`);
      await env.DB.prepare('UPDATE files SET backed_up = ? WHERE email = ? AND path = ?').bind(row.version, email, row.path).run();
      written += 1;
    }
  } catch (err) {
    const why = err.status === 401 || err.status === 403 ? 'GitHub refused the token.'
      : err.status === 404 ? 'GitHub did not find the repo, or the token cannot write to it.'
        : err.message;
    return { written, files: results.length, error: why };
  }
  return { written, files: results.length, error: null };
}

// The nightly run, for every user with a backup repo.
export async function runBackups(env, deps = {}) {
  const { results } = await env.DB.prepare("SELECT email FROM secrets WHERE name = 'github'").all();
  const out = {};
  for (const { email } of results) out[email] = await backupUser(env, email, deps);
  return out;
}
