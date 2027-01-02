import { lstat, open, opendir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { symbols } from "./project-symbols.mjs";

const caches = new Map();
const excluded = /^(?:\..*|node_modules|target|dist|out|build|coverage|vendor|generated|__pycache__|venv|package-lock\.json|.*\.(?:lock|map|pem|key|crt|pfx|p12|sqlite|db|png|jpg|gif|zip|exe|dll|wasm|pdf)|.*\.min\..*|.*(?:secret|credential|password|passwd|private[_-]?key|id_rsa|id_ed25519|id_ecdsa|id_dsa).*|env(?:\..*)?)$/i;
const sensitive = /-----BEGIN [^-\r\n]*PRIVATE KEY|(?:password|passwd|secret|token|api[_-]?key|authorization|access[_-]?key|client[_-]?secret)["']?\s*[:=]\s*\S|Bearer\s+[\w.-]+|(?:sk-|gh[pousr]_|github_pat_|AKIA)[\w-]{12,}|:\/\/[^/\s]+:[^/\s]+@/i;

export function eligible(path) {
  const parts = path.split("/");
  if (!path || path.length > 1024 || parts.length > 32 || /[:\\\x00-\x1f]/.test(path) ||
      parts.some(p => !p || /[. ]$/.test(p) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p))) return false;
  return !parts.some(p => excluded.test(p));
}

function version(s) {
  return [s.dev, s.ino, s.size, s.ctimeNs, s.mtimeNs].join("/");
}

async function checked(root, path) {
  if (path && !eligible(path)) throw Error("Ungültiger Kontextpfad");
  const file = join(root, path);
  if (await realpath(file) !== file) throw Error("Verweis im Kontextpfad");
  return lstat(file, { bigint: true });
}

// Nur Metadaten und begrenzte Symboltabellen bleiben im Speicher.
export async function inspect(root, path, previous, check) {
  try {
    check();
    const before = await checked(root, path);
    if (before.nlink !== 1n || !before.isFile() || !before.size || before.size > 131072n) return;
    const stamp = version(before);
    if (previous?.stamp === stamp) return { entry: previous };
    const file = await open(join(root, path), "r");
    try {
      if (version(await file.stat({ bigint: true })) !== stamp ||
          version(await checked(root, path)) !== stamp) return;
      const bytes = Buffer.alloc(Number(before.size));
      for (let offset = 0; offset < bytes.length;) {
        check();
        const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
        if (!bytesRead) return;
        offset += bytesRead;
      }
      check();
      if (version(await file.stat({ bigint: true })) !== stamp || version(await checked(root, path)) !== stamp) return;
      const text = new TextDecoder("utf8", { fatal: true }).decode(bytes);
      if (/[\x00-\x08\x0e-\x1f]/.test(text) || sensitive.test(text)) return;
      return { entry: { stamp, ...symbols(path, text) }, text };
    } finally { await file.close(); }
  } catch { check(); }
}

async function* walk(root, cache) {
  const dirs = [""];
  for (let i = 0; i < dirs.length; i++) {
    const dir = dirs[i];
    try {
      if (!(await checked(root, dir)).isDirectory()) continue;
      for await (const item of await opendir(join(root, dir))) {
        const path = dir ? dir + "/" + item.name : item.name;
        if (eligible(path)) {
          if (item.isDirectory()) {
            if (dirs.length < 4096) dirs.push(path);
            else cache.partial = true;
          }
          if (item.isFile()) { yield path; continue; }
        }
        yield null;
      }
    } catch { cache.partial = true; }
    yield null;
  }
}

function close(cache) {
  clearTimeout(cache.timer);
  void cache.cursor?.return().catch(() => {});
  cache.cursor = undefined;
}

// Pro Projekt nur ein Schreiber. Wartende Anfragen aktualisieren ihren eigenen Fokus.
export async function update(root, identity, focus, check) {
  const key = JSON.stringify([root, String(identity.dev), String(identity.ino)]);
  let cache = caches.get(key);
  if (!cache) {
    if (caches.size >= 3) {
      const oldest = [...caches.keys()].find(k => !caches.get(k).pending);
      if (!oldest) return { entries: new Map(), truncated: true };
      close(caches.get(oldest));
      caches.delete(oldest);
    }
    cache = { entries: new Map(), partial: false, pending: 0, tail: Promise.resolve() };
    caches.set(key, cache);
  }
  if (cache.pending >= 8) return { entries: new Map(), truncated: true };
  cache.pending++;
  const previous = cache.tail;
  let release;
  cache.tail = new Promise(resolve => { release = resolve; });
  await previous;
  clearTimeout(cache.timer);
  try {
    check();
    const until = performance.now() + 1200;
    if (!cache.cursor) {
      cache.partial = false;
      cache.cursor = walk(root, cache);
      cache.seen = new Set();
    }
    const batch = new Set(focus);
    async function refresh(path) {
      const result = await inspect(root, path, cache.entries.get(path), check);
      if (!result) { cache.entries.delete(path); return; }
      // Fokus und kürzlich geprüfte Dateien am Ende halten.
      cache.entries.delete(path);
      if (cache.entries.size >= 2048) {
        const first = cache.entries.keys().next().value;
        cache.entries.delete(first);
        cache.seen.delete(first);
        cache.partial = true;
      }
      cache.entries.set(path, result.entry);
      cache.seen.add(path);
    }
    async function flush() {
      const queue = [...batch];
      batch.clear();
      async function worker() {
        while (queue.length) {
          check();
          await refresh(queue.shift());
        }
      }
      const results = await Promise.allSettled(Array.from({ length: 4 }, worker));
      for (const result of results) if (result.status === "rejected") throw result.reason;
    }
    await flush();
    let scanned = 0;
    for (let i = 0; i < 768 && scanned < 192; i++) {
      check();
      if (i && i % 16 === 0 && performance.now() >= until) break;
      const { value, done } = await cache.cursor.next();
      if (done) {
        await flush();
        cache.cursor = undefined;
        for (const path of cache.entries.keys()) if (!cache.seen.has(path)) cache.entries.delete(path);
        break;
      }
      if (value && !focus.has(value)) {
        batch.add(value);
        scanned++;
        if (batch.size >= 16) await flush();
      }
    }
    await flush();
    check();
    return { entries: new Map(cache.entries), truncated: !!cache.cursor || cache.partial };
  } finally {
    cache.pending--;
    release();
    if (cache.cursor) cache.timer = setTimeout(() => close(cache), 60000).unref();
  }
}
