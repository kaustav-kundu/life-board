// ---------- Scriptable part ----------
// Needs from the shared part: todayYmd, defaultConfig, normalizeTask, widgetModel, areaFromParam.

const KEY_TODOIST = 'life-board.todoist';
const KEY_GITHUB = 'life-board.github';
const CACHE_FILE = 'life-board-widget-cache.json';
const REFRESH_MIN = 15;

// ----- settings in the iOS Keychain -----

function readSettings() {
  const todoist = Keychain.contains(KEY_TODOIST) ? Keychain.get(KEY_TODOIST) : '';
  let github = null;
  if (Keychain.contains(KEY_GITHUB)) {
    try {
      github = JSON.parse(Keychain.get(KEY_GITHUB));
    } catch (e) {
      github = null;
    }
  }
  return { todoist, github: github && github.owner && github.repo && github.token ? github : null };
}

function boardUrl(settings) {
  const owner = settings.github ? settings.github.owner : '';
  return owner ? `https://${owner}.github.io/life-board/#now` : null;
}

// ----- network -----

class LoadError extends Error {
  constructor(source, status, text) {
    super(text);
    this.source = source;
    this.status = status;
  }
}

async function getText(url, headers, source) {
  const req = new Request(url);
  req.headers = headers;
  req.timeoutInterval = 20;
  let body;
  try {
    body = await req.loadString();
  } catch (e) {
    throw new LoadError(source, 0, `${source} did not answer.`);
  }
  const status = req.response ? req.response.statusCode : 0;
  return { status, body };
}

async function todoistAll(token, path) {
  const out = [];
  let cursor = null;
  for (let page = 0; page < 30; page += 1) {
    const qs = `limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const r = await getText(`https://api.todoist.com/api/v1${path}?${qs}`, { Authorization: `Bearer ${token}` }, 'Todoist');
    if (r.status === 401 || r.status === 403) throw new LoadError('Todoist', r.status, 'Todoist did not accept the token.');
    if (r.status >= 300) throw new LoadError('Todoist', r.status, `Todoist sent HTTP ${r.status}.`);
    const body = JSON.parse(r.body);
    out.push(...(Array.isArray(body) ? body : body.results || []));
    cursor = Array.isArray(body) ? null : body.next_cursor;
    if (!cursor) break;
  }
  return out;
}

// Returns the parsed file, or null if the file does not exist.
async function githubFile(gh, path) {
  const url = `https://api.github.com/repos/${encodeURIComponent(gh.owner)}/${encodeURIComponent(gh.repo)}/contents/${path}`;
  const r = await getText(url, {
    Authorization: `Bearer ${gh.token}`,
    Accept: 'application/vnd.github.raw+json',
    'X-GitHub-Api-Version': '2022-11-28',
  }, 'GitHub');
  if (r.status === 404) return null;
  if (r.status === 401 || r.status === 403) throw new LoadError('GitHub', r.status, 'GitHub did not accept the token.');
  if (r.status >= 300) throw new LoadError('GitHub', r.status, `GitHub sent HTTP ${r.status}.`);
  return JSON.parse(r.body);
}

async function loadFresh(settings, now) {
  let cfg = null;
  if (settings.github) {
    cfg = await githubFile(settings.github, 'config.json');
    if (!cfg) throw new LoadError('GitHub', 404, 'GitHub: the repo or config.json is not there.');
  }
  cfg = cfg || defaultConfig(todayYmd(now, 3));
  const today = todayYmd(now, cfg.dayStartHour ?? 3);
  const [month, rawTasks, projects] = await Promise.all([
    settings.github ? githubFile(settings.github, `habits/${today.slice(0, 7)}.json`) : null,
    settings.todoist ? todoistAll(settings.todoist, '/tasks') : [],
    settings.todoist ? todoistAll(settings.todoist, '/projects') : [],
  ]);
  const tasks = rawTasks.map((raw) => normalizeTask(raw, cfg, projects)).filter(Boolean);
  return { at: now.toISOString(), cfg, month, tasks, projects: projects.length };
}

function cachePath() {
  const fm = FileManager.local();
  return fm.joinPath(fm.documentsDirectory(), CACHE_FILE);
}

function readCache() {
  const fm = FileManager.local();
  const path = cachePath();
  if (!fm.fileExists(path)) return null;
  try {
    return JSON.parse(fm.readString(path));
  } catch (e) {
    return null;
  }
}

// Fresh data if the network works, else the last copy with the error.
async function loadData(settings, now) {
  try {
    const data = await loadFresh(settings, now);
    FileManager.local().writeString(cachePath(), JSON.stringify(data));
    return { data, error: null };
  } catch (e) {
    return { data: readCache(), error: e };
  }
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
  const when = state.error ? `Offline. From ${hhmm(state.data.at)}` : `Updated ${hhmm(state.data.at)}`;
  const f = hstack(parent, 0);
  text(f, parts.join(' · '), sans(10), COL.ink2);
  f.addSpacer();
  text(f, when, sans(10), state.error ? COL.ember : COL.ink3);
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
  if (state.error) text(right, `Offline. From ${hhmm(state.data.at)}`, sans(10), COL.ember);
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
function buildWidget(family, state, settings, param, now) {
  if (!settings.todoist && !settings.github) {
    return messageWidget('Life Board', ['Not set up.', 'Tap here, then type the tokens.'], runUrl());
  }
  if (!state.data) {
    const why = state.error ? state.error.message : 'No data yet.';
    return messageWidget('Life Board', [why, 'Tap here to check the tokens.'], runUrl());
  }
  const d = state.data;
  const today = todayYmd(now, d.cfg.dayStartHour ?? 3);
  const m = widgetModel({ tasks: d.tasks, cfg: d.cfg, month: d.month, today, area: areaFromParam(d.cfg, param) });

  const w = new ListWidget();
  const url = boardUrl(settings);
  if (url) w.url = url;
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

async function setTodoist() {
  const v = await ask('Todoist token', 'In Todoist, open Settings, Integrations, Developer. Copy the API token and paste it here.', [
    { hint: 'API token', secure: true },
  ]);
  if (v && v[0]) Keychain.set(KEY_TODOIST, v[0]);
}

async function setGithub(current) {
  const v = await ask('GitHub sync', 'The same user, private repo, and fine-grained token as in the board. The token needs Contents read access.', [
    { hint: 'GitHub user', value: current ? current.owner : '' },
    { hint: 'Private repo', value: current ? current.repo : '' },
    { hint: current ? 'Token (empty keeps the saved one)' : 'Token', secure: true },
  ]);
  if (!v || !v[0] || !v[1]) return;
  const token = v[2] || (current ? current.token : '');
  if (!token) return;
  Keychain.set(KEY_GITHUB, JSON.stringify({ owner: v[0], repo: v[1], token }));
}

async function check(settings) {
  const now = new Date();
  try {
    const d = await loadFresh(settings, now);
    FileManager.local().writeString(cachePath(), JSON.stringify(d));
    const lines = [];
    lines.push(settings.todoist ? `Todoist: ${d.tasks.length} tasks on the board, from ${d.projects} projects.` : 'Todoist: not set up.');
    lines.push(settings.github ? `GitHub: ${d.cfg.habits.filter((h) => !h.archived).length} habits.` : 'GitHub: not set up. The widget shows no habits.');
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
    a.message = [
      `Todoist: ${settings.todoist ? 'token saved' : 'not set up'}`,
      `GitHub: ${settings.github ? `${settings.github.owner}/${settings.github.repo}` : 'not set up'}`,
    ].join('\n');
    const actions = [
      ['Todoist token', () => setTodoist()],
      ['GitHub sync', () => setGithub(settings.github)],
      ['Check the connection', () => check(settings)],
      ['Preview small', () => preview('small')],
      ['Preview medium', () => preview('medium')],
      ['Preview large', () => preview('large')],
    ];
    for (const [label] of actions) a.addAction(label);
    a.addDestructiveAction('Remove the tokens');
    a.addCancelAction('Close');
    const i = await a.presentSheet();
    if (i === -1) return;
    if (i === actions.length) {
      for (const k of [KEY_TODOIST, KEY_GITHUB]) if (Keychain.contains(k)) Keychain.remove(k);
      continue;
    }
    await actions[i][1]();
  }
}

async function preview(family) {
  const settings = readSettings();
  const now = new Date();
  const state = await loadData(settings, now);
  const w = buildWidget(family, state, settings, args.widgetParameter, now);
  if (family === 'small') await w.presentSmall();
  else if (family === 'medium') await w.presentMedium();
  else await w.presentLarge();
}

// ----- run -----

if (config.runsInWidget || config.runsInAccessoryWidget) {
  const settings = readSettings();
  const now = new Date();
  const state = settings.todoist || settings.github ? await loadData(settings, now) : { data: null, error: null };
  Script.setWidget(buildWidget(config.widgetFamily, state, settings, args.widgetParameter, now));
} else if (config.runsInApp) {
  await menu();
}
Script.complete();
