// Núcleo puro de pendientes (formato v2, ver FORMATO-pendientes.md). Sin DOM, sin red, sin reloj propio:
// el "ahora" y el "hoy" siempre llegan como argumentos.
import { canon, newId } from "./core.js";

export { canon };
export const MAX_TEXT = 500;
export const MAX_TAG = 40;
export const MAX_BYTES = 1000000;
export const MAX_STAMP = Number.MAX_SAFE_INTEGER; // 2^53 - 1
export const PRIOS = ["alta", "media", "baja"];
const PRIO_RANK = { alta: 0, media: 1, baja: 2 };
const ID_RE = /^[0-9a-f]{12}$/;

export function emptyDoc() {
  return { version: 2, tasks: {} };
}

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

// ---- texto ----
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
export const hasLoneSurrogate = (s) => LONE.test(s);

export function cpLen(s) {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) i++;
    }
    n++;
  }
  return n;
}

// Espacio = solo U+0020, U+0009, U+000A, U+000D (no trim()).
const trimSp = (s) => s.replace(/^[ \t\n\r]+/, "").replace(/[ \t\n\r]+$/, "");

// Limpia texto o etiqueta al agregar/editar. Devuelve null si no es aceptable.
export function cleanText(s, max, required) {
  if (typeof s !== "string" || hasLoneSurrogate(s)) return null;
  const t = trimSp(s.replace(/\r\n|\n|\r/g, " "));
  if (required && t === "") return null;
  if (cpLen(t) > max) return null;
  return t;
}

// Comparación por puntos de código (equivale al orden de bytes UTF-8).
export function cmpCP(a, b) {
  let i = 0, j = 0;
  while (i < a.length && j < b.length) {
    const x = a.codePointAt(i), y = b.codePointAt(j);
    if (x !== y) return x < y ? -1 : 1;
    i += x > 0xffff ? 2 : 1;
    j += y > 0xffff ? 2 : 1;
  }
  if (i < a.length) return 1;
  if (j < b.length) return -1;
  return 0;
}

// ---- fechas (aritmética propia, sin Date) ----
const pad = (n, w = 2) => String(n).padStart(w, "0");
const isLeap = (y) => y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
const DIM = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const dim = (y, m) => (m === 2 && isLeap(y) ? 29 : DIM[m - 1]);

export function validDate(s) {
  if (typeof s !== "string" || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(s)) return false;
  const y = Number(s.slice(0, 4)), m = Number(s.slice(5, 7)), d = Number(s.slice(8));
  return y >= 1 && m >= 1 && m <= 12 && d >= 1 && d <= dim(y, m);
}

// Días desde 1970-01-01 (algoritmo de Hinnant).
function toDays(s) {
  let y = Number(s.slice(0, 4));
  const m = Number(s.slice(5, 7)), d = Number(s.slice(8));
  if (m <= 2) y -= 1;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}
function fromDays(z) {
  z += 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  const y = yoe + era * 400 + (m <= 2 ? 1 : 0);
  return `${pad(y, 4)}-${pad(m)}-${pad(d)}`;
}
const MAX_DAY = toDays("9999-12-31");
const MIN_DAY = toDays("0001-01-01");

// Suma días a una fecha válida; el resultado se acota a 0001-01-01 .. 9999-12-31.
export function addDays(s, n) {
  return fromDays(Math.min(MAX_DAY, Math.max(MIN_DAY, toDays(s) + n)));
}
export function isoWeekday(s) {
  return ((((toDays(s) + 3) % 7) + 7) % 7) + 1; // 1 = lunes ... 7 = domingo
}
// Domingo de esta semana (si hoy es domingo, hoy).
export function finSemana(hoy) {
  return addDays(hoy, 7 - isoWeekday(hoy));
}

// ---- validación ----
export const isStamp = (v) => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= MAX_STAMP;

function validEntry(e) {
  if (!isObj(e)) return null;
  if (e.deleted === true) {
    return isStamp(e.deletedAt) ? { deleted: true, deletedAt: e.deletedAt } : null;
  }
  if (typeof e.text !== "string" || typeof e.tag !== "string") return null;
  if (hasLoneSurrogate(e.text) || hasLoneSurrogate(e.tag)) return null;
  if (trimSp(e.text) === "") return null;
  if (!(e.due === "" || validDate(e.due))) return null;
  if (typeof e.prio !== "string" || !PRIOS.includes(e.prio)) return null;
  if (!isStamp(e.createdAt) || !isStamp(e.updatedAt) || !isStamp(e.doneAt)) return null;
  if (typeof e.done !== "boolean") return null;
  return {
    text: e.text, due: e.due, prio: e.prio, tag: e.tag,
    createdAt: e.createdAt, updatedAt: e.updatedAt, done: e.done, doneAt: e.doneAt,
  };
}

// Valida un valor ya parseado. { ok:true, doc } (limpio, sin campos extra) o { ok:false, error: "remote"|"version" }.
export function validate(raw) {
  if (!isObj(raw)) return { ok: false, error: "remote" };
  const v = raw.version;
  if (v !== 2) {
    return { ok: false, error: typeof v === "number" && v > 2 ? "version" : "remote" };
  }
  if (!isObj(raw.tasks)) return { ok: false, error: "remote" };
  const tasks = {};
  for (const k of Object.keys(raw.tasks)) {
    if (!ID_RE.test(k)) return { ok: false, error: "remote" };
    const e = validEntry(raw.tasks[k]);
    if (!e) return { ok: false, error: "remote" };
    tasks[k] = e;
  }
  return { ok: true, doc: { version: 2, tasks } };
}

// Texto JSON -> validate. JSON estricto: lo que JSON.parse rechaza (NaN, Infinity...) es "remote".
export function parseText(text) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { ok: false, error: "remote" };
  }
  return validate(raw);
}

// ---- fusión ----
const isTomb = (t) => t.deleted === true;
const contentKey = (t) => JSON.stringify([t.text, t.due, t.prio, t.tag]);

function mergeTask(x, y) {
  if (isTomb(x) || isTomb(y)) {
    const ts = [x, y].filter(isTomb).map((t) => t.deletedAt);
    return { deleted: true, deletedAt: Math.max(...ts) };
  }
  let c = x;
  if (x.updatedAt !== y.updatedAt) c = x.updatedAt > y.updatedAt ? x : y;
  else c = cmpCP(contentKey(x), contentKey(y)) >= 0 ? x : y;
  let s = x;
  if (x.doneAt !== y.doneAt) s = x.doneAt > y.doneAt ? x : y;
  else s = x.done ? x : y.done ? y : x;
  return {
    text: c.text, due: c.due, prio: c.prio, tag: c.tag, updatedAt: c.updatedAt,
    done: s.done, doneAt: s.doneAt,
    createdAt: Math.min(x.createdAt, y.createdAt),
  };
}

// a y b ya validados.
export function merge(a, b) {
  const out = emptyDoc();
  const ids = new Set([...Object.keys(a.tasks), ...Object.keys(b.tasks)]);
  for (const id of ids) {
    const x = a.tasks[id], y = b.tasks[id];
    out.tasks[id] = x && y ? mergeTask(x, y) : x || y;
  }
  return out;
}

export function byteLength(doc) {
  return new TextEncoder().encode(canon(doc)).length;
}

// ---- acciones (puras; devuelven { doc, changed, id?, error? }) ----
const stamp = (now, prev) => Math.max(now, prev + 1);
const same = (doc) => ({ doc, changed: false });

function cleanFields(f, old) {
  const out = {};
  if ("text" in f) {
    const t = old && f.text === old.text ? f.text : cleanText(f.text, MAX_TEXT, true);
    if (t === null) return { error: "text" };
    out.text = t;
  }
  if ("due" in f) {
    if (!(f.due === "" || validDate(f.due))) return { error: "due" };
    out.due = f.due;
  }
  if ("prio" in f) {
    if (typeof f.prio !== "string" || !PRIOS.includes(f.prio)) return { error: "prio" };
    out.prio = f.prio;
  }
  if ("tag" in f) {
    const t = old && f.tag === old.tag ? f.tag : cleanText(f.tag, MAX_TAG, false);
    if (t === null) return { error: "tag" };
    out.tag = t;
  }
  return { fields: out };
}

const copy = (doc) => ({ version: 2, tasks: { ...doc.tasks } });

export function addTask(doc, f, { now, id } = {}) {
  const r = cleanFields({ due: "", prio: "media", tag: "", ...f });
  if (r.error) return { doc, changed: false, error: r.error };
  if (!("text" in r.fields)) return { doc, changed: false, error: "text" };
  let tid = id;
  if (!tid) {
    do tid = newId(); while (tid in doc.tasks);
  } else if (!ID_RE.test(tid) || tid in doc.tasks) {
    return { doc, changed: false, error: "id" };
  }
  const d = copy(doc);
  d.tasks[tid] = {
    text: r.fields.text, due: r.fields.due, prio: r.fields.prio, tag: r.fields.tag,
    createdAt: now, updatedAt: now, done: false, doneAt: 0,
  };
  return { doc: d, changed: true, id: tid };
}

export function editTask(doc, id, f, { now } = {}) {
  const old = doc.tasks[id];
  if (!old || isTomb(old)) return { doc, changed: false, error: "nofound" };
  const r = cleanFields(f, old);
  if (r.error) return { doc, changed: false, error: r.error };
  const next = { ...old, ...r.fields };
  if (["text", "due", "prio", "tag"].every((k) => next[k] === old[k])) return same(doc);
  next.updatedAt = stamp(now, old.updatedAt);
  const d = copy(doc);
  d.tasks[id] = next;
  return { doc: d, changed: true, id };
}

export function setDone(doc, id, done, { now } = {}) {
  const old = doc.tasks[id];
  if (!old || isTomb(old)) return { doc, changed: false, error: "nofound" };
  if (old.done === !!done) return same(doc);
  const d = copy(doc);
  d.tasks[id] = { ...old, done: !!done, doneAt: stamp(now, old.doneAt) };
  return { doc: d, changed: true, id };
}

export function deleteTask(doc, id, { now } = {}) {
  const old = doc.tasks[id];
  if (!old || isTomb(old)) return same(doc);
  const d = copy(doc);
  d.tasks[id] = { deleted: true, deletedAt: now };
  return { doc: d, changed: true, id };
}

// "Borrar hechas" y gc: lápida para las hechas (con minDoneAt opcional: solo las de antes de ese instante).
export function deleteDone(doc, { now, olderThan } = {}) {
  let d = null;
  for (const [id, t] of Object.entries(doc.tasks)) {
    if (isTomb(t) || !t.done) continue;
    if (olderThan !== undefined && !(t.doneAt < olderThan)) continue;
    d = d || copy(doc);
    d.tasks[id] = { deleted: true, deletedAt: now };
  }
  return d ? { doc: d, changed: true } : same(doc);
}

// ---- vistas ----
export function liveTasks(doc) {
  return Object.entries(doc.tasks).filter(([, t]) => !isTomb(t)).map(([id, t]) => ({ id, ...t }));
}

const lt = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
function cmpOpen(a, b) {
  if (a.due !== b.due) {
    if (a.due === "") return 1;
    if (b.due === "") return -1;
    return lt(a.due, b.due);
  }
  return (
    PRIO_RANK[a.prio] - PRIO_RANK[b.prio] ||
    lt(a.createdAt, b.createdAt) ||
    lt(a.id, b.id)
  );
}

export function views(doc, hoy) {
  const fin = finSemana(hoy);
  const g = { vencidas: [], hoy: [], semana: [], proximas: [], sinfecha: [], hechas: [] };
  const live = liveTasks(doc);
  const open = live.filter((t) => !t.done).sort(cmpOpen);
  for (const t of open) {
    if (t.due === "") g.sinfecha.push(t);
    else if (t.due < hoy) g.vencidas.push(t);
    else if (t.due === hoy) g.hoy.push(t);
    else if (t.due <= fin) g.semana.push(t);
    else g.proximas.push(t);
  }
  g.hechas = live.filter((t) => t.done).sort((a, b) => lt(b.doneAt, a.doneAt) || lt(a.id, b.id));
  return g;
}

export function viewIds(doc, hoy) {
  const g = views(doc, hoy);
  const out = {};
  for (const k of Object.keys(g)) out[k] = g[k].map((t) => t.id);
  return out;
}
