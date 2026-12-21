import assert from "node:assert/strict";
import * as P from "../pendientes.js";
import { SyncError, syncDoc, b64encode, HABITS_FILE } from "../sync.js";
import { emptyDoc as habitsEmpty, mark, addHabit } from "../core.js";
import {
  PENDIENTES_FILE, syncPendientes, loadLocal, saveLocal, KEY_PDOC,
} from "../pendientes-sync.js";

let n = 0;
const pending = [];
function t(name, fn) {
  const r = fn();
  if (r && typeof r.then === "function") {
    pending.push(r.then(() => { n++; console.log("ok  -", name); }));
    return;
  }
  n++;
  console.log("ok  -", name);
}

// PRNG determinista
let seed = Number(process.env.SEED || 20261221);
function rnd() {
  seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
  let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
  return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
}
const ri = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const pick = (arr) => arr[ri(0, arr.length - 1)];

const live = (o = {}) => ({
  text: "x", due: "", prio: "media", tag: "", createdAt: 10, updatedAt: 10, done: false, doneAt: 0, ...o,
});
const tomb = (at) => ({ deleted: true, deletedAt: at });
const doc = (tasks) => ({ version: 2, tasks });
const ID = (c) => c.repeat(12);

// ---- canon / ids ----
t("canon: claves ordenadas, sin espacios, UTF-8 directo", () => {
  assert.equal(P.canon(P.emptyDoc()), '{"tasks":{},"version":2}');
  assert.equal(P.canon(doc({ [ID("a")]: live({ text: "ñ😀" }) })),
    '{"tasks":{"aaaaaaaaaaaa":{"createdAt":10,"done":false,"doneAt":0,"due":"","prio":"media","tag":"","text":"ñ😀","updatedAt":10}},"version":2}');
});

// ---- texto ----
t("cleanText: saltos de línea a espacio, recorta solo 4 espacios, cuenta puntos de código", () => {
  assert.equal(P.cleanText("  a\r\nb\nc\rd \t\n", 500, true), "a b c d");
  assert.equal(P.cleanText(" x\u0085", 500, true), " x\u0085", "NBSP y U+0085 no son espacio");
  assert.equal(P.cleanText(" ", 500, true), " ");
  assert.equal(P.cleanText("   ", 500, true), null);
  assert.equal(P.cleanText("   ", 40, false), "");
  assert.equal(P.cleanText("😀".repeat(500), 500, true).length, 1000);
  assert.equal(P.cleanText("😀".repeat(501), 500, true), null);
  assert.equal(P.cleanText("a".repeat(41), 40, false), null);
  assert.equal(P.cleanText("a\ud800b", 500, true), null, "sustituto suelto");
  assert.equal(P.cleanText("a\udc00", 500, true), null);
  assert.equal(P.cleanText("\udc00\ud800", 500, true), null, "orden invertido");
  assert.equal(P.cleanText("a￾b￿", 500, true), "a￾b￿", "U+FFFF es válido");
  assert.equal(P.cleanText(5, 500, true), null);
});

// ---- fechas ----
t("validDate: calendario real", () => {
  for (const ok of ["2026-12-31", "2028-02-29", "0001-01-01", "9999-12-31", "2000-02-29"]) assert.ok(P.validDate(ok), ok);
  for (const bad of ["2026-02-29", "2100-02-29", "2026-13-01", "2026-00-10", "2026-04-31", "2026-1-01", "0000-01-01", "2026-12-31\n",
    " 2026-12-31", "２０２６-12-31", "2026-12-32", "2026/12/31", "", 20261231, null, "2026-12-3a", "+026-12-31"]) {
    assert.ok(!P.validDate(bad), String(bad));
  }
});
t("isoWeekday, addDays y finSemana", () => {
  assert.equal(P.isoWeekday("2026-12-21"), 1);
  assert.equal(P.isoWeekday("2026-12-27"), 7);
  assert.equal(P.isoWeekday("1970-01-01"), 4);
  assert.equal(P.isoWeekday("0001-01-01"), 1);
  assert.equal(P.finSemana("2026-12-21"), "2026-12-27");
  assert.equal(P.finSemana("2026-12-27"), "2026-12-27", "domingo = hoy");
  assert.equal(P.finSemana("2026-12-26"), "2026-12-27");
  assert.equal(P.finSemana("2026-12-30"), "2027-01-03");
  assert.equal(P.addDays("2028-02-28", 1), "2028-02-29");
  assert.equal(P.addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(P.addDays("0050-03-01", -1), "0050-02-28");
  assert.equal(P.addDays("9999-12-31", 5), "9999-12-31", "acotado");
  for (let i = 0; i < 2000; i++) {
    const y = ri(1, 9999), m = ri(1, 12), d = ri(1, 28);
    const s = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    if (y === 1 || y === 9999) continue;
    const dt = new Date(Date.UTC(2000, m - 1, d)); dt.setUTCFullYear(y);
    const w = dt.getUTCDay() === 0 ? 7 : dt.getUTCDay();
    assert.equal(P.isoWeekday(s), w, s);
    assert.equal(P.addDays(P.addDays(s, 400), -400), s);
  }
});

// ---- validación ----
const okDoc = (tasks) => ({ version: 2, tasks });
const bad = (raw, error = "remote") => {
  const r = P.validate(raw);
  assert.equal(r.ok, false, JSON.stringify(raw));
  assert.equal(r.error, error);
};
t("validate: raíz, version, tasks", () => {
  assert.ok(P.validate(okDoc({})).ok);
  for (const r of [null, [], 5, "x", true]) bad(r);
  bad({ tasks: {} });
  bad({ version: 1, tasks: {} });
  bad({ version: "2", tasks: {} });
  bad({ version: true, tasks: {} });
  bad({ version: 2.5, tasks: {} }, "version");
  bad({ version: 1.5, tasks: {} });
  bad({ version: -3, tasks: {} });
  bad({ version: 3, tasks: {} }, "version");
  bad({ version: 2.5e0 + 1, tasks: {} }, "version");
  bad({ version: 1e9 }, "version");
  bad({ version: 2 });
  bad({ version: 2, tasks: [] });
  bad({ version: 2, tasks: null });
  assert.ok(P.validate({ version: 2, tasks: {}, extra: 1 }).ok);
});
t("validate: claves", () => {
  for (const k of ["a", "A".repeat(12), "aaaaaaaaaaaag", "aaaaaaaaaaa", "aaaaaaaaaaaa\n", "ñaaaaaaaaaaa", "AAAAAAAAAAAA"]) {
    bad(okDoc({ [k]: live() }));
  }
});
t("validate: entradas vivas", () => {
  const v = (o) => P.validate(okDoc({ [ID("a")]: o }));
  assert.ok(v(live()).ok);
  bad(okDoc({ [ID("a")]: 5 }));
  bad(okDoc({ [ID("a")]: [] }));
  bad(okDoc({ [ID("a")]: null }));
  for (const k of Object.keys(live())) {
    const o = live(); delete o[k];
    assert.ok(!v(o).ok, `falta ${k}`);
  }
  const casos = [
    { text: 5 }, { text: "" }, { text: " \t\r\n " }, { tag: 5 }, { tag: null }, { prio: "urgente" }, { prio: "Alta" }, { prio: 1 },
    { due: "2026-02-30" }, { due: "2026-2-3" }, { due: "x" }, { due: null }, { due: 20261231 },
    { done: 0 }, { done: "true" }, { done: null }, { createdAt: "1" }, { createdAt: -1 }, { createdAt: 1.5 }, { createdAt: true },
    { updatedAt: 2 ** 53 }, { updatedAt: null }, { doneAt: false }, { doneAt: NaN }, { doneAt: Infinity },
    { text: "a\ud800" }, { tag: "\udfffx" },
  ];
  for (const c of casos) assert.ok(!v(live(c)).ok, JSON.stringify(c));
  // válidos que podrían parecer raros
  for (const c of [{ text: "\u0085" }, { text: " " }, { text: "a".repeat(600) }, { tag: "b".repeat(100) }, { text: "ñ😀￿" },
    { createdAt: 2 ** 53 - 1 }, { updatedAt: 0 }, { doneAt: 1e3 }, { due: "2028-02-29" }, { text: "a\nb" }, { text: " a " }]) {
    assert.ok(v(live(c)).ok, JSON.stringify(c));
  }
  assert.equal(P.validate(okDoc({ [ID("a")]: live({ text: " a\n" }) })).doc.tasks[ID("a")].text, " a\n", "al leer no se toca el texto");
});
t("validate: lápidas, deleted estricto y campos extra", () => {
  const ok = (e) => P.validate(okDoc({ [ID("a")]: e }));
  assert.deepEqual(ok({ deleted: true, deletedAt: 5, text: "x", zzz: 1 }).doc.tasks[ID("a")], { deleted: true, deletedAt: 5 });
  assert.ok(!ok({ deleted: true }).ok);
  assert.ok(!ok({ deleted: true, deletedAt: "5" }).ok);
  assert.ok(!ok({ deleted: true, deletedAt: -1 }).ok);
  assert.ok(!ok({ deleted: true, deletedAt: 1.5 }).ok);
  assert.ok(!ok({ ...live(), deleted: true }).ok, "deleted:true sin deletedAt, aunque sea viva");
  assert.equal(ok({ deleted: true, deletedAt: 1e3 }).doc.tasks[ID("a")].deletedAt, 1000);
  for (const d of [false, 1, "true", null, [], {}, 0]) {
    const r = ok({ ...live(), deleted: d, extra: "x" });
    assert.ok(r.ok, `deleted=${JSON.stringify(d)} se ignora`);
    assert.deepEqual(r.doc.tasks[ID("a")], live());
  }
});
t("parseText: JSON estricto", () => {
  assert.equal(P.parseText('{"version":2,"tasks":{}}').ok, true);
  for (const s of ["", "{", "NaN", '{"version":NaN,"tasks":{}}', '{"version":2,"tasks":{"aaaaaaaaaaaa":{"deleted":true,"deletedAt":Infinity}}}', "[]", "null", "{'a':1}"]) {
    assert.equal(P.parseText(s).ok, false, s);
  }
  assert.equal(P.parseText('{"version":2,"tasks":{"aaaaaaaaaaaa":{"deleted":true,"deletedAt":1e3}}}').ok, true);
  assert.equal(P.parseText('{"version":2,"tasks":{"aaaaaaaaaaaa":' + JSON.stringify(live({ text: "\ud800" })) + "}}").ok, false);
  assert.equal(P.parseText('{"version":2,"tasks":{"aaaaaaaaaaaa":{"text":"\\ud800","due":"","prio":"media","tag":"","createdAt":1,"updatedAt":1,"done":false,"doneAt":0}}}').ok, false);
  assert.equal(P.parseText('{"version":3}').error, "version");
});

// ---- fusión ----
t("merge: solo en un lado, lápida gana, deletedAt máximo", () => {
  const a = doc({ [ID("a")]: live(), [ID("b")]: live({ text: "b" }) });
  const b = doc({ [ID("a")]: tomb(50), [ID("c")]: live({ text: "c" }) });
  const m = P.merge(a, b);
  assert.deepEqual(m.tasks[ID("a")], tomb(50));
  assert.equal(m.tasks[ID("b")].text, "b");
  assert.equal(m.tasks[ID("c")].text, "c");
  assert.deepEqual(P.merge(doc({ [ID("a")]: tomb(10) }), doc({ [ID("a")]: tomb(30) })).tasks[ID("a")], tomb(30));
  // borrar gana aunque el otro lado editara después
  assert.deepEqual(P.merge(doc({ [ID("a")]: tomb(5) }), doc({ [ID("a")]: live({ updatedAt: 999 }) })).tasks[ID("a")], tomb(5));
});
t("merge: tres grupos independientes", () => {
  const a = live({ text: "viejo", updatedAt: 10, done: false, doneAt: 0, createdAt: 7 });
  const b = live({ text: "nuevo", updatedAt: 20, done: true, doneAt: 15, createdAt: 3 });
  assert.deepEqual(P.merge(doc({ [ID("a")]: a }), doc({ [ID("a")]: b })).tasks[ID("a")],
    live({ text: "nuevo", updatedAt: 20, done: true, doneAt: 15, createdAt: 3 }));
  // editar texto en uno y marcar en el otro conserva ambos
  const e = live({ text: "editado", updatedAt: 30 });
  const k = live({ done: true, doneAt: 31 });
  const r = P.merge(doc({ [ID("a")]: e }), doc({ [ID("a")]: k })).tasks[ID("a")];
  assert.equal(r.text, "editado"); assert.equal(r.done, true); assert.equal(r.doneAt, 31);
  // contenido: nunca mezcla text de uno con due del otro
  const p1 = live({ text: "A", due: "2026-01-01", updatedAt: 5 });
  const p2 = live({ text: "B", due: "2026-02-02", updatedAt: 5 });
  const r2 = P.merge(doc({ [ID("a")]: p1 }), doc({ [ID("a")]: p2 })).tasks[ID("a")];
  assert.ok((r2.text === "A" && r2.due === "2026-01-01") || (r2.text === "B" && r2.due === "2026-02-02"));
  assert.equal(r2.text, "B", "empate: gana el canon mayor");
  // estado: empate de doneAt -> done:true
  const s = P.merge(doc({ [ID("a")]: live({ done: true, doneAt: 9 }) }), doc({ [ID("a")]: live({ done: false, doneAt: 9 }) })).tasks[ID("a")];
  assert.equal(s.done, true);
});
t("merge: desempate por puntos de código, no por UTF-16", () => {
  // U+FFFF (unidad 0xFFFF) vs U+1F600 (surrogates 0xD83D): en UTF-16 gana "😀"... en puntos de código gana U+FFFF? No: 0x1F600 > 0xFFFF.
  const x = live({ text: "￿", updatedAt: 5 });
  const y = live({ text: "😀", updatedAt: 5 });
  assert.equal(P.cmpCP("😀", "￿"), 1);
  assert.ok("😀" < "￿", "con < de JS el orden sería el contrario");
  assert.equal(P.merge(doc({ [ID("a")]: x }), doc({ [ID("a")]: y })).tasks[ID("a")].text, "😀");
  assert.equal(P.merge(doc({ [ID("a")]: y }), doc({ [ID("a")]: x })).tasks[ID("a")].text, "😀");
  assert.equal(P.cmpCP("ab", "a"), 1); assert.equal(P.cmpCP("a", "ab"), -1); assert.equal(P.cmpCP("é", "é"), 0);
});

const POOL_TEXT = ["a", "b", "ñ", "😀", "￿", "", "a b"];
function rTask() {
  if (rnd() < 0.2) return tomb(ri(0, 3));
  return live({
    text: pick(POOL_TEXT), due: pick(["", "2026-12-21", "2026-12-22", "2026-12-28"]), prio: pick(P.PRIOS), tag: pick(["", "x", "😀"]),
    createdAt: ri(0, 3), updatedAt: ri(0, 2), done: rnd() < 0.5, doneAt: ri(0, 2),
  });
}
function rDoc() {
  const d = emptyD();
  const ids = ["aaaaaaaaaaaa", "bbbbbbbbbbbb", "cccccccccccc", "dddddddddddd"];
  for (const id of ids) if (rnd() < 0.7) d.tasks[id] = rTask();
  return d;
}
const emptyD = () => P.emptyDoc();
t("merge: propiedades sobre miles de tríos con empates", () => {
  const C = P.canon;
  for (let i = 0; i < 6000; i++) {
    const a = rDoc(), b = rDoc(), c = rDoc();
    const ab = P.merge(a, b);
    assert.equal(C(ab), C(P.merge(b, a)), "conmutativa");
    assert.equal(C(P.merge(ab, c)), C(P.merge(a, P.merge(b, c))), "asociativa");
    assert.equal(C(P.merge(a, a)), C(a), "idempotente");
    assert.equal(C(P.merge(ab, a)), C(ab), "absorbe");
    assert.ok(P.validate(JSON.parse(C(ab))).ok, "el resultado valida");
    for (const [id, x] of Object.entries(a.tasks)) {
      if (x.deleted) assert.equal(ab.tasks[id].deleted, true, "borrar gana");
    }
  }
});

// ---- acciones ----
t("addTask: sellos, validación, ids nuevos", () => {
  const r = P.addTask(P.emptyDoc(), { text: "  Llamar\nal dentista ", due: "2026-12-24", prio: "alta", tag: " salud " }, { now: 1000 });
  assert.ok(r.changed && /^[0-9a-f]{12}$/.test(r.id));
  assert.deepEqual(r.doc.tasks[r.id], { text: "Llamar al dentista", due: "2026-12-24", prio: "alta", tag: "salud", createdAt: 1000, updatedAt: 1000, done: false, doneAt: 0 });
  assert.equal(P.validate(r.doc).ok, true);
  const d = P.addTask(P.emptyDoc(), { text: "x" }, { now: 5 });
  assert.equal(d.doc.tasks[d.id].prio, "media");
  assert.equal(d.doc.tasks[d.id].due, "");
  for (const [f, e] of [[{ text: " " }, "text"], [{ text: "a", due: "2026-02-30" }, "due"], [{ text: "a", prio: "x" }, "prio"], [{ text: "a", tag: "t".repeat(41) }, "tag"], [{ text: "a\ud800" }, "text"], [{}, "text"]]) {
    const q = P.addTask(P.emptyDoc(), f, { now: 1 });
    assert.equal(q.error, e); assert.equal(q.changed, false);
  }
  const ids = new Set();
  let dd = P.emptyDoc();
  for (let i = 0; i < 300; i++) { const q = P.addTask(dd, { text: "x" }, { now: 1 }); assert.ok(!ids.has(q.id)); ids.add(q.id); dd = q.doc; }
  assert.equal(P.addTask(dd, { text: "x" }, { now: 1, id: [...ids][0] }).error, "id");
  assert.equal(P.addTask(dd, { text: "x" }, { now: 1, id: "ZZ" }).error, "id");
});
t("editTask: sella updatedAt con reloj atrasado y no escribe si nada cambió", () => {
  const d = doc({ [ID("a")]: live({ text: "hola", updatedAt: 5000 }) });
  const same = P.editTask(d, ID("a"), { text: "hola", due: "", prio: "media", tag: "" }, { now: 6000 });
  assert.equal(same.changed, false); assert.equal(same.doc, d);
  assert.equal(P.editTask(d, ID("a"), { text: "  hola\n" }, { now: 6000 }).changed, false, "limpio igual -> sin cambio");
  const e = P.editTask(d, ID("a"), { text: "chao" }, { now: 100 });
  assert.equal(e.doc.tasks[ID("a")].updatedAt, 5001, "max(ahora, anterior+1)");
  assert.equal(e.doc.tasks[ID("a")].createdAt, 10);
  assert.equal(P.editTask(d, ID("a"), { text: "chao" }, { now: 9000 }).doc.tasks[ID("a")].updatedAt, 9000);
  assert.equal(P.editTask(d, ID("a"), { prio: "baja" }, { now: 9000 }).doc.tasks[ID("a")].prio, "baja");
  assert.equal(P.editTask(d, ID("a"), { due: "2026-13-01" }, { now: 1 }).error, "due");
  assert.equal(P.editTask(d, ID("z"), { text: "x" }, { now: 1 }).error, "nofound");
  assert.equal(P.editTask(doc({ [ID("a")]: tomb(1) }), ID("a"), { text: "x" }, { now: 1 }).error, "nofound");
  // un texto largo leído del remoto se puede conservar al editar otro campo
  const big = doc({ [ID("a")]: live({ text: "a".repeat(600) }) });
  assert.equal(P.editTask(big, ID("a"), { text: "a".repeat(600), prio: "alta" }, { now: 99 }).changed, true);
  assert.equal(P.editTask(big, ID("a"), { text: "a".repeat(601) }, { now: 99 }).error, "text");
});
t("setDone: sella doneAt, desmarcar también, sin cambio si ya estaba", () => {
  const d = doc({ [ID("a")]: live() });
  const a = P.setDone(d, ID("a"), true, { now: 700 });
  assert.deepEqual([a.doc.tasks[ID("a")].done, a.doc.tasks[ID("a")].doneAt], [true, 700]);
  assert.equal(P.setDone(a.doc, ID("a"), true, { now: 800 }).changed, false);
  const b = P.setDone(a.doc, ID("a"), false, { now: 10 });
  assert.deepEqual([b.doc.tasks[ID("a")].done, b.doc.tasks[ID("a")].doneAt], [false, 701]);
  assert.equal(b.doc.tasks[ID("a")].updatedAt, 10, "no toca updatedAt");
  assert.equal(P.setDone(d, ID("a"), true, { now: 0 }).doc.tasks[ID("a")].doneAt, 1, "doneAt nunca 0 tras un cambio");
  assert.equal(P.setDone(d, ID("q"), true, { now: 1 }).error, "nofound");
});
t("deleteTask / deleteDone: lápida definitiva", () => {
  const d = doc({ [ID("a")]: live(), [ID("b")]: live({ done: true, doneAt: 5 }), [ID("c")]: live({ done: true, doneAt: 50 }), [ID("d")]: tomb(1) });
  const x = P.deleteTask(d, ID("a"), { now: 77 });
  assert.deepEqual(x.doc.tasks[ID("a")], tomb(77));
  assert.equal(P.deleteTask(x.doc, ID("a"), { now: 99 }).changed, false);
  assert.equal(P.deleteTask(d, ID("zz"), { now: 99 }).changed, false);
  const y = P.deleteDone(d, { now: 88 });
  assert.deepEqual([y.doc.tasks[ID("b")], y.doc.tasks[ID("c")]], [tomb(88), tomb(88)]);
  assert.equal(y.doc.tasks[ID("a")].deleted, undefined);
  assert.equal(y.doc.tasks[ID("d")].deletedAt, 1);
  const g = P.deleteDone(d, { now: 88, olderThan: 10 });
  assert.equal(g.doc.tasks[ID("b")].deleted, true); assert.equal(g.doc.tasks[ID("c")].deleted, undefined);
  assert.equal(P.deleteDone(doc({ [ID("a")]: live() }), { now: 1 }).changed, false);
  assert.equal(d.tasks[ID("b")].deleted, undefined, "puro: no muta la entrada");
});

// ---- vistas ----
t("views: grupos, límites de semana y orden", () => {
  const hoy = "2026-12-23"; // miércoles; finSemana 2026-12-27
  const T = (c, o) => [ID(c), live(o)];
  const d = doc(Object.fromEntries([
    T("1", { due: "2026-12-22" }), T("2", { due: "2026-12-23" }), T("3", { due: "2026-12-27" }), T("4", { due: "2026-12-28" }),
    T("5", { due: "" }), T("6", { due: "2026-12-23", prio: "alta" }), T("7", { due: "2026-12-23", prio: "baja" }),
    T("8", { due: "2026-12-23", createdAt: 1 }), T("9", { due: "2026-12-23", createdAt: 1 }), T("a", { done: true, doneAt: 5, due: "2026-12-23" }),
    T("b", { done: true, doneAt: 9 }), T("c", { done: true, doneAt: 5 }), [ID("d"), tomb(3)], T("e", { due: "" , prio: "alta" }),
  ]));
  const v = P.viewIds(d, hoy);
  assert.deepEqual(v.vencidas, [ID("1")]);
  assert.deepEqual(v.hoy, [ID("6"), ID("8"), ID("9"), ID("2"), ID("7")], "alta, luego createdAt (1,1 → id), luego media createdAt 10, baja");
  assert.deepEqual(v.semana, [ID("3")]);
  assert.deepEqual(v.proximas, [ID("4")]);
  assert.deepEqual(v.sinfecha, [ID("e"), ID("5")]);
  assert.deepEqual(v.hechas, [ID("b"), ID("a"), ID("c")]);
  // domingo: finSemana = hoy
  const dom = P.viewIds(doc({ [ID("1")]: live({ due: "2026-12-27" }), [ID("2")]: live({ due: "2026-12-28" }) }), "2026-12-27");
  assert.deepEqual([dom.hoy, dom.semana, dom.proximas], [[ID("1")], [], [ID("2")]]);
});

// ---- guardado local ----
function fakeStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, m };
}
t("local: vacío si no hay clave; dañado no es vacío y no se pisa", () => {
  assert.equal(loadLocal(fakeStorage()).ok, true);
  for (const txt of ["{", "", '{"version":2}', '{"version":2,"tasks":{"x":1}}']) {
    const st = fakeStorage({ [KEY_PDOC]: txt });
    const l = loadLocal(st);
    assert.equal(l.ok, false, txt);
    const s = saveLocal(st, doc({ [ID("a")]: live() }));
    assert.equal(s.ok, false);
    assert.equal(st.m.get(KEY_PDOC), txt, "no se tocó");
  }
  const nv = loadLocal(fakeStorage({ [KEY_PDOC]: '{"version":3,"tasks":{}}' }));
  assert.equal(nv.ok, false); assert.match(nv.error, /versión nueva/);
});
t("local: guardar fusiona con lo que haya y falla limpio sin espacio", () => {
  const st = fakeStorage({ [KEY_PDOC]: P.canon(doc({ [ID("b")]: live({ text: "otro" }) })) });
  const s = saveLocal(st, doc({ [ID("a")]: live() }));
  assert.ok(s.ok); assert.deepEqual(Object.keys(s.doc.tasks).sort(), [ID("a"), ID("b")]);
  assert.equal(P.canon(loadLocal(st).doc), P.canon(s.doc));
  const lleno = { getItem: () => null, setItem: () => { throw new Error("quota"); } };
  assert.equal(saveLocal(lleno, doc({})).ok, false);
});

// ---- sync con fetch falso ----
const resp = (status, body, headers = {}) => ({
  status, ok: status >= 200 && status < 300,
  headers: { get: (k) => (k.toLowerCase() in headers ? headers[k.toLowerCase()] : null) },
  json: async () => body,
});
const remoteFile = (text, sha = "s1") => resp(200, { content: b64encode(text), sha });
const puts = (f) => f.calls.filter((c) => c.opts.method === "PUT");
function fakeFetch(handler) {
  const calls = [];
  const f = async (url, opts = {}) => { calls.push({ url, opts }); return handler(url, opts, calls); };
  f.calls = calls;
  return f;
}
const rejectsKind = async (p, kind) => {
  try { await p; } catch (e) { assert.ok(e instanceof SyncError); assert.equal(e.kind, kind); return; }
  assert.fail("debía fallar");
};
const bodyDoc = (call) => P.parseText(Buffer.from(JSON.parse(call.opts.body).content, "base64").toString("utf8")).doc;
const mine = () => doc({ [ID("a")]: live({ text: "mía" }) });
const runP = (f, getDoc, setDoc) =>
  syncPendientes({ repo: "u/r", token: "tk", getDoc, setDoc, fetchFn: f, sleep: async () => {} });
function holder(d) { const h = { d, get: () => h.d, set: (x) => { h.d = x; } }; return h; }

t("sync: remoto válido se fusiona, se escribe canónico en pendientes.json", async () => {
  const f = fakeFetch((u, o) => (o.method === "PUT" ? resp(200, {}) : remoteFile(P.canon(doc({ [ID("b")]: live({ text: "otro" }) })))));
  const h = holder(mine());
  const r = await runP(f, h.get, h.set);
  assert.equal(r.wrote, true);
  assert.match(f.calls[0].url, /contents\/pendientes\.json$/);
  assert.equal(puts(f).length, 1);
  assert.equal(JSON.parse(puts(f)[0].opts.body).sha, "s1");
  assert.equal(P.canon(bodyDoc(puts(f)[0])), P.canon(P.merge(mine(), doc({ [ID("b")]: live({ text: "otro" }) }))));
  assert.deepEqual(Object.keys(h.d.tasks).sort(), [ID("a"), ID("b")]);
  assert.equal(r.dirty, false);
});
t("sync: sin cambios no hace PUT", async () => {
  const f = fakeFetch(() => remoteFile(P.canon(mine())));
  const h = holder(mine());
  assert.equal((await runP(f, h.get, h.set)).wrote, false);
  assert.equal(puts(f).length, 0);
});
const damaged = {
  "no es JSON": "{", vacío: "", "raíz arreglo": "[]", "sin tasks": '{"version":2}', "tasks arreglo": '{"version":2,"tasks":[]}',
  "id malo": '{"version":2,"tasks":{"x":{"deleted":true,"deletedAt":1}}}', "texto vacío": JSON.stringify(doc({ [ID("a")]: live({ text: " " }) })),
  "fecha imposible": JSON.stringify(doc({ [ID("a")]: live({ due: "2026-02-30" }) })), NaN: '{"version":NaN,"tasks":{}}',
  "versión 1": '{"version":1,"items":[]}',
};
for (const [nombre, txt] of Object.entries(damaged)) {
  t(`sync: remoto dañado (${nombre}) no escribe ni toca el local`, async () => {
    const f = fakeFetch(() => remoteFile(txt));
    const h = holder(mine());
    let sets = 0;
    await rejectsKind(runP(f, h.get, (x) => { sets++; h.set(x); }), "remoto");
    assert.equal(puts(f).length, 0); assert.equal(sets, 0);
  });
}
t("sync: version > 2 -> version, sin PUT", async () => {
  const f = fakeFetch(() => remoteFile('{"version":3,"tasks":{}}'));
  await rejectsKind(runP(f, () => mine(), () => {}), "version");
  assert.equal(puts(f).length, 0);
});
t("sync: 404 del archivo con repo visible -> vacío sin sha, se escribe", async () => {
  const f = fakeFetch((u, o) => (o.method === "PUT" ? resp(201, {}) : u.endsWith("pendientes.json") ? resp(404, {}) : resp(200, {})));
  const h = holder(mine());
  assert.equal((await runP(f, h.get, h.set)).wrote, true);
  assert.equal("sha" in JSON.parse(puts(f)[0].opts.body), false);
  const g = fakeFetch(() => resp(404, {}));
  await rejectsKind(runP(g, h.get, h.set), "sinacceso");
  assert.equal(puts(g).length, 0);
});
t("sync: 409 reintenta desde el GET con 1 s, 2 s, 4 s y luego falla", async () => {
  const waits = [];
  let gets = 0;
  const f = fakeFetch((u, o) => (o.method === "PUT" ? resp(409, {}) : (gets++, remoteFile("{\"tasks\":{},\"version\":2}", "s" + gets))));
  await rejectsKind(syncPendientes({ repo: "u/r", token: "t", getDoc: mine, setDoc: () => {}, fetchFn: f, sleep: async (ms) => { waits.push(ms); } }), "http");
  assert.deepEqual(waits, [1000, 2000, 4000]);
  assert.equal(gets, 4); assert.equal(puts(f).length, 4);
  assert.equal(JSON.parse(puts(f)[3].opts.body).sha, "s4", "cada intento usa el sha nuevo");
  // 422 y éxito al segundo
  let k = 0;
  const g = fakeFetch((u, o) => (o.method === "PUT" ? (++k === 1 ? resp(422, {}) : resp(200, {})) : remoteFile('{"tasks":{},"version":2}')));
  const h = holder(mine());
  assert.equal((await runP(g, h.get, h.set)).wrote, true);
});
t("sync: cambio local durante la red no se pierde", async () => {
  const h = holder(mine());
  const f = fakeFetch((u, o) => {
    if (o.method === "PUT") {
      // el usuario agrega otra tarea mientras sube
      h.d = P.addTask(h.d, { text: "durante la red" }, { now: 50, id: ID("c") }).doc;
      return resp(200, {});
    }
    return remoteFile('{"tasks":{},"version":2}');
  });
  const r = await runP(f, h.get, h.set);
  assert.ok(ID("c") in h.d.tasks && ID("a") in h.d.tasks, "ambas tareas siguen");
  assert.equal(r.dirty, true, "queda algo por subir");
  // y la segunda pasada la sube
  const f2 = fakeFetch((u, o) => (o.method === "PUT" ? resp(200, {}) : remoteFile(P.canon(mine()))));
  assert.equal((await runP(f2, h.get, h.set)).wrote, true);
  assert.ok(ID("c") in bodyDoc(puts(f2)[0]).tasks);
});
t("sync: supera 1.000.000 de bytes -> capacidad, sin PUT", async () => {
  const big = {};
  for (let i = 0; i < 9000; i++) big[i.toString(16).padStart(12, "0")] = live({ text: "x".repeat(150) });
  assert.ok(P.byteLength(doc(big)) > 1000000);
  const f = fakeFetch(() => remoteFile('{"tasks":{},"version":2}'));
  await rejectsKind(runP(f, () => doc(big), () => {}), "capacidad");
  assert.equal(puts(f).length, 0);
  const g = fakeFetch(() => resp(200, { content: "", size: 1500000, sha: "s" }));
  await rejectsKind(runP(g, () => mine(), () => {}), "capacidad");
});
t("sync: 401 -> token; sin red -> red", async () => {
  await rejectsKind(runP(fakeFetch(() => resp(401, {})), mine, () => {}), "token");
  await rejectsKind(runP(async () => { throw new TypeError("net"); }, mine, () => {}), "red");
});
t("sync: hábitos y pendientes en serie; el fallo de uno no frena al otro", async () => {
  let active = 0, maxActive = 0;
  const store = { "habitos.json": null, "pendientes.json": null };
  const mk = (failHabits) => fakeFetch(async (u, o) => {
    active++; maxActive = Math.max(maxActive, active);
    await new Promise((r) => setTimeout(r, 2));
    active--;
    const file = u.includes("habitos.json") ? "habitos.json" : "pendientes.json";
    if (o.method === "PUT") return resp(200, {});
    if (file === "habitos.json" && failHabits) return resp(500, {});
    return remoteFile(file === "habitos.json" ? '{"version":2,"habits":{},"marks":{},"removed":{}}' : '{"tasks":{},"version":2}');
  });
  const habitsDoc = mark(addHabit(habitsEmpty(), { name: "H" }, { id: "aaaaaaaaaaaa", today: "2026-01-01", now: 1 }), "aaaaaaaaaaaa", "2026-12-18", 5, "m1m1m1m1m1m1");
  for (const failHabits of [true, false]) {
    const f = mk(failHabits);
    const res = { h: null, p: null };
    try { await syncDoc({ repo: "u/r", token: "t", doc: habitsDoc, fetchFn: f, sleep: async () => {} }); } catch (e) { res.h = e; }
    try { await runP(f, mine, () => {}); } catch (e) { res.p = e; }
    assert.equal(!!res.h, failHabits); assert.equal(res.p, null, "pendientes sigue");
    assert.equal(puts(f).filter((c) => c.url.endsWith("pendientes.json")).length, 1);
    assert.equal(maxActive, 1, "nunca dos peticiones a la vez");
  }
  // y al revés: pendientes dañado no impide que los hábitos suban
  const f = fakeFetch((u, o) => (o.method === "PUT" ? resp(200, {}) : u.includes("pendientes.json") ? remoteFile("[]") : remoteFile('{"version":2,"habits":{},"marks":{},"removed":{}}')));
  const r1 = await syncDoc({ repo: "u/r", token: "t", doc: habitsDoc, fetchFn: f, sleep: async () => {} });
  assert.equal(r1.wrote, true);
  await rejectsKind(runP(f, mine, () => {}), "remoto");
});
t("hábitos: el descriptor por defecto sigue siendo habitos.json", async () => {
  assert.equal(HABITS_FILE.path, "habitos.json");
  assert.equal(PENDIENTES_FILE.path, "pendientes.json");
  const f = fakeFetch((u, o) => (o.method === "PUT" ? resp(200, {}) : remoteFile('{"version":2,"habits":{},"marks":{},"removed":{}}')));
  await syncDoc({ repo: "u/r", token: "t", doc: mark(addHabit(habitsEmpty(), { name: "H" }, { id: "aaaaaaaaaaaa", today: "2026-01-01", now: 1 }), "aaaaaaaaaaaa", "2026-12-18", 5, "m1m1m1m1m1m1"), fetchFn: f, sleep: async () => {} });
  assert.match(f.calls[0].url, /contents\/habitos\.json$/);
});

await Promise.all(pending);
console.log(`\n${n} pruebas OK`);
