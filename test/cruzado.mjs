// Prueba cruzada core.js (JS) vs escritorio (Python): node test/cruzado.mjs
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { merge, canon, isDone, streak, week7, addDays, visibleHabits } from "../core.js";

const PY = "/home/maxi/Documentos/ryoku-plugins/habitos/bin/habitos";
const TODAY = "2026-12-18";
const N = 300;

if (!existsSync(PY)) {
  console.log(`No existe ${PY}: prueba lista pero no ejecutada.`);
  process.exit(2);
}

// PRNG determinista (mulberry32) para que los fallos sean reproducibles.
let seed = Number(process.env.SEED || 12345);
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

let diffs = 0;
for (let i = 0; i < N; i++) {
  const { a, b } = genPair();
  const m = merge(a, b);
  const js = { merged_canon: canon(m), views: jsViews(m) };
  const r = spawnSync("python3", [PY, "core-check"], {
    input: JSON.stringify({ a, b, today: TODAY }),
    encoding: "utf8",
  });
  if (r.status !== 0) {
    console.log(`#${i}: Python falló (${r.status}): ${(r.stderr || "").slice(0, 300)}`);
    diffs++;
    if (diffs > 5) break;
    continue;
  }
  let py;
  try { py = JSON.parse(r.stdout); } catch (e) {
    console.log(`#${i}: salida de Python no es JSON: ${r.stdout.slice(0, 200)}`);
    diffs++;
    continue;
  }
  const problems = [];
  if (py.merged_canon !== js.merged_canon) problems.push("merged_canon difiere");
  const ids = new Set([...Object.keys(js.views), ...Object.keys(py.views || {})]);
  for (const id of ids) {
    const x = js.views[id], y = (py.views || {})[id];
    if (!x || !y) { problems.push(`${id}: vista solo en ${x ? "JS" : "Python"}`); continue; }
    for (const f of ["done", "streak", "week"]) {
      if (JSON.stringify(x[f]) !== JSON.stringify(y[f])) {
        problems.push(`${id}.${f}: JS=${JSON.stringify(x[f])} PY=${JSON.stringify(y[f])}`);
      }
    }
  }
  if (problems.length) {
    diffs++;
    console.log(`#${i}: ${problems.slice(0, 5).join(" | ")}`);
    if (diffs > 5) break;
  }
}
console.log(diffs ? `\n${diffs} pares con diferencias` : `\n${N} pares: JS y Python coinciden`);
process.exit(diffs ? 1 : 0);
