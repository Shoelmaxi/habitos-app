// Sincronización con GitHub Contents API (ver FORMATO.md).
import { canon, merge, emptyDoc, normalize } from "./core.js";

const API = "https://api.github.com";
const DELAYS = [1000, 2000, 4000];
export const TIMEOUT_MS = 15000;
export const KEEPALIVE_MAX = 65536; // bytes: tope de fetch con keepalive

export class SyncError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind; // "token" | "red" | "http" | "version" | "remoto" | "limite" | "sinacceso" | "capacidad"
  }
}

export function b64encode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

export function b64decode(b64) {
  const bin = atob(b64.replace(/\s/g, ""));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

const sleepReal = (ms) => new Promise((r) => setTimeout(r, ms));

function headers(token) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
}

const hdr = (res, name) => {
  try {
    return (res.headers && res.headers.get && res.headers.get(name)) || null;
  } catch (e) {
    return null;
  }
};

// Minutos hasta poder reintentar, o null si los headers no se pueden leer.
export function retryMinutes(res, now = Date.now()) {
  const ra = Number(hdr(res, "retry-after"));
  if (hdr(res, "retry-after") !== null && Number.isFinite(ra) && ra >= 0) return Math.max(1, Math.ceil(ra / 60));
  const rs = Number(hdr(res, "x-ratelimit-reset"));
  if (hdr(res, "x-ratelimit-reset") !== null && Number.isFinite(rs) && rs > 0) {
    return Math.max(1, Math.ceil((rs * 1000 - now) / 60000));
  }
  return null;
}

// json: cuerpo de la respuesta de error (o null). Un 403 es límite (primario o secundario) si trae
// x-ratelimit-remaining 0, retry-after, o un mensaje con "rate limit"; si no, es token.
function checkAuth(res, now, json = null) {
  const msg = json && typeof json.message === "string" ? json.message : "";
  const limited =
    res.status === 429 ||
    (res.status === 403 &&
      (hdr(res, "x-ratelimit-remaining") === "0" || hdr(res, "retry-after") !== null || msg.includes("rate limit")));
  if (limited) {
    const min = retryMinutes(res, now);
    throw new SyncError(
      "limite",
      min === null ? "Límite de GitHub: se reintenta más tarde" : `Límite de GitHub: reintento en ${min} min`
    );
  }
  if (res.status === 401 || res.status === 403) {
    throw new SyncError("token", "Token inválido o caducado");
  }
}

// fetch con tiempo máximo; si readJson, el cuerpo también se lee dentro del plazo.
async function call(f, url, opts, timeoutMs, readJson) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await f(url, { ...opts, signal: ctl.signal });
    let json = null;
    if (res.ok) {
      if (readJson) json = await res.json();
    } else {
      try { json = await res.json(); } catch (e) { json = null; }
    }
    return { res, json };
  } catch (e) {
    if (ctl.signal.aborted) throw new SyncError("red", "Sin conexión (tiempo agotado)");
    throw new SyncError("red", "Sin conexión");
  } finally {
    clearTimeout(timer);
  }
}

const BAD_REMOTE = "habitos.json remoto dañado: no se sobrescribe. Corrígelo o bórralo en el repo de datos";
const NO_ACCESS = "Sin acceso al repo: revisa el nombre (usuario/repo) y los permisos del token";
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

// Valida el JSON crudo del remoto antes de normalizar. Lanza SyncError.
export function parseRemote(text) {
  let raw;
  try {
    if (!text || !text.trim()) throw new Error("vacío");
    raw = JSON.parse(text);
  } catch (e) {
    throw new SyncError("remoto", BAD_REMOTE);
  }
  if (!isObj(raw)) throw new SyncError("remoto", BAD_REMOTE);
  if (typeof raw.version === "number" && raw.version > 2) {
    throw new SyncError("version", "Datos de una versión nueva: actualiza la app");
  }
  if (!isObj(raw.habits)) throw new SyncError("remoto", BAD_REMOTE);
  for (const k of ["marks", "removed"]) {
    if (k in raw && !isObj(raw[k])) throw new SyncError("remoto", BAD_REMOTE);
  }
  return normalize(raw);
}

// Descriptor del archivo que se sincroniza: ruta, cómo validarlo, fusionarlo y escribirlo.
// Los hábitos son el valor por defecto; pendientes.json usa otro (ver pendientes-sync.js).
export const HABITS_FILE = {
  path: "habitos.json",
  parse: parseRemote,
  empty: emptyDoc,
  merge,
  canon,
  tooBig: "habitos.json supera 1 MB: no se sobrescribe (ver ROADMAP)",
  commit: "sync: telefono",
  maxBytes: 0, // 0 = sin tope propio al escribir (como hasta ahora)
};

async function fetchRemote(url, repoUrl, token, f, timeoutMs, now, keepalive = false, file = HABITS_FILE) {
  const opts = { headers: headers(token), cache: "no-store" };
  if (keepalive) opts.keepalive = true; // GET sin cuerpo: siempre cabe
  const { res, json: j } = await call(f, url, opts, timeoutMs, true);
  checkAuth(res, now, j);
  if (res.status === 404) {
    // ¿falta el archivo (remoto vacío) o no hay acceso al repo?
    const r2 = await call(f, repoUrl, opts, timeoutMs, false);
    checkAuth(r2.res, now, r2.json);
    if (r2.res.status === 404) throw new SyncError("sinacceso", NO_ACCESS);
    if (!r2.res.ok) throw new SyncError("http", `Error ${r2.res.status} al leer`);
    return { doc: file.empty(), sha: null };
  }
  if (!res.ok) throw new SyncError("http", `Error ${res.status} al leer`);
  // content vacío con tamaño > 0 (o encoding "none") = archivo > 1 MB: la API no lo entrega
  if (j && !j.content && (j.encoding === "none" || j.size > 0)) {
    throw new SyncError("capacidad", file.tooBig);
  }
  let text;
  try {
    text = b64decode((j && j.content) || "");
  } catch (e) {
    throw new SyncError("remoto", BAD_REMOTE);
  }
  return { doc: file.parse(text), sha: j.sha };
}

// true si el cuerpo serializado cabe en una petición keepalive (< 64 KB).
export function canKeepalive(bodyStr) {
  return new TextEncoder().encode(bodyStr).length < KEEPALIVE_MAX;
}

// Clasifica la respuesta de GET repos/{repo} al validar un token.
export function classifyRepoCheck(status, json) {
  if (status === 401) return { ok: false, msg: "Token inválido" };
  if (status === 404) return { ok: false, msg: NO_ACCESS };
  if (status === 200) {
    if (json && json.permissions && json.permissions.push === false) {
      return { ok: false, msg: "El token es de solo lectura" };
    }
    return { ok: true, msg: "" };
  }
  return { ok: false, msg: `No se pudo validar el token (error ${status})` };
}

// Valida token y repo antes de guardar. Lanza SyncError("red") sin conexión.
export async function checkRepo({ repo, token, fetchFn = fetch, timeoutMs = TIMEOUT_MS }) {
  const { res } = await call(fetchFn, `${API}/repos/${repo}`, { headers: headers(token), cache: "no-store" }, timeoutMs, false);
  let json = null;
  if (res.status === 200) {
    try { json = await res.json(); } catch (e) { json = null; }
  }
  return classifyRepoCheck(res.status, json);
}

// Devuelve { doc, wrote }. Lanza SyncError.
export async function syncDoc({
  repo, token, doc, fetchFn = fetch, sleep = sleepReal,
  timeoutMs = TIMEOUT_MS, keepalive = false, now = Date.now(), file = HABITS_FILE,
}) {
  const repoUrl = `${API}/repos/${repo}`;
  const url = `${repoUrl}/contents/${file.path}`;
  for (let attempt = 0; ; attempt++) {
    const remote = await fetchRemote(url, repoUrl, token, fetchFn, timeoutMs, now, keepalive, file);
    const m = file.merge(doc, remote.doc);
    const mCanon = file.canon(m);
    if (mCanon === file.canon(remote.doc)) return { doc: m, wrote: false };
    if (file.maxBytes && new TextEncoder().encode(mCanon).length > file.maxBytes) {
      throw new SyncError("capacidad", file.tooBig);
    }
    const body = { message: file.commit, content: b64encode(mCanon) };
    if (remote.sha) body.sha = remote.sha;
    const bodyStr = JSON.stringify(body);
    const opts = {
      method: "PUT",
      headers: { ...headers(token), "Content-Type": "application/json" },
      body: bodyStr,
      cache: "no-store",
    };
    if (keepalive && canKeepalive(bodyStr)) opts.keepalive = true;
    const { res, json: pj } = await call(fetchFn, url, opts, timeoutMs, false);
    checkAuth(res, now, pj);
    if (res.ok) return { doc: m, wrote: true };
    if ((res.status === 409 || res.status === 422) && attempt < DELAYS.length) {
      await sleep(DELAYS[attempt]);
      continue;
    }
    throw new SyncError("http", `Error ${res.status} al escribir`);
  }
}
