import assert from "node:assert/strict";
import {
  emptyDoc, merge, canon, isDone, mark, unmark, addHabit, editHabit, deleteHabit,
  isScheduled, streak, week7, visibleHabits, todayStr, newId, addDays, isoWeekday,
} from "../core.js";

let n = 0;
function t(name, fn) {
  fn();
  n++;
  console.log("ok  -", name);
}

const T = "2026-12-18"; // viernes
const ALL = [1, 2, 3, 4, 5, 6, 7];

function mk(created = "2026-01-01", days = ALL) {
  const d = addHabit(emptyDoc(), { name: "H", days }, { id: "aaaaaaaaaaaa", today: created, now: 1 });
  return d;
}
const H = "aaaaaaaaaaaa";

t("canon: claves ordenadas, sin espacios, UTF-8", () => {
  assert.equal(canon({ b: 1, a: { d: "ñ", c: [2, 1] } }), '{"a":{"c":[2,1],"d":"ñ"},"b":1}');
  assert.equal(canon(emptyDoc()), '{"habits":{},"marks":{},"removed":{},"version":2}');
});

t("newId: 12 hex", () => {
  assert.match(newId(), /^[0-9a-f]{12}$/);
});

t("todayStr local", () => {
  assert.equal(todayStr(new Date(2026, 11, 8, 23, 59)), "2026-12-08");
});

t("isoWeekday", () => {
  assert.equal(isoWeekday("2026-12-18"), 5);
  assert.equal(isoWeekday("2026-12-20"), 7);
  assert.equal(isoWeekday("2026-12-21"), 1);
});

t("marcar / desmarcar / remarcar", () => {
  let d = mk();
  d = mark(d, H, T, 10, "m1m1m1m1m1m1");
  assert.ok(isDone(d, H, T));
  assert.equal(mark(d, H, T, 11, "m2m2m2m2m2m2"), d, "marcar dos veces no hace nada");
  d = unmark(d, H, T, 20);
  assert.ok(!isDone(d, H, T));
  assert.equal(d.removed["m1m1m1m1m1m1"], 20);
  d = mark(d, H, T, 30, "m3m3m3m3m3m3");
  assert.ok(isDone(d, H, T));
  assert.ok("m1m1m1m1m1m1" in d.marks, "las marcas viejas se conservan");
});

t("unmark quita todas las marcas vivas del día", () => {
  let d = mk();
  d = merge(mark(d, H, T, 1, "aa0000000001"), mark(d, H, T, 2, "aa0000000002"));
  d = unmark(d, H, T, 5);
  assert.ok(!isDone(d, H, T));
  assert.equal(Object.keys(d.removed).length, 2);
});

t("merge conmutativo e idempotente", () => {
  let a = mark(mk(), H, T, 1, "aa0000000001");
  let b = unmark(mark(mk(), H, "2026-12-17", 2, "bb0000000001"), H, "2026-12-17", 3);
  b = editHabit(b, H, { name: "Otro" }, 100);
  const ab = merge(a, b), ba = merge(b, a);
  assert.equal(canon(ab), canon(ba));
  assert.equal(canon(merge(ab, ab)), canon(ab));
  assert.equal(canon(merge(ab, a)), canon(ab));
  assert.equal(ab.habits[H].name, "Otro");
});

t("merge: removed toma el máximo; marks unión", () => {
  const a = { ...emptyDoc(), removed: { x: 5 }, marks: { x: { habit: "h", date: T, t: 1 } } };
  const b = { ...emptyDoc(), removed: { x: 9, y: 1 } };
  const m = merge(a, b);
  assert.equal(m.removed.x, 9);
  assert.equal(m.removed.y, 1);
  assert.ok(m.marks.x);
});

t("merge hábitos: empate de updatedAt gana deleted; luego canon mayor", () => {
  const base = { name: "A", time: "", days: [1], created: "2026-01-01", updatedAt: 5, deleted: false };
  const a = { ...emptyDoc(), habits: { h: base } };
  const b = { ...emptyDoc(), habits: { h: { ...base, deleted: true } } };
  assert.equal(merge(a, b).habits.h.deleted, true);
  assert.equal(merge(b, a).habits.h.deleted, true);
  const c = { ...emptyDoc(), habits: { h: { ...base, name: "Z" } } };
  assert.equal(merge(a, c).habits.h.name, "Z");
  assert.equal(merge(c, a).habits.h.name, "Z");
});

t("lápidas: borrado se propaga y conserva marcas", () => {
  let a = mark(mk(), H, T, 1, "aa0000000001");
  const b = deleteHabit(a, H, 50);
  const m = merge(a, b);
  assert.equal(m.habits[H].deleted, true);
  assert.ok(m.marks["aa0000000001"]);
  assert.equal(visibleHabits(m).length, 0);
  // una edición posterior en otro dispositivo resucita
  const c = editHabit(a, H, { name: "Vivo" }, 99);
  assert.equal(merge(m, c).habits[H].deleted, false);
});

t("racha: hoy sin marcar no rompe", () => {
  let d = mk();
  d = mark(d, H, "2026-12-17", 1, "aa0000000001");
  d = mark(d, H, "2026-12-16", 1, "aa0000000002");
  assert.equal(streak(d, H, T), 2);
  d = mark(d, H, T, 1, "aa0000000003");
  assert.equal(streak(d, H, T), 3);
});

t("racha: día pasado sin hacer la corta", () => {
  let d = mk();
  d = mark(d, H, "2026-12-17", 1, "aa0000000001");
  d = mark(d, H, "2026-12-15", 1, "aa0000000002");
  assert.equal(streak(d, H, T), 1);
});

t("racha: días no programados se saltan", () => {
  // solo lunes(1), miércoles(3) y viernes(5)
  let d = mk("2026-01-01", [1, 3, 5]);
  d = mark(d, H, "2026-12-16", 1, "aa0000000001"); // mié
  d = mark(d, H, "2026-12-14", 1, "aa0000000002"); // lun
  assert.equal(streak(d, H, T), 2); // vie hoy sin marcar, se salta
  d = mark(d, H, "2026-12-11", 1, "aa0000000003"); // vie anterior
  assert.equal(streak(d, H, T), 3);
});

t("created: días anteriores no cuentan ni cortan", () => {
  let d = mk("2026-12-16");
  assert.ok(!isScheduled(d.habits[H], "2026-12-15"));
  d = mark(d, H, "2026-12-17", 1, "aa0000000001");
  d = mark(d, H, "2026-12-16", 1, "aa0000000002");
  assert.equal(streak(d, H, T), 2);
  assert.deepEqual(week7(d, H, T), ["off", "off", "off", "off", "done", "done", "missed"]);
});

t("week7: off / done / missed (hoy al final)", () => {
  let d = mk("2026-12-10", [1, 2, 3, 4, 5]); // L-V
  d = mark(d, H, "2026-12-17", 1, "aa0000000001");
  // 12-12 sáb, 12-13 dom, 12-14 lun, 15 mar, 16 mié, 17 jue, 18 vie
  assert.deepEqual(week7(d, H, T), ["off", "off", "missed", "missed", "missed", "done", "missed"]);
});

t("visibleHabits ordena por hora y oculta borrados", () => {
  let d = addHabit(emptyDoc(), { name: "Z", time: "08:00" }, { id: "111111111111", now: 1 });
  d = addHabit(d, { name: "A", time: "" }, { id: "222222222222", now: 1 });
  d = addHabit(d, { name: "B", time: "07:00" }, { id: "333333333333", now: 1 });
  d = addHabit(d, { name: "X", time: "06:00" }, { id: "444444444444", now: 1 });
  d = deleteHabit(d, "444444444444", 2);
  assert.deepEqual(visibleHabits(d).map((x) => x.name), ["B", "Z", "A"]);
});

t("addDays cruza meses y años", () => {
  assert.equal(addDays("2026-01-01", -1), "2025-12-31");
  assert.equal(addDays("2026-03-01", -1), "2026-02-28");
});

console.log(`\n${n} pruebas OK`);
