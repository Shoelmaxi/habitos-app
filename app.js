import {
  addDays, isoWeekday, emptyDoc, merge, canon, normalize, isDone, mark, unmark, addHabit, editHabit, deleteHabit,
  isScheduled, streak, week7, visibleHabits, todayStr, validTime, canMark, parseMarkLink,
} from "./core.js";
import { syncDoc, checkRepo } from "./sync.js";
import * as P from "./pendientes.js";
import { syncPendientes, loadLocal, saveLocal, KEY_PLAST } from "./pendientes-sync.js";

const KEY_DOC = "habitos.doc";
const KEY_CFG = "habitos.config";
const KEY_LAST = "habitos.lastSyncOk";
const KEY_TAB = "pendientes.tab";
const MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const PRIO_ES = { alta: "alta", media: "media", baja: "baja" };
const DAY_LABELS = ["L", "M", "X", "J", "V", "S", "D"];
const WEEKDAYS = ["lun", "mar", "mié", "jue", "vie", "sáb", "dom"];
const DAY_STATE_ES = { done: "hecho", missed: "perdido", off: "no tocaba" };
const TOKEN_URL = "https://github.com/settings/personal-access-tokens/new";

const root = document.getElementById("app");

const pLocal = loadLocal(localStorage);

const state = {
  doc: loadDoc(),
  tab: localStorage.getItem(KEY_TAB) === "pend" ? "pend" : "habits",
  mounted: null, // qué pantalla está pintada: "habits" | "pend" | "setup"
  // Pendientes: documento, estado de sync propio y copia local (si está dañada no se toca).
  pdoc: pLocal.ok ? pLocal.doc : P.emptyDoc(),
  p: {
    bad: pLocal.ok ? "" : pLocal.error, // copia local dañada: mensaje
    status: "idle", statusMsg: "",
    lastOk: Number(localStorage.getItem(KEY_PLAST)) || 0,
    saveErr: "",
  },
  confirmDel: null, // { id } o { all:true }: borrado de pendientes a la espera del segundo toque
  confirmTimer: null,
  doneOpen: false,
  offOpen: false, // sección "Hoy no toca" desplegada
  pendingLink: null, // enlace de aviso a un hábito que aún no llegó por sync
  draft: { due: "none", date: "", prio: "media" }, // selección del formulario rápido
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

// ---- aviso breve con "Deshacer" ----
// Fuera de #app (render() lo reemplaza) y siempre en el DOM, para que se anuncie.
const toastEl = h("div", { id: "toast", role: "status" });
document.body.append(toastEl);
let toastTimer = null;
function hideToast() {
  clearTimeout(toastTimer);
  toastEl.replaceChildren();
}
function toast(text, undo) {
  hideToast();
  toastEl.append(h("span", { text }));
  if (undo) toastEl.append(h("button", { type: "button", text: "Deshacer", onclick: () => { hideToast(); undo(); } }));
  toastTimer = setTimeout(hideToast, 6000);
}

// " (lun 21)" si no es hoy.
function daySuffix(date) {
  return date === state.today ? "" : ` (${WEEKDAYS[isoWeekday(date) - 1]} ${Number(date.slice(8))})`;
}

// ---- enlace de la notificación: solo marca, nunca desmarca ----
const LINK_FAIL = "No se pudo marcar desde el aviso";
function applyLink({ habit, date }) {
  if (!canMark(state.doc, habit, date, state.today)) return toast(LINK_FAIL);
  const name = state.doc.habits[habit].name;
  if (isDone(state.doc, habit, date)) return toast(`Ya estaba marcado: ${name}${daySuffix(date)}`);
  change(mark(state.doc, habit, date));
  toast(`Marcado: ${name}${daySuffix(date)}`, () => change(unmark(state.doc, habit, date)));
}

// Un solo reintento, tras el primer sync de hábitos.
function retryLink() {
  const link = state.pendingLink;
  if (!link) return;
  state.pendingLink = null;
  if (state.cfg) applyLink(link);
}

// ---- sincronización ----
function scheduleSync(ms) {
  if (!state.cfg) return;
  clearTimeout(state.timer);
  state.timer = setTimeout(() => sync(), ms);
}

// Hábitos: igual que siempre.
async function syncHabits(keepalive) {
  state.status = "syncing";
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
  }
}

// Pendientes: estado propio. Un fallo aquí no frena a los hábitos (y al revés: se llama después, en serie).
async function syncPend(keepalive) {
  const p = state.p;
  if (p.bad) return; // copia local dañada: ni se baja ni se sube nada
  p.status = "syncing";
  try {
    const r = await syncPendientes({
      repo: state.cfg.repo, token: state.cfg.token, keepalive,
      getDoc: () => state.pdoc,
      setDoc: (d) => {
        const s = saveLocal(localStorage, d);
        if (!s.ok) throw new Error(s.error);
        state.pdoc = s.doc;
      },
    });
    p.lastOk = Date.now();
    localStorage.setItem(KEY_PLAST, String(p.lastOk));
    p.status = "idle";
    p.saveErr = "";
    if (r.dirty) state.rerun = true;
    render();
  } catch (e) {
    if (e.kind === "token") p.status = "token";
    else if (e.kind === "red") p.status = "pending";
    else {
      p.status = "error";
      p.statusMsg = e.message || "Error de sincronización";
    }
  }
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
    if (!state.p.bad) state.p.status = "pending";
    renderStatus();
    return;
  }
  state.syncing = true;
  state.status = "syncing";
  if (!state.p.bad) state.p.status = "syncing";
  renderStatus();
  try {
    await syncHabits(keepalive);
    retryLink();
    renderStatus();
    await syncPend(keepalive); // en serie: dos PUT a la vez al mismo repo chocan con 409
  } finally {
    state.syncing = false;
    renderStatus();
  }
  if (state.rerun) {
    state.rerun = false;
    if (state.status === "idle" || state.p.status === "idle") {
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

function ago(lastOk = state.lastOk) {
  if (!lastOk) return "Aún sin sincronizar";
  const min = Math.floor((Date.now() - lastOk) / 60000);
  if (min < 1) return "Sincronizado hace un momento";
  if (min < 60) return `Sincronizado hace ${min} min`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `Sincronizado hace ${hr} h`;
  return `Sincronizado hace ${Math.floor(hr / 24)} d`;
}

function renderStatus() {
  const bar = document.getElementById("status");
  if (!bar) return;
  const pend = state.tab === "pend";
  const st = pend ? state.p.status : state.status;
  const msg = pend ? state.p.statusMsg : state.statusMsg;
  let text, cls = "";
  if (pend && state.p.bad) {
    text = `⚠ ${state.p.bad}`;
    cls = "error";
  } else if (pend && state.p.saveErr) {
    text = `⚠ ${state.p.saveErr}`;
    cls = "error";
  } else if (st === "token") {
    text = "⚠ TOKEN CADUCADO — SIN SYNC";
    cls = "error";
  } else if (st === "syncing") text = "Sincronizando…";
  else if (st === "pending" || !navigator.onLine) {
    text = "○ Cambios sin subir";
    cls = "pending";
  } else if (st === "error") {
    // los mensajes de SyncError ya vienen en español y específicos
    text = `⚠ ${msg}`;
    cls = "error";
  } else text = ago(pend ? state.p.lastOk : state.lastOk);
  bar.className = cls;
  bar.replaceChildren(h("span", { text }));
  const tap = st === "token" && !(pend && state.p.bad) ? "Tocar para arreglar" : "Sincronizar";
  bar.append(h("span", { class: "sync-now", text: tap }));
}

// ---- vistas ----
function render() {
  if (!state.cfg) return renderSetup();
  if (state.inSetup) return; // una sync de fondo no debe cerrar el formulario abierto
  if (state.tab === "pend") return renderPend();
  renderHabits();
}

function renderHabits() {
  state.mounted = "habits";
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
  if (offSection) {
    if (state.offOpen) offSection.setAttribute("open", "");
    offSection.addEventListener("toggle", () => { state.offOpen = offSection.open; });
  }

  root.replaceChildren(...[
    h("header", {},
      h("div", {},
        h("h1", { text: fecha.charAt(0).toUpperCase() + fecha.slice(1) }),
        h("div", { class: "progress", text: due.length ? `${doneN}/${due.length} hechos` : "" })),
      h("button", { class: "icon-btn", type: "button", "aria-label": "Ajustes", text: "⚙", onclick: openSettings })),
    tabsBar(),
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
    h("span", { text: `🔥 ${st} ${st === 1 ? "día" : "días"}` }));
  const body = h("button", { class: "habit-body", type: "button", onclick: () => openEditor(hb) },
    h("div", { class: "habit-name", text: hb.name }), meta);
  return h("li", { class: `habit${done ? " done" : ""}${scheduledToday ? "" : " off"}` }, check, body, weekRow(hb));
}

// Fila de los últimos 7 días: tocar alterna la marca de ese día.
function weekRow(hb) {
  const states = week7(state.doc, hb.id, state.today);
  const days = states.map((st, i) => {
    const date = addDays(state.today, i - 6);
    const wd = isoWeekday(date) - 1;
    const key = `${hb.id}|${date}`;
    return h("button", {
      class: `day${date === state.today ? " today" : ""}`, type: "button", role: "checkbox", "data-day": key,
      "aria-checked": String(st === "done"), disabled: st === "off",
      "aria-label": `${hb.name}, ${WEEKDAYS[wd]} ${Number(date.slice(8))}: ${DAY_STATE_ES[st]}`,
      onclick: (ev) => {
        const focused = document.activeElement === ev.currentTarget;
        toggleDay(hb, date);
        if (focused) document.querySelector(`[data-day="${key}"]`)?.focus({ preventScroll: true });
      },
    },
      h("span", { class: "day-letter", "aria-hidden": "true", text: DAY_LABELS[wd] }),
      h("span", { class: `dot ${st}`, "aria-hidden": "true" }));
  });
  return h("div", { class: "week", role: "group", "aria-label": "Últimos 7 días" }, days);
}

// Los días pasados avisan y se pueden deshacer; el de hoy no.
function toggleDay(hb, date) {
  const was = isDone(state.doc, hb.id, date);
  const flip = (done) => change(done ? unmark(state.doc, hb.id, date) : mark(state.doc, hb.id, date));
  flip(was);
  if (date !== state.today) toast(`${was ? "Desmarcado" : "Marcado"}: ${hb.name}${daySuffix(date)}`, () => flip(!was));
}

function onStatusTap() {
  const st = state.tab === "pend" ? state.p.status : state.status;
  if (st === "token") openSetup();
  else sync();
}

// ---- pestañas ----
function tabsBar() {
  const mk = (id, label) =>
    h("button", {
      class: "tab", type: "button", role: "tab", id: `tab-${id}`,
      "aria-selected": String(state.tab === id), text: label,
      onclick: () => switchTab(id),
    });
  return h("div", { class: "tabs", role: "tablist", "aria-label": "Secciones" }, mk("habits", "Hábitos"), mk("pend", "Pendientes"));
}

function switchTab(tab) {
  if (state.tab === tab) return;
  state.tab = tab;
  try { localStorage.setItem(KEY_TAB, tab); } catch (e) { /* sin espacio: no pasa nada */ }
  state.mounted = null;
  render();
  window.scrollTo(0, 0);
}

// ---- pendientes ----
const ERR_ES = {
  text: "Escribe el pendiente (máximo 500 letras).",
  due: "La fecha no es válida.",
  prio: "La prioridad no es válida.",
  tag: "La etiqueta es muy larga (máximo 40 letras).",
  nofound: "Ese pendiente ya no existe.",
  id: "No se pudo crear el pendiente. Prueba otra vez.",
};

// Aplica una acción de P.* al documento: guarda en el teléfono y programa la subida.
function pchange(res) {
  if (!res.changed) return false;
  if (state.p.bad) return false;
  const s = saveLocal(localStorage, res.doc);
  if (s.ok) {
    state.pdoc = s.doc;
    state.p.saveErr = "";
  } else {
    state.pdoc = res.doc; // se queda en memoria y se avisa
    state.p.saveErr = s.error;
  }
  render();
  scheduleSync(2000);
  return true;
}

function dueLabel(due, hoy) {
  if (due === "") return "";
  if (due === hoy) return "Hoy";
  if (due === P.addDays(hoy, 1)) return "Mañana";
  const wd = WEEKDAYS[P.isoWeekday(due) - 1];
  const base = `${wd} ${Number(due.slice(8))} ${MESES[Number(due.slice(5, 7)) - 1]}`;
  return due.slice(0, 4) === hoy.slice(0, 4) ? base : `${base} ${due.slice(0, 4)}`;
}

// Selector de fecha: Hoy / Mañana / Elegir / Sin fecha. get() -> "AAAA-MM-DD", "" o null (falta elegir).
function dateField(init, onChange = () => {}) {
  let mode = init.mode;
  const dateIn = h("input", { type: "date", "aria-label": "Fecha", value: init.date || "", class: mode === "pick" ? "" : "hidden" });
  const defs = [["today", "Hoy"], ["tomorrow", "Mañana"], ["pick", "Elegir"], ["none", "Sin fecha"]];
  const btns = defs.map(([m, label]) =>
    h("button", {
      class: "chip", type: "button", role: "radio", "aria-checked": String(mode === m), text: label,
      onclick: () => {
        mode = m;
        paint();
        if (m === "pick") dateIn.focus();
        onChange();
      },
    }));
  function paint() {
    defs.forEach(([m], i) => btns[i].setAttribute("aria-checked", String(mode === m)));
    dateIn.classList.toggle("hidden", mode !== "pick");
  }
  dateIn.addEventListener("change", onChange);
  const el = h("div", {}, h("div", { class: "chips", role: "radiogroup", "aria-label": "Fecha" }, btns), dateIn);
  return {
    el,
    state: () => ({ mode, date: dateIn.value }),
    get() {
      if (mode === "today") return state.today;
      if (mode === "tomorrow") return P.addDays(state.today, 1);
      if (mode === "pick") return P.validDate(dateIn.value) ? dateIn.value : null;
      return "";
    },
  };
}

function prioField(init, onChange = () => {}) {
  let val = init;
  const btns = P.PRIOS.map((p) =>
    h("button", {
      class: "chip", type: "button", role: "radio", "aria-checked": String(val === p),
      text: p.charAt(0).toUpperCase() + p.slice(1),
      onclick: () => {
        val = p;
        P.PRIOS.forEach((q, i) => btns[i].setAttribute("aria-checked", String(val === q)));
        onChange();
      },
    }));
  return { el: h("div", { class: "chips", role: "radiogroup", "aria-label": "Prioridad" }, btns), get: () => val };
}

function dueInit(due) {
  if (due === "") return { mode: "none", date: "" };
  if (due === state.today) return { mode: "today", date: "" };
  if (due === P.addDays(state.today, 1)) return { mode: "tomorrow", date: "" };
  return { mode: "pick", date: due };
}

function renderPend() {
  if (state.mounted !== "pend" || !document.getElementById("plist")) mountPend();
  updatePend();
}

function mountPend() {
  state.mounted = "pend";
  const bar = h("button", { id: "status", type: "button", onclick: onStatusTap });
  const kids = [
    h("header", {},
      h("div", {}, h("h1", { text: "Pendientes" }), h("div", { class: "progress", id: "pcount" })),
      h("button", { class: "icon-btn", type: "button", "aria-label": "Ajustes", text: "⚙", onclick: openSettings })),
    tabsBar(),
    bar,
  ];
  if (!state.p.bad) kids.push(quickAdd());
  kids.push(h("div", { id: "plist" }));
  root.replaceChildren(...kids);
}

// Formulario rápido: vive en el DOM mientras se está en la pestaña; la sync solo repinta #plist.
function quickAdd() {
  const text = h("input", {
    type: "text", id: "p-text", autocomplete: "off", enterkeyhint: "done",
    placeholder: "Escribe un pendiente…", "aria-label": "Nuevo pendiente",
  });
  const err = h("div", { class: "err", role: "alert" });
  const df = dateField(state.draft.due === "pick" ? { mode: "pick", date: state.draft.date } : { mode: state.draft.due, date: "" },
    () => { Object.assign(state.draft, { due: df.state().mode, date: df.state().date }); });
  const pf = prioField(state.draft.prio, () => { state.draft.prio = pf.get(); });
  // Fecha y prioridad aparecen al escribir y se pliegan al agregar (no al perder el foco: movería la lista bajo el dedo).
  text.addEventListener("input", () => form.classList.add("open"));
  const form = h("form", { class: "padd", onsubmit: (ev) => {
    ev.preventDefault();
    const due = df.get();
    if (due === null) return (err.textContent = "Elige una fecha.");
    const r = P.addTask(state.pdoc, { text: text.value, due, prio: pf.get() }, { now: Date.now() });
    if (r.error) return (err.textContent = ERR_ES[r.error] || "No se pudo agregar.");
    err.textContent = "";
    state.draft = { due: "none", date: "", prio: "media" }; // el siguiente no hereda la fecha ni la prioridad
    if (pchange(r)) {
      const nuevo = quickAdd();
      form.replaceWith(nuevo);
      nuevo.querySelector("#p-text").focus();
    }
  } },
    h("label", { for: "p-text", text: "Nuevo pendiente" }),
    h("div", { class: "addrow" }, text, h("button", { class: "btn primary", type: "submit", text: "Agregar" })),
    h("div", { class: "padd-more" },
      h("label", { text: "Fecha" }), df.el,
      h("label", { text: "Prioridad" }), pf.el),
    err);
  return form;
}

const GROUPS = [
  ["vencidas", "Vencidas"], ["hoy", "Hoy"], ["semana", "Esta semana"], ["proximas", "Próximas"], ["sinfecha", "Sin fecha"],
];

function updatePend() {
  const list = document.getElementById("plist");
  if (!list) return;
  const count = document.getElementById("pcount");
  if (state.p.bad) {
    count.textContent = "";
    list.replaceChildren(h("p", { class: "empty", text: "Los pendientes no se pueden mostrar ni cambiar hasta arreglar la copia local. No se borró nada." }));
    renderStatus();
    return;
  }
  const v = P.views(state.pdoc, state.today);
  const open = GROUPS.reduce((n, [k]) => n + v[k].length, 0);
  count.textContent = open ? `${open} por hacer` : "";
  const kids = [];
  for (const [k, title] of GROUPS) {
    if (!v[k].length) continue;
    const hid = `g-${k}`;
    kids.push(h("section", { class: "group", "aria-labelledby": hid },
      h("h2", { class: "group-title", id: hid, text: `${title} (${v[k].length})` }),
      h("ul", {}, v[k].map((t) => taskRow(t)))));
  }
  if (!open) {
    kids.push(h("p", { class: "empty", text: v.hechas.length ? "Todo al día." : "No tienes pendientes. Agrega el primero arriba." }));
  }
  if (v.hechas.length) {
    const askAll = state.confirmDel && state.confirmDel.all;
    const det = h("details", { class: "dones" }, h("summary", { text: `Hechas (${v.hechas.length})` }),
      h("ul", {}, v.hechas.map((t) => taskRow(t))),
      h("button", {
        class: `btn danger${askAll ? " armed" : ""}`, type: "button",
        text: askAll ? `¿Seguro? Toca otra vez para borrar ${v.hechas.length}` : "Borrar todas las hechas",
        onclick: () => {
          if (askAll) { clearConfirm(); pchange(P.deleteDone(state.pdoc, { now: Date.now() })); }
          else armConfirm({ all: true });
        },
      }));
    if (state.doneOpen) det.setAttribute("open", "");
    det.addEventListener("toggle", () => { state.doneOpen = det.open; });
    kids.push(det);
  }
  list.replaceChildren(...kids);
  renderStatus();
}

function armConfirm(what) {
  clearTimeout(state.confirmTimer);
  state.confirmDel = what;
  state.confirmTimer = setTimeout(() => { state.confirmDel = null; if (state.tab === "pend") updatePend(); }, 4000);
  updatePend();
}
function clearConfirm() {
  clearTimeout(state.confirmTimer);
  state.confirmDel = null;
}

function taskRow(t) {
  const askDel = state.confirmDel && state.confirmDel.id === t.id;
  const check = h("button", {
    class: "check", type: "button", role: "checkbox", "aria-checked": String(t.done),
    "aria-label": `${t.done ? "Desmarcar" : "Marcar como hecho"}: ${t.text}`,
    text: t.done ? "✓" : "",
    onclick: () => pchange(P.setDone(state.pdoc, t.id, !t.done, { now: Date.now() })),
  });
  const due = !t.done ? dueLabel(t.due, state.today) : "";
  const meta = h("div", { class: "habit-meta" },
    due ? h("span", { text: due }) : null,
    t.prio === "alta" ? h("span", { class: "prio-alta", text: "↑ prioridad alta" }) : null,
    t.prio === "baja" ? h("span", { text: "↓ prioridad baja" }) : null,
    t.tag ? h("span", { text: `#${t.tag}` }) : null);
  const body = h("button", {
    class: "habit-body task-body", type: "button", "aria-label": `Editar: ${t.text}`,
    onclick: () => openTaskEditor(t.id),
  }, h("div", { class: "habit-name", text: t.text }), meta);
  const del = h("button", {
    class: `icon-btn del${askDel ? " armed" : ""}`, type: "button",
    "aria-label": askDel ? `Confirmar: borrar ${t.text}` : `Borrar: ${t.text}`,
    text: askDel ? "¿Borrar?" : "🗑",
    onclick: () => {
      if (askDel) { clearConfirm(); pchange(P.deleteTask(state.pdoc, t.id, { now: Date.now() })); }
      else armConfirm({ id: t.id });
    },
  });
  return h("li", { class: `habit task${t.done ? " done" : ""}` }, check, body, del);
}

function openTaskEditor(id) {
  const t = state.pdoc.tasks[id];
  if (!t || t.deleted === true || state.p.bad) return;
  const text = h("input", { type: "text", id: "t-text", autocomplete: "off", value: t.text });
  const tag = h("input", { type: "text", id: "t-tag", autocomplete: "off", autocapitalize: "none", value: t.tag, placeholder: "opcional" });
  const df = dateField(dueInit(t.due));
  const pf = prioField(t.prio);
  const err = h("div", { class: "err", role: "alert" });
  let askDel = false;
  const delBtn = h("button", { class: "btn danger", type: "button", text: "Borrar", onclick: del });
  const dlg = h("dialog", { "aria-label": "Editar pendiente" },
    h("h2", { text: "Editar pendiente" }),
    h("label", { for: "t-text", text: "Texto" }), text,
    h("label", { text: "Fecha" }), df.el,
    h("label", { text: "Prioridad" }), pf.el,
    h("label", { for: "t-tag", text: "Etiqueta" }), tag,
    err,
    h("div", { class: "actions" },
      h("button", { class: "btn", type: "button", text: "Cancelar", onclick: () => dlg.close() }),
      h("button", { class: "btn primary", type: "button", text: "Guardar", onclick: save }),
      delBtn));
  function save() {
    const due = df.get();
    if (due === null) return (err.textContent = "Elige una fecha.");
    // Solo lo que cambió aquí: si una sync trajo otro cambio con el editor abierto, no se pisa.
    const campos = { text: text.value, due, prio: pf.get(), tag: tag.value.replace(/^[#\s]+/, "") };
    for (const k of Object.keys(campos)) if (campos[k] === t[k]) delete campos[k];
    const r = P.editTask(state.pdoc, id, campos, { now: Date.now() });
    if (r.error) return (err.textContent = ERR_ES[r.error] || "No se pudo guardar.");
    pchange(r);
    dlg.close();
  }
  function del() {
    if (!askDel) {
      askDel = true;
      delBtn.textContent = "¿Seguro? Toca otra vez";
      return;
    }
    pchange(P.deleteTask(state.pdoc, id, { now: Date.now() }));
    dlg.close();
  }
  showDialog(dlg);
  text.focus();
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
  state.mounted = "setup";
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
  // El enlace se lee una sola vez; se limpia la URL para que recargar no vuelva a marcar.
  const link = parseMarkLink(location.search);
  if (new URLSearchParams(location.search).has("marcar")) history.replaceState(null, "", location.pathname);
  if (link && state.cfg) state.tab = "habits"; // sin tocar la pestaña guardada
  render();
  if (link && state.cfg) {
    if (state.doc.habits[link.habit]) applyLink(link);
    else state.pendingLink = link;
  }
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
