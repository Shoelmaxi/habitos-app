import assert from "node:assert/strict";
import {
  emptyDoc, merge, canon, isDone, mark, unmark, addHabit, editHabit, deleteHabit,
  isScheduled, streak, week7, visibleHabits, todayStr, newId, addDays, isoWeekday,
  canMark, parseMarkLink,
} from "../core.js";
import {
  SyncError, syncDoc, b64encode, b64decode, canKeepalive, classifyRepoCheck, checkRepo, retryMinutes,
} from "../sync.js";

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

// ---- b64 y fecha local ----
t("b64: roundtrip con acentos, emoji y > 100 KB", () => {
  const a = "áéíóú ñ Ñ 🛏️✅";
  assert.equal(b64decode(b64encode(a)), a);
  const big = (a + " ").repeat(8000);
  assert.ok(big.length > 100000);
  assert.equal(b64decode(b64encode(big)), big);
});

t("todayStr: 21:30 locales sigue siendo la fecha local", () => {
  assert.equal(todayStr(new Date(2026, 11, 18, 21, 30)), "2026-12-18");
  assert.equal(todayStr(new Date(2026, 11, 18, 23, 59, 59)), "2026-12-18");
});

// ---- sync con fetch falso ----
const resp = (status, body, headers = {}) => ({
  status, ok: status >= 200 && status < 300,
  headers: { get: (k) => (k.toLowerCase() in headers ? headers[k.toLowerCase()] : null) },
  json: async () => body,
});
const remoteFile = (text, sha = "s1") => resp(200, { content: b64encode(text), sha });
const localDoc = () => mark(mk(), H, T, 10, "m1m1m1m1m1m1");

// fetchFn de GET fijo; registra las llamadas
function fakeFetch(handler) {
  const calls = [];
  const f = async (url, opts = {}) => {
    calls.push({ url, opts });
    return handler(url, opts, calls);
  };
  f.calls = calls;
  return f;
}
const puts = (f) => f.calls.filter((c) => c.opts.method === "PUT");
const rejectsKind = async (p, kind, msg) => {
  try { await p; } catch (e) {
    assert.ok(e instanceof SyncError, "SyncError");
    assert.equal(e.kind, kind);
    if (msg) assert.match(e.message, msg);
    return;
  }
  assert.fail("debía fallar");
};
const run = (f, extra = {}) => syncDoc({ repo: "u/r", token: "tk", doc: localDoc(), fetchFn: f, sleep: async () => {}, ...extra });

t("sync: timeout aborta GET colgado", async () => {
  const f = fakeFetch((url, opts) => new Promise((_, rej) => {
    opts.signal.addEventListener("abort", () => rej(new Error("abort")));
  }));
  await rejectsKind(run(f, { timeoutMs: 20 }), "red", /tiempo agotado/);
});

t("sync: timeout aborta PUT colgado", async () => {
  const f = fakeFetch((url, opts) => {
    if (opts.method === "PUT") return new Promise((_, rej) => opts.signal.addEventListener("abort", () => rej(new Error("x"))));
    return remoteFile(canon(emptyDoc()));
  });
  await rejectsKind(run(f, { timeoutMs: 20 }), "red", /tiempo agotado/);
});

t("sync: remoto válido se fusiona y se escribe", async () => {
  const f = fakeFetch((url, opts) => (opts.method === "PUT" ? resp(200, {}) : remoteFile(canon(emptyDoc()))));
  const r = await run(f);
  assert.equal(r.wrote, true);
  assert.equal(puts(f).length, 1);
});

for (const [nombre, texto] of [
  ["no parsea", "{no json"], ["vacío", ""], ["raíz array", "[]"], ["raíz null", "null"],
  ["sin habits", '{"version":2,"marks":{}}'], ["habits array", '{"version":2,"habits":[]}'],
  ["marks no objeto", '{"version":2,"habits":{},"marks":5}'], ["removed no objeto", '{"version":2,"habits":{},"removed":"x"}'],
]) {
  t(`sync: remoto dañado (${nombre}) no hace PUT`, async () => {
    const f = fakeFetch(() => remoteFile(texto));
    await rejectsKind(run(f), "remoto", /dañado: no se sobrescribe\. Corrígelo o bórralo en el repo de datos/);
    assert.equal(puts(f).length, 0);
  });
}

t("sync: version > 2 no hace PUT", async () => {
  const f = fakeFetch(() => remoteFile('{"version":3,"habits":{},"marks":{},"removed":{}}'));
  await rejectsKind(run(f), "version", /actualiza la app/);
  assert.equal(puts(f).length, 0);
});

t("sync: 429 y 403 con ratelimit-remaining 0 -> limite", async () => {
  await rejectsKind(run(fakeFetch(() => resp(429, {}))), "limite", /se reintenta más tarde/);
  await rejectsKind(run(fakeFetch(() => resp(403, {}, { "x-ratelimit-remaining": "0" }))), "limite");
});

t("sync: límite con Retry-After y con x-ratelimit-reset calcula minutos", async () => {
  await rejectsKind(run(fakeFetch(() => resp(429, {}, { "retry-after": "125" }))), "limite", /reintento en 3 min/);
  const now = 1_000_000_000_000;
  const reset = String(Math.floor(now / 1000) + 600);
  await rejectsKind(
    run(fakeFetch(() => resp(403, {}, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset })), { now }),
    "limite", /reintento en 10 min/);
  assert.equal(retryMinutes(resp(429, {})), null);
});

t("sync: límite secundario (retry-after, mensaje rate limit) -> limite", async () => {
  await rejectsKind(run(fakeFetch(() => resp(403, {}, { "retry-after": "60" }))), "limite", /reintento en 1 min/);
  await rejectsKind(
    run(fakeFetch(() => resp(403, { message: "You have exceeded a secondary rate limit." }))), "limite");
  // también en el PUT
  const f = fakeFetch((url, opts) =>
    opts.method === "PUT" ? resp(403, { message: "secondary rate limit" }) : remoteFile(canon(emptyDoc())));
  await rejectsKind(run(f), "limite");
});

t("sync: 403 con otro mensaje sigue siendo token", async () => {
  await rejectsKind(run(fakeFetch(() => resp(403, { message: "Resource not accessible by personal access token" }))), "token");
});

t("sync: archivo > 1 MB (content vacío, size > 0 o encoding none) -> capacidad, sin PUT", async () => {
  for (const body of [{ content: "", size: 1500000, sha: "s" }, { encoding: "none", sha: "s" }, { size: 2000000, sha: "s" }]) {
    const f = fakeFetch(() => resp(200, body));
    await rejectsKind(run(f), "capacidad", /supera 1 MB: no se sobrescribe/);
    assert.equal(puts(f).length, 0);
  }
});

t("sync: archivo de 0 bytes (content vacío, size 0) sigue siendo remoto dañado", async () => {
  const f = fakeFetch(() => resp(200, { content: "", size: 0, encoding: "base64", sha: "s" }));
  await rejectsKind(run(f), "remoto");
  assert.equal(puts(f).length, 0);
});

t("sync: keepalive también en los GET cuando se pide", async () => {
  const f = fakeFetch((url, opts) => {
    if (opts.method === "PUT") return resp(201, {});
    return url.endsWith("/contents/habitos.json") ? resp(404, {}) : resp(200, {});
  });
  await run(f, { keepalive: true });
  const gets = f.calls.filter((c) => c.opts.method !== "PUT");
  assert.equal(gets.length, 2);
  for (const g of gets) assert.equal(g.opts.keepalive, true);
  const f2 = fakeFetch((url, opts) => (opts.method === "PUT" ? resp(200, {}) : remoteFile(canon(emptyDoc()))));
  await run(f2);
  assert.equal(f2.calls[0].opts.keepalive, undefined);
});

t("sync: 403 sin ratelimit y 401 -> token", async () => {
  await rejectsKind(run(fakeFetch(() => resp(403, {}))), "token");
  await rejectsKind(run(fakeFetch(() => resp(403, {}, { "x-ratelimit-remaining": "42" }))), "token");
  await rejectsKind(run(fakeFetch(() => resp(401, {}))), "token");
});

t("sync: 404 del archivo + repo 200 -> remoto vacío y se escribe", async () => {
  const f = fakeFetch((url, opts) => {
    if (opts.method === "PUT") return resp(201, {});
    return url.endsWith("/contents/habitos.json") ? resp(404, {}) : resp(200, {});
  });
  const r = await run(f);
  assert.equal(r.wrote, true);
  assert.equal(f.calls[1].url, "https://api.github.com/repos/u/r");
  assert.equal(JSON.parse(puts(f)[0].opts.body).sha, undefined);
});

t("sync: 404 del archivo + repo 404 -> sinacceso, sin PUT", async () => {
  const f = fakeFetch(() => resp(404, {}));
  await rejectsKind(run(f), "sinacceso", /Sin acceso al repo: revisa el nombre \(usuario\/repo\) y los permisos del token/);
  assert.equal(puts(f).length, 0);
});

t("sync: keepalive solo con cuerpo < 64 KB", async () => {
  const mkF = () => fakeFetch((url, opts) => (opts.method === "PUT" ? resp(200, {}) : remoteFile(canon(emptyDoc()))));
  const f1 = mkF();
  await run(f1, { keepalive: true });
  assert.equal(puts(f1)[0].opts.keepalive, true);
  const f2 = mkF();
  await run(f2);
  assert.equal(puts(f2)[0].opts.keepalive, undefined);
  let big = mk();
  for (let i = 0; i < 1500; i++) big = mark(big, H, addDays("2020-01-01", i), i, String(i).padStart(12, "0"));
  const f3 = mkF();
  await syncDoc({ repo: "u/r", token: "tk", doc: big, fetchFn: f3, keepalive: true });
  assert.ok(new TextEncoder().encode(puts(f3)[0].opts.body).length >= 65536);
  assert.equal(puts(f3)[0].opts.keepalive, undefined);
  assert.equal(canKeepalive("x".repeat(65535)), true);
  assert.equal(canKeepalive("x".repeat(65536)), false);
  assert.equal(canKeepalive("ñ".repeat(32768)), false, "mide bytes, no caracteres");
});

t("classifyRepoCheck", () => {
  assert.deepEqual(classifyRepoCheck(401, {}), { ok: false, msg: "Token inválido" });
  assert.equal(classifyRepoCheck(404, {}).msg, "Sin acceso al repo: revisa el nombre (usuario/repo) y los permisos del token");
  assert.equal(classifyRepoCheck(200, { permissions: { push: false } }).msg, "El token es de solo lectura");
  assert.equal(classifyRepoCheck(200, { permissions: { push: true } }).ok, true);
  assert.equal(classifyRepoCheck(200, {}).ok, true);
  assert.equal(classifyRepoCheck(500, {}).ok, false);
});

t("checkRepo: sin red lanza red; timeout; clasifica", async () => {
  await rejectsKind(checkRepo({ repo: "u/r", token: "t", fetchFn: async () => { throw new TypeError("net"); } }), "red");
  const hang = (u, o) => new Promise((_, rej) => o.signal.addEventListener("abort", () => rej(new Error("x"))));
  await rejectsKind(checkRepo({ repo: "u/r", token: "t", fetchFn: hang, timeoutMs: 20 }), "red", /tiempo agotado/);
  const r = await checkRepo({ repo: "u/r", token: "t", fetchFn: async () => resp(200, { permissions: { push: false } }) });
  assert.equal(r.ok, false);
});

t("canMark: ventana de 7 días", () => {
  const d = mk();
  assert.equal(canMark(d, H, T, T), true);
  assert.equal(canMark(d, H, addDays(T, -6), T), true);
  assert.equal(canMark(d, H, addDays(T, -7), T), false);
  assert.equal(canMark(d, H, addDays(T, 1), T), false);
});

t("canMark: borrado, inexistente, no programado y antes de created", () => {
  assert.equal(canMark(deleteHabit(mk(), H, 5), H, T, T), false);
  assert.equal(canMark(mk(), "bbbbbbbbbbbb", T, T), false);
  assert.equal(canMark(mk("2026-01-01", [1]), H, T, T), false, "viernes no tocaba");
  assert.equal(canMark(mk(T), H, addDays(T, -1), T), false);
});

t("parseMarkLink", () => {
  assert.deepEqual(parseMarkLink(`?marcar=${H}&dia=${T}`), { habit: H, date: T });
  assert.equal(parseMarkLink(`?marcar=xyz&dia=${T}`), null);
  assert.equal(parseMarkLink(`?marcar=${H}&dia=2026-02-30`), null);
  assert.equal(parseMarkLink(`?marcar=${H}`), null);
  assert.equal(parseMarkLink(`?dia=${T}`), null);
  assert.equal(parseMarkLink(""), null);
});

await Promise.all(pending);
console.log(`\n${n} pruebas OK`);
