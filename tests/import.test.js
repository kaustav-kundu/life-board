import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { importNotes, marksFromNote, parseFrontmatter } from '../tools/import-obsidian.mjs';

const MAP = { Walk: 'walk', Read: 'read', Stretch: 'stretch' };

test('parseFrontmatter reads the fields of a daily note', () => {
  const f = parseFrontmatter('---\nWeek: 2026-W24\ntags:\n  - Daily\nWalk: true\nRead:\nSpine exercises: true\n---\nText\n');
  assert.deepEqual(f, { Week: '2026-W24', tags: '', Walk: 'true', Read: '', 'Spine exercises': 'true' });
  assert.equal(parseFrontmatter('No frontmatter'), null);
});

test('marksFromNote: a note counts only with 1 true field', () => {
  assert.deepEqual(marksFromNote({ Walk: 'true', Read: '', Other: 'true' }, MAP), { walk: 1, read: 0 });
  assert.deepEqual(marksFromNote({ Walk: 'True', Read: 'false' }, MAP), { walk: 1, read: 0 });
  assert.equal(marksFromNote({ Walk: '', Read: '' }, MAP), null); // the tracker was not used that day
  assert.equal(marksFromNote({ Other: 'true' }, MAP), null);
  assert.equal(marksFromNote(null, MAP), null);
});

test('importNotes writes month files and keeps marks that exist', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-import-'));
  const notes = path.join(dir, 'notes');
  const out = path.join(dir, 'data');
  fs.mkdirSync(path.join(notes, '2024', '01'), { recursive: true });
  fs.mkdirSync(path.join(out, 'habits'), { recursive: true });
  const note = (rel, body) => fs.writeFileSync(path.join(notes, rel), `---\n${body}\n---\n`);
  note('2024/01/2024-01-30.md', 'Walk: true\nRead: true');
  note('2024/01/2024-01-31.md', 'Walk:\nRead: true');
  note('2024-02-01.md', 'Walk: true\nStretch: true');
  note('2024-02-02.md', 'Walk:\nRead:'); // does not count
  note('Habit tracker.md', 'Walk: true'); // not a daily note
  fs.writeFileSync(path.join(out, 'habits', '2024-02.json'), JSON.stringify({ v: 1, days: { '2024-02-01': { h: { walk: { v: 0, u: 99 } } } } }));

  const dry = importNotes({ notes, out, map: MAP, write: false });
  assert.equal(dry.counted, 3);
  assert.equal(fs.existsSync(path.join(out, 'habits', '2024-01.json')), false);

  const r = importNotes({ notes, out, map: MAP, write: true });
  assert.deepEqual([r.notes, r.counted, r.months], [4, 3, 2]);
  const jan = JSON.parse(fs.readFileSync(path.join(out, 'habits', '2024-01.json'), 'utf8'));
  assert.deepEqual(jan.days['2024-01-31'].h, { walk: { v: 0, u: 1 }, read: { v: 1, u: 1 } });
  const feb = JSON.parse(fs.readFileSync(path.join(out, 'habits', '2024-02.json'), 'utf8'));
  assert.deepEqual(feb.days['2024-02-01'].h.walk, { v: 0, u: 99 }); // the old mark stays
  assert.equal(feb.days['2024-02-01'].h.stretch.v, 1);
  assert.equal(feb.days['2024-02-02'], undefined);
  assert.deepEqual([r.summary.walk.done, r.summary.walk.first, r.summary.walk.kept], [1, '2024-01-30', 1]);
  fs.rmSync(dir, { recursive: true, force: true });
});
