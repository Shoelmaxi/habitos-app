// Núcleo puro de la app de hábitos (formato v2, ver FORMATO.md). Sin DOM.

export const DAY_MS = 86400000;

export function emptyDoc() {
  return { version: 2, habits: {}, marks: {}, removed: {} };
}

function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") {
    const o = {};
    for (const k of Object.keys(v).sort()) o[k] = sortKeys(v[k]);
    return o;
  }
  return v;
}

export function canon(v) {
  return JSON.stringify(sortKeys(v));
}

export function normalize(doc) {
  const d = doc && typeof doc === "object" ? doc : {};
  return {
    version: 2,
    habits: d.habits && typeof d.habits === "object" ? d.habits : {},
    marks: d.marks && typeof d.marks === "object" ? d.marks : {},
    removed: d.removed && typeof d.removed === "object" ? d.removed : {},
  };
}

function pickHabit(x, y) {
  if (x.updatedAt !== y.updatedAt) return x.updatedAt > y.updatedAt ? x : y;
  if (!!x.deleted !== !!y.deleted) return x.deleted ? x : y;
  return canon(x) >= canon(y) ? x : y;
}

export function merge(a, b) {
  a = normalize(a);
  b = normalize(b);
  const out = emptyDoc();
  for (const k of Object.keys(b.marks)) out.marks[k] = b.marks[k];
  for (const k of Object.keys(a.marks)) out.marks[k] = a.marks[k];
  for (const src of [a.removed, b.removed]) {
    for (const k of Object.keys(src)) {
      if (!(k in out.removed) || src[k] > out.removed[k]) out.removed[k] = src[k];
    }
  }
  const ids = new Set([...Object.keys(a.habits), ...Object.keys(b.habits)]);
  for (const id of ids) {
    const x = a.habits[id], y = b.habits[id];
    out.habits[id] = x && y ? pickHabit(x, y) : x || y;
  }
  return out;
}

// ---- fechas (locales, como cadenas YYYY-MM-DD) ----
const pad = (n) => String(n).padStart(2, "0");

export function todayStr(date = new Date()) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function toUTC(s) {
  const [y, m, d] = s.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

function fromUTC(ms) {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

export function addDays(s, n) {
  return fromUTC(toUTC(s) + n * DAY_MS);
}

export function isoWeekday(s) {
  const w = new Date(toUTC(s)).getUTCDay(); // 0 = domingo
  return w === 0 ? 7 : w;
}

export function newId() {
  const b = new Uint8Array(6);
  globalThis.crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

// ---- consultas ----
// Índice de marcas vivas ("habito|fecha") por documento. Los documentos son inmutables
// por convención (toda mutación devuelve uno nuevo), así que el índice se cachea.
const liveCache = new WeakMap();
function liveIndex(doc) {
  let idx = doc && typeof doc === "object" ? liveCache.get(doc) : null;
  if (idx) return idx;
  const d = normalize(doc);
  idx = new Set();
  for (const [id, m] of Object.entries(d.marks)) {
    if (!(id in d.removed)) idx.add(`${m.habit}|${m.date}`);
  }
  if (doc && typeof doc === "object") liveCache.set(doc, idx);
  return idx;
}

export function isDone(doc, habitId, date) {
  return liveIndex(doc).has(`${habitId}|${date}`);
}

export function isScheduled(habit, date) {
  return habit.days.includes(isoWeekday(date)) && date >= habit.created;
}

export function streak(doc, habitId, today = todayStr()) {
  const h = normalize(doc).habits[habitId];
  if (!h) return 0;
  let n = 0;
  for (let i = 0; i < 400; i++) {
    const d = addDays(today, -i);
    if (!isScheduled(h, d)) continue;
    if (isDone(doc, habitId, d)) n++;
    else if (i === 0) continue;
    else break;
  }
  return n;
}

export function week7(doc, habitId, today = todayStr()) {
  const h = normalize(doc).habits[habitId];
  const out = [];
  for (let i = 6; i >= 0; i--) {
    const d = addDays(today, -i);
    if (!h || !isScheduled(h, d)) out.push("off");
    else out.push(isDone(doc, habitId, d) ? "done" : "missed");
  }
  return out;
}

// ¿Se puede marcar ese día? El hábito existe, no está borrado, tocaba y cae en los últimos 7 días.
export function canMark(doc, habitId, date, today = todayStr()) {
  const h = normalize(doc).habits[habitId];
  return !!h && !h.deleted && isScheduled(h, date) && date >= addDays(today, -6) && date <= today;
}

// Enlace de la notificación (?marcar=<id>&dia=AAAA-MM-DD): { habit, date } o null si no vale.
export function parseMarkLink(search) {
  const q = new URLSearchParams(search);
  const habit = q.get("marcar"), date = q.get("dia");
  if (!/^[0-9a-f]{12}$/.test(habit || "")) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || "") || addDays(date, 0) !== date) return null;
  return { habit, date };
}

// Hábitos no borrados, ordenados por hora (sin hora al final) y nombre.
export function visibleHabits(doc) {
  const d = normalize(doc);
  return Object.entries(d.habits)
    .filter(([, h]) => !h.deleted)
    .map(([id, h]) => ({ id, ...h }))
    .sort((a, b) => {
      const ta = a.time || "99:99", tb = b.time || "99:99";
      if (ta !== tb) return ta < tb ? -1 : 1;
      const na = a.name.toLowerCase(), nb = b.name.toLowerCase();
      if (na !== nb) return na < nb ? -1 : 1;
      return a.id < b.id ? -1 : 1;
    });
}

// ---- mutaciones (puras: devuelven doc nuevo) ----
function clone(doc) {
  return JSON.parse(JSON.stringify(normalize(doc)));
}

export function mark(doc, habitId, date = todayStr(), now = Date.now(), id = newId()) {
  if (isDone(doc, habitId, date)) return doc;
  const d = clone(doc);
  d.marks[id] = { habit: habitId, date, t: now };
  return d;
}

export function unmark(doc, habitId, date = todayStr(), now = Date.now()) {
  const d = clone(doc);
  let changed = false;
  for (const [id, m] of Object.entries(d.marks)) {
    if (m.habit === habitId && m.date === date && !(id in d.removed)) {
      d.removed[id] = now;
      changed = true;
    }
  }
  return changed ? d : doc;
}

export function addHabit(doc, { name, time = "", days = [1, 2, 3, 4, 5, 6, 7] }, opts = {}) {
  const { now = Date.now(), today = todayStr(), id = newId() } = opts;
  const d = clone(doc);
  d.habits[id] = {
    name,
    time,
    days: [...new Set(days)].sort((a, b) => a - b),
    created: today,
    updatedAt: now,
    deleted: false,
  };
  return d;
}

export function editHabit(doc, habitId, fields, now = Date.now()) {
  const d = clone(doc);
  const h = d.habits[habitId];
  if (!h) return doc;
  for (const k of ["name", "time", "days"]) {
    if (k in fields) h[k] = k === "days" ? [...new Set(fields[k])].sort((a, b) => a - b) : fields[k];
  }
  h.updatedAt = now;
  return d;
}

export function deleteHabit(doc, habitId, now = Date.now()) {
  const d = clone(doc);
  const h = d.habits[habitId];
  if (!h) return doc;
  h.deleted = true;
  h.updatedAt = now;
  return d;
}

export function validTime(t) {
  return t === "" || /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
}
