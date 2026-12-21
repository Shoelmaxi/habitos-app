// Sincronización y guardado local de pendientes.json (ver FORMATO-pendientes.md).
// Reutiliza syncDoc de sync.js con otro descriptor de archivo. Sin DOM.
import { SyncError, syncDoc } from "./sync.js";
import { canon, emptyDoc, merge, parseText, MAX_BYTES } from "./pendientes.js";

export const KEY_PDOC = "pendientes.doc";
export const KEY_PLAST = "pendientes.lastSyncOk";

const BAD_REMOTE = "pendientes.json remoto dañado: no se sobrescribe. Corrígelo o bórralo en el repo de datos";
const NEW_VERSION = "Datos de una versión nueva: actualiza la app";

export function parsePendientesRemote(text) {
  if (!text || !text.trim()) throw new SyncError("remoto", BAD_REMOTE);
  const r = parseText(text);
  if (r.ok) return r.doc;
  throw r.error === "version" ? new SyncError("version", NEW_VERSION) : new SyncError("remoto", BAD_REMOTE);
}

export const PENDIENTES_FILE = {
  path: "pendientes.json",
  parse: parsePendientesRemote,
  empty: emptyDoc,
  merge,
  canon,
  tooBig: "pendientes.json supera 1 MB: no se sobrescribe",
  commit: "sync: telefono",
  maxBytes: MAX_BYTES,
};

// Sube/baja pendientes. getDoc/setDoc leen y guardan el documento VIVO de la app: durante la red
// el usuario pudo cambiarlo, así que al terminar se vuelve a fusionar con lo que haya en ese momento.
// Devuelve { wrote, dirty } (dirty: quedó algo local que el remoto aún no tiene). Lanza SyncError.
export async function syncPendientes({ repo, token, getDoc, setDoc, fetchFn, sleep, keepalive = false, timeoutMs, now }) {
  const extra = {};
  if (fetchFn) extra.fetchFn = fetchFn;
  if (sleep) extra.sleep = sleep;
  if (timeoutMs) extra.timeoutMs = timeoutMs;
  if (now) extra.now = now;
  const r = await syncDoc({ repo, token, doc: getDoc(), keepalive, file: PENDIENTES_FILE, ...extra });
  const merged = merge(getDoc(), r.doc);
  setDoc(merged);
  return { wrote: r.wrote, dirty: canon(merged) !== canon(r.doc) };
}

// ---- copia local ----
// loadLocal: { ok:true, doc } (sin clave = vacío) o { ok:false, error } si está dañada. Nunca se trata
// una copia dañada como vacía.
export function loadLocal(storage) {
  let text;
  try {
    text = storage.getItem(KEY_PDOC);
  } catch (e) {
    return { ok: false, error: "No se pudo leer la copia local de pendientes" };
  }
  if (text === null || text === undefined) return { ok: true, doc: emptyDoc() };
  const r = parseText(text);
  if (r.ok) return { ok: true, doc: r.doc };
  return { ok: false, error: r.error === "version" ? NEW_VERSION : "La copia local de pendientes está dañada: no se toca", raw: text };
}

// Guarda fusionando con lo que haya ahora en el almacenamiento (otra pestaña pudo escribir).
// Si lo guardado está dañado no lo pisa. Devuelve { ok:true, doc } (el fusionado) o { ok:false, error }.
export function saveLocal(storage, doc) {
  const cur = loadLocal(storage);
  if (!cur.ok) return { ok: false, error: cur.error };
  const merged = merge(cur.doc, doc);
  try {
    storage.setItem(KEY_PDOC, canon(merged));
  } catch (e) {
    return { ok: false, error: "No se pudo guardar en el teléfono (¿sin espacio?)" };
  }
  return { ok: true, doc: merged };
}
