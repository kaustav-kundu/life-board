#!/usr/bin/env node
// Move the data files of a GitHub data repo into D1, for one user.
//
// Use:
//   node tools/data-to-sql.mjs --email <your login email> --dir <data repo folder> > data.sql
//   npx wrangler d1 execute life-board --remote --file data.sql
//
// It reads config.json and habits/YYYY-MM.json. Each file gets version 1.
// The files are already in the repo, so they count as backed up.
// A file that is already in D1 for this user is replaced.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const q = (s) => `'${String(s).replace(/'/g, "''")}'`;

export function dataToSql(email, dir, now = Date.now()) {
  const files = [];
  if (fs.existsSync(path.join(dir, 'config.json'))) files.push('config.json');
  const hdir = path.join(dir, 'habits');
  if (fs.existsSync(hdir)) {
    for (const f of fs.readdirSync(hdir).sort()) if (/^\d{4}-\d{2}\.json$/.test(f)) files.push(`habits/${f}`);
  }
  const user = email.trim().toLowerCase();
  const lines = files.map((p) => {
    const body = JSON.stringify(JSON.parse(fs.readFileSync(path.join(dir, p), 'utf8')));
    return `INSERT OR REPLACE INTO files (email, path, body, version, updated, backed_up) VALUES (${q(user)}, ${q(p)}, ${q(body)}, 1, ${now}, 1);`;
  });
  return { sql: `${lines.join('\n')}\n`, files };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const argv = process.argv.slice(2);
  const arg = (name) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : null;
  };
  const email = arg('email');
  const dir = arg('dir');
  if (!email || !dir) {
    console.error('Use: node tools/data-to-sql.mjs --email <email> --dir <data repo folder> > data.sql');
    process.exit(2);
  }
  const { sql, files } = dataToSql(email, dir);
  process.stdout.write(sql);
  console.error(`${files.length} files.`);
}
