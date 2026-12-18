// Sincronización con GitHub Contents API (ver FORMATO.md).
import { canon, merge, emptyDoc, normalize } from "./core.js";

const API = "https://api.github.com";
const PATH = "habitos.json";
const DELAYS = [1000, 2000, 4000];

export class SyncError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind; // "token" | "red" | "http"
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

function checkAuth(res) {
  if (res.status === 401 || res.status === 403) {
    throw new SyncError("token", "Token inválido o caducado");
  }
}

async function fetchRemote(url, token, f) {
  let res;
  try {
    res = await f(url, { headers: headers(token), cache: "no-store" });
  } catch (e) {
    throw new SyncError("red", "Sin conexión");
  }
  checkAuth(res);
  if (res.status === 404) return { doc: emptyDoc(), sha: null };
  if (!res.ok) throw new SyncError("http", `Error ${res.status} al leer`);
  const j = await res.json();
  let doc;
  try {
    doc = normalize(JSON.parse(b64decode(j.content || "")));
  } catch (e) {
    throw new SyncError("http", "habitos.json remoto no es válido");
  }
  return { doc, sha: j.sha };
}

// Devuelve { doc, wrote }. Lanza SyncError.
export async function syncDoc({ repo, token, doc, fetchFn = fetch, sleep = sleepReal }) {
  const url = `${API}/repos/${repo}/contents/${PATH}`;
  for (let attempt = 0; ; attempt++) {
    const remote = await fetchRemote(url, token, fetchFn);
    const m = merge(doc, remote.doc);
    if (canon(m) === canon(remote.doc)) return { doc: m, wrote: false };
    const body = { message: "sync: telefono", content: b64encode(canon(m)) };
    if (remote.sha) body.sha = remote.sha;
    let res;
    try {
      res = await fetchFn(url, {
        method: "PUT",
        headers: { ...headers(token), "Content-Type": "application/json" },
        body: JSON.stringify(body),
        cache: "no-store",
      });
    } catch (e) {
      throw new SyncError("red", "Sin conexión");
    }
    checkAuth(res);
    if (res.ok) return { doc: m, wrote: true };
    if ((res.status === 409 || res.status === 422) && attempt < DELAYS.length) {
      await sleep(DELAYS[attempt]);
      continue;
    }
    throw new SyncError("http", `Error ${res.status} al escribir`);
  }
}
