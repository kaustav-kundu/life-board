#!/usr/bin/env node
// Build the Scriptable widget as one file: widget/Life Board.js.
// The widget uses the same rules as the board, so it takes the code of
// js/core.js, js/todoist.js, and js/widget-model.js, then adds widget/main.js.
// Scriptable does not load ES modules, so the tool removes the import lines
// and the export words.
//
// Use: node tools/build-widget.mjs

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const OUT = path.join(ROOT, 'widget', 'Life Board.js');
const PARTS = ['js/core.js', 'js/todoist.js', 'js/widget-model.js', 'widget/main.js'];

const HEAD = `// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: deep-green; icon-glyph: check-circle;

// Life Board widget for Scriptable. It shows today's habits and the top tasks,
// in the same order as the board.
// This file is built by tools/build-widget.mjs. Do not edit it. Edit the parts.
// Setup: run the script once in the Scriptable app and type the tokens.
// The tokens stay in the iOS Keychain of this device.
// Widget parameter: an area name such as "work" or "home" shows only that area.
`;

function strip(source) {
  return source
    .replace(/^import .*;\n/gm, '')
    .replace(/^export (?=(async )?(function|const|let|class) )/gm, '');
}

export function buildWidget() {
  const body = PARTS.map((p) => `// ===== ${p} =====\n\n${strip(fs.readFileSync(path.join(ROOT, p), 'utf8'))}`);
  return `${HEAD}\n${body.join('\n')}`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  fs.writeFileSync(OUT, buildWidget());
  console.log(`Wrote ${path.relative(ROOT, OUT)}.`);
}
