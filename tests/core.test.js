import test from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../js/core.js';

const TODAY = '2026-11-28'; // a Saturday

const task = (over = {}) => ({ id: 'a', title: 't', area: 'home', pri: 4, due: null, deadline: null, addedAt: '2026-01-01', ...over });

test('dates: add, between, day start hour', () => {
  assert.equal(C.addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(C.daysBetween('2026-11-28', '2026-12-05'), 7);
  assert.equal(C.daysBetween('2026-03-07', '2026-03-09'), 2); // crosses the DST change
  assert.equal(C.todayYmd(new Date(2026, 10, 29, 1, 30), 3), '2026-11-28');
  assert.equal(C.todayYmd(new Date(2026, 10, 29, 3, 0), 3), '2026-11-29');
});

test('splitDue reads the 3 Todoist forms', () => {
  assert.deepEqual(C.splitDue('2026-12-01'), { date: '2026-12-01', time: null });
  assert.deepEqual(C.splitDue('2026-12-01T09:30:00'), { date: '2026-12-01', time: '09:30' });
  const utc = C.splitDue('2026-12-01T20:00:00Z');
  assert.equal(utc.date, C.ymd(new Date('2026-12-01T20:00:00Z')));
  assert.deepEqual(C.splitDue(null), { date: null, time: null });
});

test('effective: no date keeps the level', () => {
  assert.deepEqual(C.effective(task({ pri: 3 }), TODAY), { level: 3, base: 3, left: null, state: 'none' });
});

test('effective: the deadline raises the level', () => {
  const lv = (pri, due) => C.effective(task({ pri, due }), TODAY).level;
  assert.equal(lv(4, '2026-12-20'), 4); // 22 days
  assert.equal(lv(4, '2026-12-05'), 3); // 7 days: 1 level
  assert.equal(lv(4, '2026-11-30'), 2); // 2 days: 2 levels
  assert.equal(lv(4, '2026-11-28'), 1); // today
  assert.equal(lv(4, '2026-11-27'), 1); // late
  assert.equal(lv(1, '2026-11-30'), 1); // never above level 1
  assert.equal(C.effective(task({ due: '2026-11-27' }), TODAY).state, 'late');
});

test('effective: the earlier of due date and deadline counts', () => {
  const t = task({ pri: 3, due: '2026-12-20', deadline: '2026-11-29' });
  assert.equal(C.taskDate(t), '2026-11-29');
  assert.equal(C.effective(t, TODAY).level, 1);
});

test('a chore missed on Sunday is first on Monday', () => {
  const monday = '2026-11-30';
  const litter = task({ id: 'litter', pri: 3, due: '2026-11-29', recurring: true });
  const other = task({ id: 'o', pri: 2 });
  const r = C.rankArea([other, litter], 'home', monday, [], 3);
  assert.equal(r.shown[0].task.id, 'litter');
  assert.equal(r.shown[0].e.state, 'late');
  assert.equal(C.dueLabel(litter, monday), '1 d late');
});

test('rankArea: picks first, then fill by priority, with a limit', () => {
  const tasks = [
    task({ id: 'p4' }),
    task({ id: 'p1', pri: 1 }),
    task({ id: 'p2', pri: 2 }),
    task({ id: 'today', pri: 4, due: TODAY }),
    task({ id: 'work', area: 'work', pri: 1 }),
  ];
  const r = C.rankArea(tasks, 'home', TODAY, ['p4'], 3);
  assert.deepEqual(r.shown.map((x) => x.task.id), ['p4', 'today', 'p1']);
  assert.equal(r.shown[0].picked, true);
  assert.equal(r.total, 4);
  assert.equal(r.more, 1);
  assert.equal(r.urgentHidden, 0);
});

test('rankArea: counts urgent tasks that the limit hides', () => {
  const tasks = ['a', 'b', 'c', 'd', 'e'].map((id) => task({ id, due: TODAY }));
  const r = C.rankArea(tasks, 'home', TODAY, [], 3);
  assert.equal(r.shown.length, 3);
  assert.equal(r.urgentHidden, 2);
});

test('rankArea: a pick that is gone from Todoist is ignored', () => {
  const r = C.rankArea([task({ id: 'x' })], 'home', TODAY, ['gone', 'x'], 3);
  assert.deepEqual(r.shown.map((x) => x.task.id), ['x']);
});

test('quadrant', () => {
  assert.equal(C.quadrant(task({ pri: 1, due: TODAY }), TODAY), 'do');
  assert.equal(C.quadrant(task({ pri: 2 }), TODAY), 'schedule');
  assert.equal(C.quadrant(task({ pri: 4, due: '2026-11-29' }), TODAY), 'quick');
  assert.equal(C.quadrant(task({ pri: 3, due: '2026-12-25' }), TODAY), 'later');
});

test('dueLabel', () => {
  assert.equal(C.dueLabel(task(), TODAY), '');
  assert.equal(C.dueLabel(task({ due: TODAY, time: '17:00' }), TODAY), 'today 17:00');
  assert.equal(C.dueLabel(task({ due: '2026-11-29' }), TODAY), 'tomorrow');
  assert.equal(C.dueLabel(task({ due: '2026-12-02' }), TODAY), 'Wed');
  assert.equal(C.dueLabel(task({ due: '2026-12-25' }), TODAY), 'Dec 25');
  assert.equal(C.dueLabel(task({ due: '2026-11-25' }), TODAY), '3 d late');
});

test('rescheduleDate', () => {
  assert.equal(C.rescheduleDate('tomorrow', TODAY), '2026-11-29');
  assert.equal(C.rescheduleDate('weekend', TODAY), '2026-11-29'); // Saturday -> Sunday
  assert.equal(C.rescheduleDate('weekend', '2026-11-25'), '2026-11-28'); // Wednesday -> Saturday
  assert.equal(C.rescheduleDate('nextweek', TODAY), '2026-11-30'); // next Monday
  assert.equal(C.rescheduleDate('nextweek', '2026-11-30'), '2026-12-07'); // Monday -> next Monday
});

test('the default config has no habits and a start day', () => {
  const cfg = C.defaultConfig(TODAY);
  assert.deepEqual(cfg.habits, []);
  assert.equal(cfg.started, TODAY);
});

test('habitsOn hides a habit before its start date', () => {
  const cfg = C.defaultConfig(TODAY);
  cfg.habits = [{ id: 'a', name: 'A', since: TODAY }, { id: 'b', name: 'B', since: '2027-01-01' }];
  assert.deepEqual(C.habitsOn(cfg, TODAY).map((h) => h.id), ['a']);
  assert.ok(C.habitsOn(cfg, '2027-01-01').some((h) => h.id === 'b'));
  cfg.habits[0].archived = true;
  assert.ok(!C.habitsOn(cfg, TODAY).some((h) => h.id === 'a'));
});

test('dayState: old days with no mark have no record', () => {
  const habit = { id: 'h', since: '2024-01-01' };
  const st = (mark, date) => C.dayState(habit, mark, date, TODAY, '2026-11-20');
  assert.equal(st(undefined, '2026-11-29'), 'future');
  assert.equal(st({ v: 1 }, '2023-12-31'), 'na');
  assert.equal(st({ v: 1 }, '2025-03-01'), 'on');
  assert.equal(st({ v: 0 }, '2025-03-01'), 'off');
  assert.equal(st(undefined, '2025-03-01'), 'nodata'); // before the first day of use
  assert.equal(st(undefined, '2026-11-21'), 'off'); // from the first day of use
});

test('habitStats and streak count only days with a record', () => {
  const states = { '2026-11-22': 'on', '2026-11-23': 'nodata', '2026-11-24': 'on', '2026-11-25': 'off', '2026-11-26': 'on', '2026-11-27': 'on', '2026-11-28': 'off', '2026-11-29': 'future' };
  const stateOf = (d) => states[d] || 'na';
  const s = C.habitStats(stateOf, '2026-11-01', '2026-11-30');
  assert.deepEqual([s.done, s.total, s.best], [4, 6, 2]);
  assert.equal(C.streak(stateOf, TODAY), 2); // today is open, so Nov 26 and 27 count
  states[TODAY] = 'on';
  assert.equal(C.streak(stateOf, TODAY), 3);
  assert.equal(C.habitStats(() => 'na', '2026-11-01', '2026-11-30').rate, null);
});

test('brief: morning looks back, evening looks ahead', () => {
  const base = {
    habitsToday: [{ name: 'Walk', done: true, run: 12 }, { name: 'Stretch', done: false, run: 0 }],
    habitsYesterday: [{ name: 'Walk', done: true }, { name: 'Stretch', done: false }],
    hasTasks: true, dueToday: 2, late: 1, picksToday: 0, picksTomorrow: 3,
  };
  const am = C.brief({ ...base, hour: 8 });
  assert.equal(am.hello, 'Good morning.');
  assert.deepEqual(am.lines, [
    'Yesterday: 1 of 2 habits. Missed: Stretch.',
    'Walk is at 12 days in a row.',
    '2 tasks due today, and 1 late.',
    'Nothing is picked for today yet.',
  ]);
  assert.equal(am.needsPlan, true);
  const pm = C.brief({ ...base, hour: 20 });
  assert.equal(pm.lines[0], 'Still open today: Stretch.');
  assert.equal(pm.lines.at(-1), '3 picked for tomorrow.');
  assert.equal(pm.needsPlan, false);
});

test('brief: no tasks source, and all done', () => {
  const b = C.brief({ hour: 14, habitsToday: [{ name: 'A', done: true, run: 1 }], habitsYesterday: [], hasTasks: false });
  assert.deepEqual(b.lines, ['All habits are done today.']);
  const one = C.brief({ hour: 9, habitsToday: [], habitsYesterday: [{ name: 'A', done: true }], hasTasks: true, dueToday: 1, late: 0, picksToday: 2, picksTomorrow: 0 });
  assert.deepEqual(one.lines, ['Yesterday: 1 of 1 habit.', '1 task due today.', '2 picked for today.']);
});

test('slug makes a new id', () => {
  assert.equal(C.slug('Deep Work!'), 'deep-work');
  assert.equal(C.slug('Walk', ['walk']), 'walk-2');
});

test('mergeMonth: the newer record wins on each side', () => {
  const local = { v: 1, days: { '2026-11-28': { h: { walk: { v: 1, u: 20 }, read: { v: 0, u: 5 } }, note: { t: 'old', u: 1 } } } };
  const remote = { v: 1, days: {
    '2026-11-28': { h: { read: { v: 1, u: 9 } }, note: { t: 'new', u: 2 }, picks: { v: ['a'], u: 3 } },
    '2026-11-27': { h: { walk: { v: 1, u: 1 } } },
  } };
  const m = C.mergeMonth(local, remote);
  const day = m.data.days['2026-11-28'];
  assert.equal(day.h.walk.v, 1);
  assert.equal(day.h.read.v, 1);
  assert.equal(day.note.t, 'new');
  assert.deepEqual(day.picks.v, ['a']);
  assert.equal(m.data.days['2026-11-27'].h.walk.v, 1);
  assert.equal(m.remoteStale, true); // local walk is newer
  assert.equal(m.localStale, true); // remote read, note, picks are newer
});

test('mergeMonth: equal copies need no push and no render', () => {
  const a = { v: 1, days: { '2026-11-28': { h: { walk: { v: 1, u: 20 } } } } };
  const m = C.mergeMonth(a, JSON.parse(JSON.stringify(a)));
  assert.equal(m.remoteStale, false);
  assert.equal(m.localStale, false);
});

test('mergeConfig: a new device takes the remote config', () => {
  const local = C.defaultConfig(TODAY);
  const remote = { ...C.defaultConfig('2026-11-01'), u: 100 };
  const m = C.mergeConfig(local, remote);
  assert.equal(m.data.u, 100);
  assert.equal(m.localStale, true);
  assert.equal(C.mergeConfig(remote, local).remoteStale, true);
});
