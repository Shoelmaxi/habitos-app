// Prueba cruzada core.js (JS) vs escritorio (Python): node test/cruzado.mjs
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import {
  merge, canon, isDone, streak, week7, addDays, visibleHabits, emptyDoc, addHabit, mark, unmark,
} from "../core.js";

const PY = process.env.HABITOS_PY || path.join(os.homedir(), "Documentos/ryoku-plugins/habitos/bin/habitos");
const DATES = ["2026-04-04", "2026-04-05", "2026-09-05", "2026-09-06", "2026-12-31", "2028-02-29"];
const N_PER_DATE = 60;
const N_TRIOS = 500;
let TODAY = DATES[0]; // "hoy" de la batería en curso

if (!existsSync(PY)) {
  console.log(`No existe ${PY}: prueba lista pero no ejecutada.`);
  process.exit(2);
}

// PRNG determinista (mulberry32, semilla fija) para que los fallos sean reproducibles.
let seed = Number(process.env.SEED || 20261218);
function rnd() {
  seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const ri = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const pick = (arr) => arr[ri(0, arr.length - 1)];
const hex = () => Array.from({ length: 12 }, () => "0123456789abcdef"[ri(0, 15)]).join("");

const NAMES = ["Entrenar", "Leer 10 min", "Meditar", "Ñandú ✓", "Agua 😀", "Estudiar", "Caminar"];
const TIMES = ["", "", "07:00", "19:30", "22:15"];

function randHabit(created, updatedAt) {
  const days = [1, 2, 3, 4, 5, 6, 7].filter(() => rnd() < 0.6);
  return {
    name: pick(NAMES),
    time: pick(TIMES),
    days: days.length ? days : [ri(1, 7)],
    created,
    updatedAt,
    deleted: rnd() < 0.15,
  };
}

function genPair() {
  const nh = ri(3, 5);
  const ids = Array.from({ length: nh }, hex);
  const a = { version: 2, habits: {}, marks: {}, removed: {} };
  const b = { version: 2, habits: {}, marks: {}, removed: {} };
  const baseT = 1766000000000;
  for (const id of ids) {
    const created = addDays(TODAY, -ri(0, 40));
    const base = randHabit(created, baseT + ri(0, 5) * 1000);
    a.habits[id] = { ...base };
    b.habits[id] = { ...base };
    // ediciones divergentes, con empates frecuentes
    for (const doc of [a, b]) {
      if (rnd() < 0.7) {
        const e = randHabit(created, baseT + ri(0, 5) * 1000);
        doc.habits[id] = e;
      }
    }
    if (rnd() < 0.1) delete (rnd() < 0.5 ? a : b).habits[id];
    // marcas
    for (let d = 0; d < 30; d++) {
      const date = addDays(TODAY, -d);
      const k = rnd() < 0.55 ? ri(1, 2) : 0;
      for (let i = 0; i < k; i++) {
        const mid = hex();
        const m = { habit: id, date, t: baseT + ri(0, 100000) };
        const where = rnd();
        if (where < 0.4) a.marks[mid] = m;
        else if (where < 0.8) b.marks[mid] = m;
        else { a.marks[mid] = m; b.marks[mid] = m; }
        if (rnd() < 0.25) {
          const t = baseT + ri(0, 200000);
          const w = rnd();
          if (w < 0.4) a.removed[mid] = t;
          else if (w < 0.8) b.removed[mid] = t;
          else { a.removed[mid] = t; b.removed[mid] = t + ri(0, 3); }
        }
      }
    }
  }
  return { a, b };
}


function jsViews(m) {
  const views = {};
  for (const hb of visibleHabits(m)) {
    views[hb.id] = {
      done: isDone(m, hb.id, TODAY),
      streak: streak(m, hb.id, TODAY),
      week: week7(m, hb.id, TODAY),
    };
  }
  return views;
}

// ---- llamada a Python (asíncrona, con concurrencia limitada) ----
function pyCheck(a, b, today) {
  return new Promise((resolve, reject) => {
    const p = spawn("python3", [PY, "core-check"]);
    let out = "", err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("error", reject);
    p.on("close", (code) => {
      if (code !== 0) return reject(new Error(`Python falló (${code}): ${err.slice(0, 300)}`));
      try { resolve(JSON.parse(out)); } catch (e) { reject(new Error(`salida no JSON: ${out.slice(0, 200)}`)); }
    });
    p.stdin.end(JSON.stringify({ a, b, today }));
  });
}

async function pool(items, limit, fn) {
  let i = 0;
  const res = new Array(items.length);
  await Promise.all(Array.from({ length: limit }, async () => {
    while (i < items.length) { const k = i++; res[k] = await fn(items[k], k); }
  }));
  return res;
}

let failures = 0;
function fail(msg) {
  failures++;
  if (failures <= 15) console.log("FALLO:", msg);
}
function compareViews(js, py, label) {
  const problems = [];
  const ids = new Set([...Object.keys(js), ...Object.keys(py || {})]);
  for (const id of ids) {
    const x = js[id], y = (py || {})[id];
    if (!x || !y) { problems.push(`${id}: vista solo en ${x ? "JS" : "Python"}`); continue; }
    for (const f of ["done", "streak", "week"]) {
      if (JSON.stringify(x[f]) !== JSON.stringify(y[f])) {
        problems.push(`${id}.${f}: JS=${JSON.stringify(x[f])} PY=${JSON.stringify(y[f])}`);
      }
    }
  }
  if (problems.length) fail(`${label}: ${problems.slice(0, 4).join(" | ")}`);
}

// ---- 1. batería de pares, para varias fechas "hoy" ----
let total = 0;
for (const date of DATES) {
  TODAY = date;
  const pairs = Array.from({ length: N_PER_DATE }, genPair);
  await pool(pairs, 8, async ({ a, b }, i) => {
    const m = merge(a, b);
    try {
      const py = await pyCheck(a, b, date);
      if (py.merged_canon !== canon(m)) fail(`${date} #${i}: merged_canon difiere`);
      compareViews(jsViews(m), py.views, `${date} #${i}`);
    } catch (e) { fail(`${date} #${i}: ${e.message}`); }
    total++;
  });
}
console.log(`pares: ${total} (${DATES.length} fechas)`);

// ---- 2. tríos con desfases de reloj ----
const SKEWS = [0, 7200000, -7200000, 86400000, -86400000];
function genTrio() {
  const created = addDays(TODAY, -ri(5, 40));
  const ids = Array.from({ length: ri(2, 4) }, hex);
  const reps = [0, 1, 2].map(() => ({ doc: { version: 2, habits: {}, marks: {}, removed: {} }, skew: pick(SKEWS) }));
  const baseT = 1766000000000;
  for (const id of ids) {
    const base = randHabit(created, baseT);
    for (const r of reps) {
      if (rnd() < 0.85) r.doc.habits[id] = { ...base, ...(rnd() < 0.6 ? randHabit(created, 0) : {}), created, updatedAt: baseT + ri(0, 4) * 1000 + r.skew };
    }
    for (let d = 0; d < 20; d++) {
      if (rnd() > 0.5) continue;
      const mid = hex();
      const owner = pick(reps);
      const m = { habit: id, date: addDays(TODAY, -d), t: baseT + ri(0, 100000) + owner.skew };
      for (const r of reps) if (r === owner || rnd() < 0.5) r.doc.marks[mid] = m;
      if (rnd() < 0.3) {
        const rem = pick(reps);
        rem.doc.removed[mid] = baseT + ri(0, 200000) + rem.skew;
        if (rnd() < 0.3) pick(reps).doc.removed[mid] = baseT + ri(0, 200000) + pick(reps).skew;
      }
    }
  }
  return reps.map((r) => r.doc);
}

TODAY = "2026-12-18";
let trioFails = 0;
const trios = Array.from({ length: N_TRIOS }, genTrio);
await pool(trios, 8, async ([a, b, c], i) => {
  const cn = (x) => canon(x);
  const ab = merge(a, b), bc = merge(b, c);
  const left = merge(ab, c), right = merge(a, bc);
  const checks = [
    ["conmutativa", cn(ab) === cn(merge(b, a))],
    ["asociativa", cn(left) === cn(right)],
    ["permutada", cn(left) === cn(merge(merge(c, a), b))],
    ["idempotente", cn(merge(left, left)) === cn(left) && cn(merge(a, a)) === cn(a)],
  ];
  for (const [nombre, ok] of checks) if (!ok) { trioFails++; fail(`trío #${i}: merge no ${nombre} en JS`); }
  try {
    const p1 = await pyCheck(a, b, TODAY);
    const p2 = await pyCheck(JSON.parse(p1.merged_canon), c, TODAY);
    if (p2.merged_canon !== cn(left)) { trioFails++; fail(`trío #${i}: Python merge(merge(a,b),c) difiere de JS`); }
    compareViews(jsViews(left), p2.views, `trío #${i}`);
  } catch (e) { trioFails++; fail(`trío #${i}: ${e.message}`); }
});
console.log(`tríos: ${N_TRIOS}, fallos: ${trioFails}`);

// ---- 3. ráfaga cruzada teléfono/PC: marcar -> desmarcar -> marcar ----
{
  const H = "aaaaaaaaaaaa", D = TODAY;
  let phone = addHabit(emptyDoc(), { name: "Ráfaga" }, { id: H, today: addDays(D, -10), now: 1000 });
  let pc = phone;
  const sync2 = async (label) => {
    const m = merge(phone, pc);
    const py = await pyCheck(phone, pc, D);
    if (py.merged_canon !== canon(m)) fail(`ráfaga ${label}: canon difiere`);
    compareViews(jsViews(m), py.views, `ráfaga ${label}`);
    phone = m; pc = JSON.parse(py.merged_canon);
    if (canon(phone) !== canon(pc)) fail(`ráfaga ${label}: réplicas distintas`);
    return py;
  };
  await sync2("alta");
  phone = mark(phone, H, D, 2000, "b00000000001");   // teléfono marca
  await sync2("tras marcar");
  pc = unmark(pc, H, D, 3000);                       // PC desmarca
  await sync2("tras desmarcar");
  phone = mark(phone, H, D, 4000, "b00000000002");   // teléfono vuelve a marcar...
  pc = mark(pc, H, D, 4001, "b00000000003");         // ...y PC también, sin sincronizar entre medias
  const fin = await sync2("final");
  if (!fin.views[H].done || !isDone(merge(phone, pc), H, D)) fail("ráfaga: el resultado final debía ser hecho");
  console.log("ráfaga cruzada: ok (resultado final = hecho)");
}

// ---- 4. campos desconocidos se preservan ----
{
  const a = emptyDoc(), b = emptyDoc();
  a.habits.h1 = { name: "A", time: "", days: [1], created: "2026-01-01", updatedAt: 10, deleted: false, futuro: { x: [1, "ñ"] } };
  b.habits.h1 = { name: "B", time: "", days: [1], created: "2026-01-01", updatedAt: 5, deleted: false, otro: 1 };
  b.habits.h2 = { name: "C", time: "", days: [2], created: "2026-01-01", updatedAt: 1, deleted: false, extra: "z" };
  a.marks.m1 = { habit: "h1", date: "2026-02-01", t: 1, nota: "hola", meta: { k: 1 } };
  b.marks.m2 = { habit: "h2", date: "2026-02-02", t: 2, color: "rojo" };
  const m = merge(a, b);
  const py = await pyCheck(a, b, TODAY);
  const pm = JSON.parse(py.merged_canon);
  for (const [lang, d] of [["JS", m], ["Python", pm]]) {
    const ok = d.habits.h1.futuro && d.habits.h1.futuro.x[1] === "ñ" && d.habits.h2.extra === "z"
      && d.marks.m1.nota === "hola" && d.marks.m1.meta.k === 1 && d.marks.m2.color === "rojo";
    if (!ok) fail(`campos desconocidos perdidos en ${lang}`);
  }
  if (py.merged_canon !== canon(m)) fail("campos desconocidos: canon difiere");
  console.log("campos desconocidos: preservados en JS y Python");
}

// ---- 5. rendimiento: 10 hábitos x 5 años = 18.250 marcas ----
{
  TODAY = "2026-12-18";
  const a = emptyDoc(), b = emptyDoc();
  const ids = Array.from({ length: 10 }, (_, i) => String(i).padStart(12, "a"));
  let k = 0;
  for (const id of ids) {
    const h = { name: `Hábito ${id}`, time: "", days: [1, 2, 3, 4, 5, 6, 7], created: addDays(TODAY, -1825), updatedAt: 1, deleted: false };
    a.habits[id] = h; b.habits[id] = h;
    for (let d = 0; d < 1825; d++) {
      const mid = (k++).toString(16).padStart(12, "0");
      const mk = { habit: id, date: addDays(TODAY, -d), t: 1766000000000 + k };
      (k % 2 ? a : b).marks[mid] = mk;
      if (k % 3 === 0) (k % 2 ? b : a).marks[mid] = mk;
    }
  }
  const t0 = performance.now();
  const m = merge(a, b);
  const views = jsViews(m);
  const jsMs = performance.now() - t0;
  const nMarks = Object.keys(m.marks).length;
  const t1 = performance.now();
  const py = await pyCheck(a, b, TODAY);
  const pyMs = performance.now() - t1;
  if (nMarks !== 18250) fail(`rendimiento: se esperaban 18250 marcas y hay ${nMarks}`);
  if (py.merged_canon !== canon(m)) fail("rendimiento: canon difiere");
  compareViews(views, py.views, "rendimiento");
  console.log(`rendimiento (${nMarks} marcas): JS merge+racha+7d = ${jsMs.toFixed(0)} ms (límite 1000); Python core-check = ${pyMs.toFixed(0)} ms (límite 2000)`);
  if (jsMs >= 1000) fail("rendimiento: JS supera 1 s");
  if (pyMs >= 2000) fail("rendimiento: Python supera 2 s");
}

console.log(failures ? `\n${failures} fallos` : "\nTodo coincide: JS y Python");
process.exit(failures ? 1 : 0);
