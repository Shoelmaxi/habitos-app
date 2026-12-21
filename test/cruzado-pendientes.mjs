// Prueba cruzada pendientes.js (JS) vs plugin de escritorio (Python): node test/cruzado-pendientes.mjs
// Compara canon(merge) y las vistas con `tasks core-check` (stdin {"a","b","today"}).
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { validate, merge, canon, viewIds, addDays } from "../pendientes.js";

const PY = process.env.TASKS_PY || path.join(os.homedir(), "Documentos/ryoku-plugins/pendientes/bin/tasks");
const TODAYS = ["2026-04-04", "2026-04-05", "2026-04-06", "2026-09-05", "2026-12-27", "2026-12-31", "2028-02-29", "2027-01-01"];
const N_PER_DATE = Number(process.env.N || 200);

// PRNG determinista
let seed = Number(process.env.SEED || 20261221);
function rnd() {
  seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const ri = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const pick = (arr) => arr[ri(0, arr.length - 1)];

const IDS = ["aaaaaaaaaaaa", "bbbbbbbbbbbb", "0123456789ab", "ffffffffffff", "00000000000f", "cafecafecafe"];
const TEXTS = ["Llamar", "llamar", "Ñandú", "😀 fiesta", "￿", "x", "\u0085x", " ", " con espacios ", "a\nb", "z", "Z", "ñ", "日本語", "x퟿y"];
const TAGS = ["", "", "casa", "😀", "ñ", "￿"];
const STAMPS = [0, 1, 2, 3, 1766000000000, 1766000000001, 2 ** 53 - 1];
let TODAY = TODAYS[0];

function rTask() {
  if (rnd() < 0.18) return { deleted: true, deletedAt: pick(STAMPS) };
  const t = {
    text: pick(TEXTS), due: rnd() < 0.2 ? "" : addDays(TODAY, ri(-9, 12)), prio: pick(["alta", "media", "baja"]), tag: pick(TAGS),
    createdAt: pick(STAMPS), updatedAt: pick(STAMPS.slice(0, 5)), done: rnd() < 0.4, doneAt: pick(STAMPS.slice(0, 5)),
  };
  if (rnd() < 0.1) t.extra = pick([1, "x", null, [1], { y: 2 }]);
  if (rnd() < 0.05) t.deleted = pick([false, 0, "true", null]);
  return t;
}
function rDoc() {
  const d = { version: 2, tasks: {} };
  for (const id of IDS) if (rnd() < 0.7) d.tasks[id] = rTask();
  return d;
}
// Una mutación que vuelve inválido un documento.
function corrupt(d) {
  const x = JSON.parse(JSON.stringify(d));
  const ids = Object.keys(x.tasks).filter((k) => !x.tasks[k].deleted);
  const id = ids.length ? pick(ids) : null;
  const cases = [
    () => { x.version = 3; }, () => { x.version = 1; }, () => { x.version = "2"; }, () => { x.version = 2.5; }, () => { x.version = true; },
    () => { delete x.version; }, () => { x.tasks = []; }, () => { delete x.tasks; }, () => { x.tasks = "x"; },
    () => { x.tasks["zzzzzzzzzzzz"] = x.tasks[id] || { deleted: true, deletedAt: 1 }; },
    () => { x.tasks["AAAAAAAAAAAA"] = { deleted: true, deletedAt: 1 }; },
    () => { x.tasks["aaaaaaaaaaaa\n"] = { deleted: true, deletedAt: 1 }; },
    () => { x.tasks["bbbbbbbbbbbb"] = 5; },
    () => { x.tasks["bbbbbbbbbbbb"] = { deleted: true }; },
    () => { x.tasks["bbbbbbbbbbbb"] = { deleted: true, deletedAt: true }; },
    () => { x.tasks["bbbbbbbbbbbb"] = { deleted: true, deletedAt: -1 }; },
    () => { x.tasks["bbbbbbbbbbbb"] = { deleted: true, deletedAt: 1.5 }; },
    ...(id ? [
      () => { x.tasks[id].due = "2026-02-30"; }, () => { x.tasks[id].due = "2026-13-01"; }, () => { x.tasks[id].due = "2026-1-01"; },
      () => { x.tasks[id].due = null; }, () => { x.tasks[id].due = "2100-02-29"; },
      () => { x.tasks[id].done = 1; }, () => { x.tasks[id].done = "false"; }, () => { x.tasks[id].createdAt = true; },
      () => { x.tasks[id].updatedAt = 1.5; }, () => { x.tasks[id].doneAt = -1; }, () => { x.tasks[id].doneAt = null; },
      () => { x.tasks[id].updatedAt = 2 ** 53; }, () => { x.tasks[id].prio = "urgente"; }, () => { x.tasks[id].text = "  \n\t "; },
      () => { x.tasks[id].text = "a\ud800b"; }, () => { x.tasks[id].tag = "\udc00"; }, () => { x.tasks[id].text = 5; },
      () => { delete x.tasks[id].tag; }, () => { delete x.tasks[id].doneAt; }, () => { x.tasks[id].tag = null; },
    ] : []),
  ];
  pick(cases)();
  return x;
}

function pyCheck(a, b, today) {
  return new Promise((resolve, reject) => {
    const p = spawn("python3", [PY, "core-check"]);
    let out = "", err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("error", reject);
    p.on("close", (code) => {
      if (code !== 0) return reject(new Error(`core-check falló (${code}): ${err.slice(0, 300)}`));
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

// Lado JS: validar a completo y luego b, igual que el contrato.
function jsExpected(a, b, today) {
  const ra = validate(a);
  if (!ra.ok) return { error: ra.error };
  const rb = validate(b);
  if (!rb.ok) return { error: rb.error };
  return { merged_canon: canon(merge(ra.doc, rb.doc)), views: viewIds(merge(ra.doc, rb.doc), today) };
}

if (!existsSync(PY)) {
  console.log(`No existe ${PY}: prueba lista pero no ejecutada (el plugin aún no está).`);
  process.exit(2);
}
try {
  const probe = await pyCheck({ version: 2, tasks: {} }, { version: 2, tasks: {} }, TODAYS[0]);
  if (!probe || typeof probe.merged_canon !== "string") throw new Error("respuesta inesperada: " + JSON.stringify(probe));
} catch (e) {
  console.log(`'${PY} core-check' no está listo todavía (${e.message}). Prueba no ejecutada.`);
  process.exit(2);
}

let failures = 0;
const fail = (msg) => { failures++; if (failures <= 15) console.log("FALLO:", msg); };
let total = 0, invalid = 0;

for (const today of TODAYS) {
  TODAY = today;
  const cases = [];
  for (let i = 0; i < N_PER_DATE; i++) {
    let a = rDoc(), b = rDoc();
    // empates frecuentes: b parte de a con retoques
    if (rnd() < 0.5) {
      b = JSON.parse(JSON.stringify(a));
      for (const id of Object.keys(b.tasks)) if (rnd() < 0.5 && !b.tasks[id].deleted) Object.assign(b.tasks[id], { text: pick(TEXTS), tag: pick(TAGS) });
      for (const id of IDS) if (rnd() < 0.2) b.tasks[id] = rTask();
    }
    const r = rnd();
    if (r < 0.12) a = corrupt(a);
    else if (r < 0.24) b = corrupt(b);
    else if (r < 0.28) { a = corrupt(a); b = corrupt(b); }
    cases.push({ a, b });
  }
  await pool(cases, 8, async ({ a, b }) => {
    total++;
    const js = jsExpected(a, b, today);
    if (js.error) invalid++;
    let py;
    try { py = await pyCheck(a, b, today); } catch (e) { return fail(e.message); }
    if (js.error || py.error) {
      if (js.error !== py.error) fail(`error distinto: JS=${js.error} PY=${py.error} (${today}) a=${JSON.stringify(a).slice(0, 300)} b=${JSON.stringify(b).slice(0, 300)}`);
      return;
    }
    if (py.merged_canon !== js.merged_canon) {
      return fail(`canon difiere (${today})\n JS=${js.merged_canon.slice(0, 300)}\n PY=${String(py.merged_canon).slice(0, 300)}\n a=${JSON.stringify(a).slice(0, 400)}\n b=${JSON.stringify(b).slice(0, 400)}`);
    }
    for (const k of Object.keys(js.views)) {
      if (JSON.stringify(js.views[k]) !== JSON.stringify((py.views || {})[k])) fail(`vista ${k} difiere (${today}): JS=${js.views[k]} PY=${(py.views || {})[k]}`);
    }
  });
  console.log(`${today}: ${N_PER_DATE} casos`);
}
console.log(`${total} casos (${invalid} con documento inválido)`);
console.log(failures ? `\n${failures} fallos` : "\nTodo coincide: JS y Python");
process.exit(failures ? 1 : 0);
