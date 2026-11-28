#!/usr/bin/env node
// Import old habit marks from Obsidian daily notes into the data repo files.
//
// Use:
//   node tools/import-obsidian.mjs --notes <folder of YYYY-MM-DD.md> --out <data repo folder> \
//        --map "Walk=walk,Read=read" [--write]
//
// Rules:
//   1. A note counts only if at least 1 mapped field is true. Other notes give no record.
//   2. In a note that counts: true = done. A field that is blank or false = not done.
//   3. A field that is not in the note gives no record for that habit.
//   4. A mark that is already in the data repo stays as it is.
// Without --write the tool prints the summary and changes nothing.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function parseFrontmatter(text) {
  if (!text.startsWith('---')) return null;
  const end = text.indexOf('\n---', 3);
  if (end < 0) return null;
  const out = {};
  for (const line of text.slice(3, end).split('\n')) {
    const m = /^([A-Za-z][\w -]*):\s*(.*)$/.exec(line);
    if (m) out[m[1].trim()] = m[2].trim();
  }
  return out;
}

// Returns { habitId: 1 | 0 } for one note, or null if the note does not count.
export function marksFromNote(fields, map) {
  if (!fields) return null;
  const marks = {};
  let anyTrue = false;
  for (const [field, id] of Object.entries(map)) {
    if (!(field in fields)) continue;
    const done = fields[field].toLowerCase() === 'true';
    marks[id] = done ? 1 : 0;
    if (done) anyTrue = true;
  }
  return anyTrue ? marks : null;
}

export function findNotes(dir) {
  const found = new Map();
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/^\d{4}-\d{2}-\d{2}\.md$/.test(entry.name)) found.set(entry.name.slice(0, 10), full);
    }
  };
  walk(dir);
  return found;
}

// Merge the marks into month files. Returns the summary.
export function importNotes({ notes, out, map, write }) {
  const months = new Map(); // 'YYYY-MM' -> file data
  const load = (ym) => {
    if (!months.has(ym)) {
      const file = path.join(out, 'habits', `${ym}.json`);
      months.set(ym, fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { v: 1, days: {} });
    }
    return months.get(ym);
  };
  const summary = {};
  for (const id of Object.values(map)) summary[id] = { done: 0, notDone: 0, first: null, last: null, kept: 0 };
  let counted = 0;
  const all = findNotes(notes);
  for (const date of [...all.keys()].sort()) {
    const marks = marksFromNote(parseFrontmatter(fs.readFileSync(all.get(date), 'utf8')), map);
    if (!marks) continue;
    counted += 1;
    const data = load(date.slice(0, 7));
    const day = data.days[date] || (data.days[date] = {});
    day.h = day.h || {};
    for (const [id, v] of Object.entries(marks)) {
      const s = summary[id];
      if (day.h[id]) {
        s.kept += 1;
        continue;
      }
      day.h[id] = { v, u: 1 }; // time stamp 1: a mark made on the board always wins
      if (v) s.done += 1;
      else s.notDone += 1;
      if (v && !s.first) s.first = date;
      if (v) s.last = date;
    }
  }
  if (write) {
    fs.mkdirSync(path.join(out, 'habits'), { recursive: true });
    for (const [ym, data] of months) {
      fs.writeFileSync(path.join(out, 'habits', `${ym}.json`), `${JSON.stringify(data, null, 1)}\n`);
    }
  }
  return { notes: all.size, counted, months: months.size, summary };
}

function main(argv) {
  const arg = (name) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : null;
  };
  const notes = arg('notes');
  const out = arg('out');
  const mapText = arg('map');
  if (!notes || !out || !mapText) {
    console.error('Use: node tools/import-obsidian.mjs --notes <folder> --out <data repo> --map "Field=habit-id,..." [--write]');
    process.exit(2);
  }
  const map = Object.fromEntries(mapText.split(',').map((pair) => pair.split('=').map((s) => s.trim())));
  const write = argv.includes('--write');
  const r = importNotes({ notes, out, map, write });
  console.log(`${r.notes} notes found. ${r.counted} notes count. ${r.months} month files.`);
  for (const [id, s] of Object.entries(r.summary)) {
    console.log(`  ${id}: ${s.done} done, ${s.notDone} not done, first ${s.first}, last ${s.last}, ${s.kept} marks kept`);
  }
  console.log(write ? 'The files are written.' : 'Dry run. Add --write to save the files.');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main(process.argv.slice(2));
