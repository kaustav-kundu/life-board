// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: deep-green; icon-glyph: check-circle;

// Life Board widget for Scriptable (iPhone and iPad).
// It shows today's habits and the top tasks, in the same order as the board.
// The board's Worker computes what to show. The widget only draws it.
//
// Setup: run the script once in the Scriptable app. Type the board address and a
// widget key from the board (Settings, Phone widget). The key stays in the iOS Keychain.
// Widget parameter: an area name such as "work" or "home" shows only that area.

const KEY_WIDGET = 'life-board.widget';
const OLD_KEYS = ['life-board.todoist', 'life-board.github']; // tokens of the first version
const REFRESH_MIN = 15;

// ----- settings in the iOS Keychain -----

function readSettings() {
  for (const k of OLD_KEYS) if (Keychain.contains(k)) Keychain.remove(k);
  if (!Keychain.contains(KEY_WIDGET)) return null;
  try {
    const s = JSON.parse(Keychain.get(KEY_WIDGET));
    return s && s.url && s.key ? s : null;
  } catch (e) {
    return null;
  }
}

// "board.example.com/", "https://board.example.com" -> "https://board.example.com"
function cleanUrl(text) {
  let url = String(text || '').trim().replace(/\/+$/, '').replace(/#.*$/, '');
  if (url && !/^https?:\/\//.test(url)) url = `https://${url}`;
  return url;
}

// ----- network -----

class LoadError extends Error {}

async function loadFresh(settings, param) {
  const area = String(param || '').trim();
  const req = new Request(`${settings.url}/api/widget${area ? `?area=${encodeURIComponent(area)}` : ''}`);
  req.headers = { Authorization: `Bearer ${settings.key}`, Accept: 'application/json' };
  req.timeoutInterval = 20;
  let body;
  try {
    body = await req.loadString();
  } catch (e) {
    throw new LoadError('The board did not answer.');
  }
  const status = req.response ? req.response.statusCode : 0;
  let data = null;
  try {
    data = JSON.parse(body);
  } catch (e) {
    // A sign-in page instead of data: Cloudflare Access did not let the widget through.
    throw new LoadError('The board asked for a sign-in. Add the Bypass rule for /api/widget (see the README).');
  }
  if (status === 401) throw new LoadError(data.message || 'The widget key is not valid.');
  if (status >= 300 || !data.model) throw new LoadError(data.message || `The board answered with HTTP ${status}.`);
  return data;
}

function cachePath(param) {
  const fm = FileManager.local();
  const name = `life-board-widget-${String(param || 'all').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'all'}.json`;
  return fm.joinPath(fm.documentsDirectory(), name);
}

function readCache(param) {
  const fm = FileManager.local();
  const path = cachePath(param);
  if (!fm.fileExists(path)) return null;
  try {
    return JSON.parse(fm.readString(path));
  } catch (e) {
    return null;
  }
}

// Fresh data if the network works, else the last copy with the error.
async function loadData(settings, param) {
  try {
    const data = await loadFresh(settings, param);
    FileManager.local().writeString(cachePath(param), JSON.stringify(data));
    return { data, error: null };
  } catch (e) {
    return { data: readCache(param), error: e };
  }
}

// The small note under the tasks: the time of the data, or what went wrong.
function statusNote(state) {
  if (state.error) return { text: `Offline. From ${hhmm(state.data.at)}`, warn: true };
  if (state.data.error) return { text: state.data.error, warn: true };
  return { text: `Updated ${hhmm(state.data.at)}`, warn: false };
}

// ----- look -----

const dyn = (light, dark) => Color.dynamic(new Color(light), new Color(dark));
const COL = {
  paper: dyn('#f6f2ea', '#161512'),
  ink: dyn('#211e1a', '#ece6d9'),
  ink2: dyn('#6b655b', '#a8a193'),
  ink3: dyn('#a59e91', '#6e685d'),
  line: dyn('#e1dacc', '#2e2b25'),
  moss: dyn('#3f6b52', '#86b996'),
  ember: dyn('#b5452a', '#ee8a66'),
  onFill: dyn('#f6f2ea', '#161512'),
};
const serif = (size) => new Font('IowanOldStyle-Roman', size);
const sans = (size) => Font.systemFont(size);
const sansBold = (size) => Font.semiboldSystemFont(size);

function text(parent, value, font, color, lines = 1) {
  const t = parent.addText(value);
  t.font = font;
  t.textColor = color;
  t.lineLimit = lines;
  return t;
}

function hstack(parent, spacing = 0) {
  const s = parent.addStack();
  s.layoutHorizontally();
  s.centerAlignContent();
  s.spacing = spacing;
  return s;
}

function vstack(parent, spacing = 0) {
  const s = parent.addStack();
  s.layoutVertically();
  s.spacing = spacing;
  return s;
}

function circle(parent, size, fill, ring) {
  const c = parent.addStack();
  c.size = new Size(size, size);
  c.cornerRadius = size / 2;
  if (fill) c.backgroundColor = fill;
  if (ring) {
    c.borderWidth = 1.5;
    c.borderColor = ring;
  }
  return c;
}

// A habit mark: a moss circle with a check when done, a ring when open.
function habitMark(parent, size, done) {
  const c = circle(parent, size, done ? COL.moss : null, done ? null : COL.ink3);
  if (done) {
    c.layoutHorizontally();
    c.centerAlignContent();
    c.addSpacer();
    const img = c.addImage(SFSymbol.named('checkmark').image);
    img.tintColor = COL.onFill;
    img.imageSize = new Size(size * 0.5, size * 0.5);
    c.addSpacer();
  }
  return c;
}

const isNow = (r) => r.level === 1;

// label: the width of the date label in points, or 0 for no label.
function taskRow(parent, r, { size = 13, label = 56, link = true } = {}) {
  const s = hstack(parent, 7);
  if (link && r.url) s.url = r.url;
  circle(s, 6, isNow(r) ? COL.ember : COL.ink3);
  text(s, r.title, sans(size), COL.ink);
  s.addSpacer();
  if (label && r.label) {
    // A fixed width keeps the label whole. The title is cut instead.
    const box = hstack(s, 0);
    box.size = new Size(label, 0);
    box.addSpacer();
    const t = text(box, r.label, sans(size - 2), isNow(r) ? COL.ember : COL.ink2);
    t.minimumScaleFactor = 0.75;
  }
  return s;
}

function dateHead(parent, now, big, month = 'long') {
  const v = vstack(parent, 0);
  text(v, now.toLocaleDateString(undefined, { weekday: 'long' }).toUpperCase(), sansBold(big ? 11 : 10), COL.ember);
  text(v, now.toLocaleDateString(undefined, { month, day: 'numeric' }), serif(big ? 24 : 20), COL.ink).minimumScaleFactor = 0.7;
  return v;
}

function hhmm(iso) {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function footer(parent, m, state) {
  const parts = [];
  if (m.late) parts.push(`${m.late} late`);
  if (m.dueToday) parts.push(`${m.dueToday} due today`);
  parts.push(`${m.total} open`);
  const f = hstack(parent, 0);
  text(f, parts.join(' · '), sans(10), COL.ink2);
  f.addSpacer();
  const note = statusNote(state);
  text(f, note.text, sans(10), note.warn ? COL.ember : COL.ink3);
}

function emptyLine(parent, m) {
  text(parent, m.total ? 'Nothing more to show.' : 'No open tasks.', sans(12), COL.ink2);
}

// ----- one layout for each widget size -----

function drawSmall(w, m, now) {
  dateHead(w, now, false);
  w.addSpacer(6);
  if (m.habits.length) {
    const h = hstack(w, 5);
    for (const x of m.habits.slice(0, 7)) habitMark(h, 14, x.done);
    w.addSpacer(8);
  }
  const list = vstack(w, 5);
  for (const r of m.top.slice(0, m.habits.length ? 3 : 4)) taskRow(list, r, { size: 12, label: 0, link: false });
  if (!m.top.length) emptyLine(list, m);
  w.addSpacer();
}

function drawMedium(w, m, now, state) {
  const body = hstack(w, 14);
  body.topAlignContent();
  const left = vstack(body, 6);
  left.size = new Size(90, 0);
  dateHead(left, now, false, 'short');
  for (const x of m.habits.slice(0, 4)) {
    const h = hstack(left, 6);
    habitMark(h, 13, x.done);
    text(h, x.name, sans(12), x.done ? COL.ink2 : COL.ink);
  }
  left.addSpacer();
  const right = vstack(body, 7);
  for (const r of m.top.slice(0, 5)) taskRow(right, r, { size: 13, label: 46 });
  if (!m.top.length) emptyLine(right, m);
  right.addSpacer();
  const note = statusNote(state);
  if (note.warn) text(right, note.text, sans(10), COL.ember);
}

function drawLarge(w, m, now, state, wide) {
  const head = hstack(w, 10);
  head.topAlignContent();
  dateHead(head, now, true);
  head.addSpacer();
  const habits = vstack(head, 5);
  for (const x of m.habits.slice(0, 5)) {
    const h = hstack(habits, 6);
    text(h, x.name, sans(12), x.done ? COL.ink2 : COL.ink);
    habitMark(h, 13, x.done);
  }
  w.addSpacer(12);

  const areas = m.areas.filter((a) => a.rows.length || m.areas.length === 1);
  const rowsEach = areas.length > 1 && !wide ? 4 : 8;
  const cols = wide ? hstack(w, 20) : vstack(w, 14);
  if (wide) cols.topAlignContent();
  for (const a of areas) {
    const col = vstack(cols, 7);
    const rule = col.addStack();
    rule.layoutHorizontally();
    rule.size = new Size(0, 1);
    rule.backgroundColor = COL.ink;
    rule.addSpacer();
    text(col, a.name.toUpperCase(), sansBold(10), COL.ink2);
    for (const r of a.rows.slice(0, rowsEach)) taskRow(col, r, { size: 13, label: 68 });
    if (!a.rows.length) emptyLine(col, m);
    const more = a.total - Math.min(a.rows.length, rowsEach);
    if (more > 0) text(col, `${more} more`, sans(10), COL.ink3);
  }
  if (!areas.length) emptyLine(w, m);
  w.addSpacer();
  footer(w, m, state);
}

function drawRectangular(w, m) {
  const list = m.top.slice(0, 3);
  if (!list.length) {
    text(w, 'No open tasks', sansBold(13), Color.white());
    return;
  }
  for (const r of list) text(w, `${isNow(r) ? '● ' : '○ '}${r.title}`, sans(13), Color.white());
}

function drawCircular(w, m) {
  w.addAccessoryWidgetBackground = true;
  const n = m.habits.length;
  const done = n - m.habitsLeft;
  const c = vstack(w, 0);
  const line = (value, font) => {
    const s = hstack(c, 0);
    s.addSpacer();
    text(s, value, font, Color.white());
    s.addSpacer();
  };
  c.addSpacer();
  line(n ? `${done}/${n}` : `${m.top.length}`, Font.boldRoundedSystemFont(16));
  line(n ? 'habits' : 'tasks', sans(9));
  c.addSpacer();
}

function inlineText(m) {
  const parts = [];
  if (m.habits.length) parts.push(m.habitsLeft ? `${m.habitsLeft} habits open` : 'Habits done');
  if (m.top.length) parts.push(m.top[0].title);
  return parts.join(' · ') || 'No open tasks';
}

function messageWidget(title, lines, url) {
  const w = new ListWidget();
  w.backgroundColor = COL.paper;
  w.setPadding(14, 14, 14, 14);
  text(w, title, serif(17), COL.ink);
  w.addSpacer(6);
  for (const l of lines) text(w, l, sans(12), COL.ink2, 3);
  w.addSpacer();
  if (url) w.url = url;
  return w;
}

function runUrl() {
  return `scriptable:///run/${encodeURIComponent(Script.name())}`;
}

// Build the widget for one family. state = { data, error }.
function buildWidget(family, state, settings, now) {
  if (!settings) {
    return messageWidget('Life Board', ['Not set up.', 'Tap here, then type the board address and the widget key.'], runUrl());
  }
  if (!state.data) {
    const why = state.error ? state.error.message : 'No data yet.';
    return messageWidget('Life Board', [why, 'Tap here to check the setup.'], runUrl());
  }
  const m = state.data.model;

  const w = new ListWidget();
  w.url = `${settings.url}/#now`;
  w.refreshAfterDate = new Date(now.getTime() + REFRESH_MIN * 60000);

  if (family === 'accessoryInline') {
    text(w, inlineText(m), sans(12), Color.white());
    return w;
  }
  if (family === 'accessoryRectangular') {
    drawRectangular(w, m);
    return w;
  }
  if (family === 'accessoryCircular') {
    drawCircular(w, m);
    return w;
  }

  w.backgroundColor = COL.paper;
  if (family === 'small') {
    w.setPadding(14, 14, 12, 14);
    drawSmall(w, m, now);
  } else if (family === 'medium') {
    w.setPadding(14, 16, 12, 16);
    drawMedium(w, m, now, state);
  } else {
    w.setPadding(16, 16, 12, 16);
    drawLarge(w, m, now, state, family === 'extraLarge');
  }
  return w;
}

// ----- setup in the Scriptable app -----

async function ask(title, message, fields, okLabel = 'Save') {
  const a = new Alert();
  a.title = title;
  a.message = message;
  for (const f of fields) {
    if (f.secure) a.addSecureTextField(f.hint, f.value || '');
    else a.addTextField(f.hint, f.value || '');
  }
  a.addAction(okLabel);
  a.addCancelAction('Cancel');
  const i = await a.present();
  if (i !== 0) return null;
  return fields.map((_, n) => a.textFieldValue(n).trim());
}

async function tell(title, message) {
  const a = new Alert();
  a.title = title;
  a.message = message;
  a.addAction('OK');
  await a.present();
}

async function setBoard(current) {
  const v = await ask('Board and key', 'In the board, open Settings, Phone widget. Make a widget key, copy it, and paste it here.', [
    { hint: 'Board address', value: current ? current.url : '' },
    { hint: current ? 'Widget key (empty keeps the saved one)' : 'Widget key', secure: true },
  ]);
  if (!v) return;
  const url = cleanUrl(v[0]);
  const key = v[1] || (current ? current.key : '');
  if (!url || !key) return;
  Keychain.set(KEY_WIDGET, JSON.stringify({ url, key }));
  await check(readSettings());
}

async function check(settings) {
  if (!settings) return tell('Not set up', 'Type the board address and the widget key first.');
  try {
    const d = await loadFresh(settings, args.widgetParameter);
    FileManager.local().writeString(cachePath(args.widgetParameter), JSON.stringify(d));
    const lines = [`${d.model.habits.length} habits today, ${d.model.total} open tasks.`];
    if (d.error) lines.push(d.error);
    else if (!d.source) lines.push('No task app is connected on the board yet.');
    await tell('Connected', lines.join('\n'));
  } catch (e) {
    await tell('Not connected', e.message);
  }
}

async function menu() {
  for (;;) {
    const settings = readSettings();
    const a = new Alert();
    a.title = 'Life Board widget';
    a.message = settings ? `Board: ${settings.url}` : 'Not set up yet.';
    const actions = [
      ['Board and key', () => setBoard(settings)],
      ['Check the connection', () => check(settings)],
      ['Preview small', () => preview('small')],
      ['Preview medium', () => preview('medium')],
      ['Preview large', () => preview('large')],
    ];
    for (const [label] of actions) a.addAction(label);
    a.addDestructiveAction('Remove the key');
    a.addCancelAction('Close');
    const i = await a.presentSheet();
    if (i === -1) return;
    if (i === actions.length) {
      if (Keychain.contains(KEY_WIDGET)) Keychain.remove(KEY_WIDGET);
      continue;
    }
    await actions[i][1]();
  }
}

async function preview(family) {
  const settings = readSettings();
  const now = new Date();
  const state = settings ? await loadData(settings, args.widgetParameter) : { data: null, error: null };
  const w = buildWidget(family, state, settings, now);
  if (family === 'small') await w.presentSmall();
  else if (family === 'medium') await w.presentMedium();
  else await w.presentLarge();
}

// ----- run -----

if (config.runsInWidget || config.runsInAccessoryWidget) {
  const settings = readSettings();
  const now = new Date();
  const state = settings ? await loadData(settings, args.widgetParameter) : { data: null, error: null };
  Script.setWidget(buildWidget(config.widgetFamily, state, settings, now));
} else if (config.runsInApp) {
  await menu();
}
Script.complete();
