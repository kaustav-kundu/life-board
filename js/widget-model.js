// What the phone widget shows. Pure logic, shared with the Scriptable script.
// Input: normalized tasks, the config, the month file of today, and today.
// `area` limits the tasks to one area ('work', 'home'). Null shows all areas.

import { dueLabel, effective, habitsOn, rankArea } from './core.js';

const MAX_ROWS = 8;

function row(x, today) {
  return {
    id: x.task.id,
    title: x.task.title,
    url: x.task.url,
    label: dueLabel(x.task, today),
    state: x.e.state,
    level: x.e.level,
    picked: x.picked,
  };
}

// Find an area from the widget parameter. The match is on the id or the name.
export function areaFromParam(cfg, param) {
  const p = String(param || '').trim().toLowerCase();
  if (!p) return null;
  const found = cfg.areas.find((a) => a.id.toLowerCase() === p || a.name.toLowerCase() === p);
  return found ? found.id : null;
}

export function widgetModel({ tasks, cfg, month, today, area = null }) {
  const day = (month && month.days && month.days[today]) || {};
  const marks = day.h || {};
  const picks = (day.picks && day.picks.v) || [];
  const habits = habitsOn(cfg, today).map((h) => ({
    id: h.id,
    name: h.name,
    done: !!(marks[h.id] && marks[h.id].v),
  }));

  const pool = area ? tasks.filter((t) => t.area === area) : tasks;
  const areas = cfg.areas
    .filter((a) => !area || a.id === area)
    .map((a) => {
      const r = rankArea(pool, a.id, today, picks, MAX_ROWS);
      return { id: a.id, name: a.name, rows: r.shown.map((x) => row(x, today)), total: r.total };
    });

  // One list over all shown areas, for the small and Lock Screen widgets.
  const merged = rankArea(pool.map((t) => ({ ...t, area: '*' })), '*', today, picks, MAX_ROWS);
  const states = pool.map((t) => effective(t, today).state);

  return {
    today,
    habits,
    habitsLeft: habits.filter((h) => !h.done).length,
    areas,
    top: merged.shown.map((x) => row(x, today)),
    total: pool.length,
    late: states.filter((s) => s === 'late').length,
    dueToday: states.filter((s) => s === 'today').length,
  };
}
