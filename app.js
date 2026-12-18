import {
  addDays, isoWeekday, emptyDoc, merge, canon, normalize, isDone, mark, unmark, addHabit, editHabit, deleteHabit,
  isScheduled, streak, week7, visibleHabits, todayStr, validTime,
} from "./core.js";
import { syncDoc, checkRepo } from "./sync.js";

const KEY_DOC = "habitos.doc";
const KEY_CFG = "habitos.config";
const KEY_LAST = "habitos.lastSyncOk";
const DAY_LABELS = ["L", "M", "X", "J", "V", "S", "D"];
const WEEKDAYS = ["lun", "mar", "mié", "jue", "vie", "sáb", "dom"];
const DAY_STATE_ES = { done: "hecho", missed: "perdido", off: "no tocaba" };
const TOKEN_URL = "https://github.com/settings/personal-access-tokens/new";

const root = document.getElementById("app");

const state = {
  doc: loadDoc(),
  cfg: loadJSON(KEY_CFG, null),
  today: todayStr(),
  status: "idle", // idle | syncing | pending | token | error
  statusMsg: "",
  lastOk: Number(localStorage.getItem(KEY_LAST)) || 0,
  syncing: false,
  rerun: false,
  timer: null,
  saveSeq: 0, // invalida un 'Validando…' en vuelo si se cancela el formulario
  inSetup: false, // formulario de configuración abierto (con config previa): no se repinta encima
};

function loadJSON(k, def) {
  try {
    const v = localStorage.getItem(k);
    return v ? JSON.parse(v) : def;
  } catch (e) {
    return def;
  }
}
function loadDoc() {
  return normalize(loadJSON(KEY_DOC, emptyDoc()));
}
function saveDoc() {
  localStorage.setItem(KEY_DOC, JSON.stringify(state.doc));
}

// ---- DOM helper (solo textContent, nunca innerHTML) ----
function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") e.className = v;
    else if (k === "text") e.textContent = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (v === true) e.setAttribute(k, "");
    else if (v !== false && v != null) e.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid != null) e.append(kid);
  return e;
}

// ---- cambios ----
function change(newDoc) {
  if (newDoc === state.doc) return;
  state.doc = newDoc;
  saveDoc();
  render();
  scheduleSync(2000);
}

// ---- sincronización ----
function scheduleSync(ms) {
  if (!state.cfg) return;
  clearTimeout(state.timer);
  state.timer = setTimeout(() => sync(), ms);
}

async function sync({ keepalive = false } = {}) {
  if (!state.cfg) return;
  clearTimeout(state.timer);
  state.timer = null;
  if (state.syncing) {
    state.rerun = true;
    return;
  }
  if (!navigator.onLine) {
    state.status = "pending";
    renderStatus();
    return;
  }
  state.syncing = true;
  state.status = "syncing";
  renderStatus();
  const sent = state.doc;
  try {
    const r = await syncDoc({ repo: state.cfg.repo, token: state.cfg.token, doc: sent, keepalive });
    state.doc = merge(state.doc, r.doc);
    saveDoc();
    state.lastOk = Date.now();
    localStorage.setItem(KEY_LAST, String(state.lastOk));
    state.status = "idle";
    if (canon(state.doc) !== canon(r.doc)) state.rerun = true;
    render();
  } catch (e) {
    if (e.kind === "token") state.status = "token";
    else if (e.kind === "red") state.status = "pending";
    else {
      state.status = "error";
      state.statusMsg = e.message || "Error de sincronización";
    }
  } finally {
    state.syncing = false;
    renderStatus();
  }
  if (state.rerun) {
    state.rerun = false;
    if (state.status === "idle") {
      // oculta: los temporizadores se estrangulan, así que se sube ya (best-effort)
      if (document.visibilityState === "hidden") sync({ keepalive: true });
      else scheduleSync(500);
    }
  }
}

// Al ocultar la app: si hay un sync programado, subirlo ya.
function flushPending() {
  if (state.timer && state.cfg) sync({ keepalive: true });
}

function ago() {
  if (!state.lastOk) return "Aún sin sincronizar";
  const min = Math.floor((Date.now() - state.lastOk) / 60000);
  if (min < 1) return "Sincronizado hace un momento";
  if (min < 60) return `Sincronizado hace ${min} min`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `Sincronizado hace ${hr} h`;
  return `Sincronizado hace ${Math.floor(hr / 24)} d`;
}

function renderStatus() {
  const bar = document.getElementById("status");
  if (!bar) return;
  let text, cls = "";
  if (state.status === "token") {
    text = "⚠ TOKEN CADUCADO — SIN SYNC";
    cls = "error";
  } else if (state.status === "syncing") text = "Sincronizando…";
  else if (state.status === "pending" || !navigator.onLine) {
    text = "○ Cambios sin subir";
    cls = "pending";
  } else if (state.status === "error") {
    // los mensajes de SyncError ya vienen en español y específicos
    text = `⚠ ${state.statusMsg}`;
    cls = "error";
  } else text = ago();
  bar.className = cls;
  bar.replaceChildren(h("span", { text }));
  bar.append(h("span", { class: "sync-now", text: state.status === "token" ? "Tocar para arreglar" : "Sincronizar" }));
}

// ---- vistas ----
function render() {
  if (!state.cfg) return renderSetup();
  if (state.inSetup) return; // una sync de fondo no debe cerrar el formulario abierto
  const today = state.today;
  const habits = visibleHabits(state.doc);
  const due = habits.filter((x) => isScheduled(x, today));
  const off = habits.filter((x) => !isScheduled(x, today));
  const doneN = due.filter((x) => isDone(state.doc, x.id, today)).length;

  const fecha = new Date().toLocaleDateString("es", { weekday: "long", day: "numeric", month: "long" });
  const bar = h("button", { id: "status", type: "button", onclick: onStatusTap });

  const list = due.length
    ? h("ul", {}, due.map((x) => habitRow(x, true)))
    : h("p", { class: "empty", text: habits.length ? "Nada toca hoy." : "Aún no hay hábitos. Agrega el primero." });

  const offSection = off.length
    ? h("details", {}, h("summary", { text: `Hoy no toca (${off.length})` }), h("ul", {}, off.map((x) => habitRow(x, false))))
    : null;

  root.replaceChildren(...[
    h("header", {},
      h("div", {},
        h("h1", { text: fecha.charAt(0).toUpperCase() + fecha.slice(1) }),
        h("div", { class: "progress", text: due.length ? `${doneN}/${due.length} hechos` : "" })),
      h("button", { class: "icon-btn", type: "button", "aria-label": "Ajustes", text: "⚙", onclick: openSettings })),
    bar,
    list,
    offSection,
    h("button", { class: "fab", type: "button", text: "+ Agregar", onclick: () => openEditor(null) }),
  ].filter((x) => x != null));
  renderStatus();
}

function habitRow(hb, scheduledToday) {
  const done = isDone(state.doc, hb.id, state.today);
  const st = streak(state.doc, hb.id, state.today);
  const check = h("button", {
    class: "check", type: "button", role: "checkbox",
    "aria-checked": String(done), "aria-label": `Marcar ${hb.name}`,
    text: done ? "✓" : "",
    onclick: () => change(done ? unmark(state.doc, hb.id, state.today) : mark(state.doc, hb.id, state.today)),
  });
  const meta = h("div", { class: "habit-meta" },
    hb.time ? h("span", { text: hb.time }) : null,
    h("span", { text: `🔥 ${st} ${st === 1 ? "día" : "días"}` }),
    dotsFor(hb.id));
  const body = h("button", { class: "habit-body", type: "button", onclick: () => openEditor(hb) },
    h("div", { class: "habit-name", text: hb.name }), meta);
  return h("li", { class: `habit${done ? " done" : ""}${scheduledToday ? "" : " off"}` }, check, body);
}

function dotsFor(habitId) {
  const states = week7(state.doc, habitId, state.today);
  const wrap = h("span", { class: "dots", role: "group", "aria-label": "Últimos 7 días" });
  states.forEach((st, i) => {
    const date = addDays(state.today, i - 6);
    const label = `${WEEKDAYS[isoWeekday(date) - 1]} ${Number(date.slice(8))}: ${DAY_STATE_ES[st]}`;
    wrap.append(h("span", { class: `dot ${st}`, role: "img", title: label, "aria-label": label }));
  });
  return wrap;
}

function onStatusTap() {
  if (state.status === "token") openSetup();
  else sync();
}

// ---- diálogo de hábito ----
function openEditor(hb) {
  const days = new Set(hb ? hb.days : [1, 2, 3, 4, 5, 6, 7]);
  const name = h("input", { type: "text", id: "f-name", maxlength: "80", autocomplete: "off", value: hb ? hb.name : "" });
  const time = h("input", { type: "text", id: "f-time", inputmode: "numeric", placeholder: "HH:MM (opcional)", maxlength: "5", value: hb ? hb.time : "" });
  const err = h("div", { class: "err" });
  const chips = DAY_LABELS.map((l, i) => {
    const n = i + 1;
    const c = h("button", { class: "chip", type: "button", text: l, "aria-pressed": String(days.has(n)) });
    c.addEventListener("click", () => {
      if (days.has(n)) days.delete(n); else days.add(n);
      c.setAttribute("aria-pressed", String(days.has(n)));
    });
    return c;
  });
  const dlg = h("dialog", {},
    h("h2", { text: hb ? "Editar hábito" : "Nuevo hábito" }),
    h("label", { for: "f-name", text: "Nombre" }), name,
    h("label", { for: "f-time", text: "Hora" }), time,
    h("label", { text: "Días" }), h("div", { class: "chips" }, chips),
    err,
    h("div", { class: "actions" },
      h("button", { class: "btn", type: "button", text: "Cancelar", onclick: () => dlg.close() }),
      h("button", { class: "btn primary", type: "button", text: "Guardar", onclick: save }),
      hb ? h("button", { class: "btn danger", type: "button", text: "Borrar", onclick: del }) : null));
  function save() {
    const nm = name.value.trim();
    const tm = time.value.trim();
    if (!nm) return (err.textContent = "Escribe un nombre.");
    if (!validTime(tm)) return (err.textContent = "Hora no válida. Usa HH:MM (24 h), p. ej. 07:30.");
    if (!days.size) return (err.textContent = "Elige al menos un día.");
    const f = { name: nm, time: tm, days: [...days] };
    change(hb ? editHabit(state.doc, hb.id, f) : addHabit(state.doc, f));
    dlg.close();
  }
  function del() {
    if (!confirm(`¿Borrar "${hb.name}"? Se conserva el historial pero dejará de mostrarse.`)) return;
    change(deleteHabit(state.doc, hb.id));
    dlg.close();
  }
  showDialog(dlg);
  name.focus();
}

function showDialog(dlg) {
  dlg.addEventListener("close", () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
}

// ---- ajustes y configuración ----
function openSettings() {
  const dlg = h("dialog", {},
    h("h2", { text: "Ajustes" }),
    h("p", { class: "help", text: state.cfg ? `Repositorio: ${state.cfg.repo}` : "" }),
    h("div", { class: "actions" },
      h("button", { class: "btn", type: "button", text: "Cambiar repositorio o token", onclick: () => { dlg.close(); openSetup(); } }),
      h("button", { class: "btn danger", type: "button", text: "Olvidar configuración", onclick: forget }),
      h("button", { class: "btn", type: "button", text: "Cerrar", onclick: () => dlg.close() })));
  function forget() {
    if (!confirm("¿Olvidar repositorio y token en este teléfono? Los hábitos locales se conservan.")) return;
    localStorage.removeItem(KEY_CFG);
    state.cfg = null;
    state.status = "idle";
    clearTimeout(state.timer);
    dlg.close();
    render();
  }
  showDialog(dlg);
}

function renderSetup(prefill = state.cfg) {
  const repo = h("input", { type: "text", id: "s-repo", placeholder: "usuario/nombre", autocomplete: "off", autocapitalize: "none", spellcheck: "false", value: prefill ? prefill.repo : "" });
  const token = h("input", { type: "password", id: "s-token", autocomplete: "off", value: prefill ? prefill.token : "" });
  const err = h("div", { class: "err" });
  const saveBtn = h("button", { class: "btn primary", type: "button", text: "Guardar y sincronizar", onclick: save });
  const form = h("div", {},
    h("header", {}, h("h1", { text: "Configuración" })),
    h("div", { class: "help" },
      h("p", { text: "Los hábitos se guardan en un repositorio privado tuyo de GitHub. Necesitas un token con permiso solo para ese repositorio:" }),
      h("ol", {},
        h("li", {}, h("a", { href: TOKEN_URL, target: "_blank", rel: "noopener noreferrer", text: "Crear token en GitHub" })),
        h("li", { text: "Repository access: Only select repositories → tu repo de datos." }),
        h("li", { text: "Permissions → Repository → Contents: Read and write." }),
        h("li", { text: "Expiration: 1 año. Copia el token y pégalo abajo."}))),
    h("label", { for: "s-repo", text: "Repositorio (usuario/nombre)" }), repo,
    h("label", { for: "s-token", text: "Token" }), token,
    err,
    h("div", { class: "actions" },
      state.cfg ? h("button", { class: "btn", type: "button", text: "Cancelar", onclick: closeSetup }) : null,
      saveBtn));
  async function save() {
    const r = repo.value.trim();
    const t = token.value.trim();
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(r)) return (err.textContent = "El repositorio debe tener la forma usuario/nombre.");
    if (!t) return (err.textContent = "Pega el token.");
    err.textContent = "";
    const seq = ++state.saveSeq;
    saveBtn.disabled = true;
    saveBtn.textContent = "Validando…";
    let check;
    try {
      check = await checkRepo({ repo: r, token: t });
    } catch (e) {
      check = { ok: false, msg: "Sin conexión: no se pudo validar" };
    }
    if (seq !== state.saveSeq) return; // cancelado o reemplazado mientras validaba
    saveBtn.disabled = false;
    saveBtn.textContent = "Guardar y sincronizar";
    if (!check.ok) return (err.textContent = check.msg);
    state.cfg = { repo: r, token: t };
    localStorage.setItem(KEY_CFG, JSON.stringify(state.cfg));
    state.status = "idle";
    state.inSetup = false;
    render();
    sync();
  }
  state.inSetup = !!state.cfg;
  root.replaceChildren(form);
}
function closeSetup() {
  state.inSetup = false;
  state.saveSeq++; // descarta un 'Validando…' en vuelo
  render();
}
function openSetup() {
  renderSetup(state.cfg);
}

// ---- arranque y ciclo de vida ----
function tick() {
  const t = todayStr();
  if (t !== state.today) {
    state.today = t;
    render();
  } else renderStatus();
}

function start() {
  render();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      tick();
      sync();
    }
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushPending();
  });
  window.addEventListener("pagehide", flushPending);
  window.addEventListener("online", () => sync());
  window.addEventListener("offline", renderStatus);
  setInterval(() => {
    if (document.visibilityState === "visible") {
      tick();
      sync();
    }
  }, 60000);
  sync();
}

start();
