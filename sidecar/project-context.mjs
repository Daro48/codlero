import { realpath, stat } from "node:fs/promises";
import { eligible, inspect, update } from "./project-index.mjs";
import { moduleNames, words } from "./project-symbols.mjs";

function rank(path, entry, terms, focus, dependencies, targets) {
  let score = 0, line = 1, kind = "file", best = 0;
  const reasons = [];
  function hit(points, reason, type, at = 1) {
    score += points;
    reasons.push(reason + " +" + points);
    if (points > best) { kind = type; line = at; best = points; }
  }
  const names = new Set(words(path));
  for (const term of terms) {
    if (entry.definitions.has(term)) hit(80, "Definition " + term, "symbol", entry.definitions.get(term));
    else if (entry.references.has(term)) hit(25, "Referenz " + term, "reference", entry.references.get(term));
    if (names.has(term)) hit(20, "Pfad " + term, "file");
  }
  if (focus.has(path)) {
    score += 50;
    reasons.push("Ausgangsdatei +50");
  } else {
    const source = moduleNames(path).map(name => dependencies.get(name)).find(Boolean);
    if (source) hit(35, "Import aus " + source, "dependency");
    for (const [spec, at] of entry.imports) {
      if (targets.has(spec)) { hit(30, "Importiert " + spec, "dependency", at); break; }
    }
  }
  return { path, score, line, kind, reason: "Heuristisch: " + reasons.join(", ") };
}

export async function collectProjectContext(cwd, request, signal) {
  const check = () => signal?.throwIfAborted();
  check();
  const { query, activePath, paths = [], maxChars, maxFiles } = request;
  if (typeof query !== "string" || !Array.isArray(paths) ||
      (activePath !== undefined && typeof activePath !== "string") ||
      ![maxChars, maxFiles].every(n => Number.isSafeInteger(n) && n >= 0))
    throw Error("Ungültige Kontextanfrage");
  const sources = [];
  if (!maxChars || !maxFiles) return { sources, truncated: true };
  const root = await realpath(cwd);
  const identity = await stat(root, { bigint: true });
  if (!identity.isDirectory()) throw Error("Ungültiges Projekt");
  const selected = paths.slice(0, 32);
  if (selected.some(path => typeof path !== "string")) throw Error("Ungültige Kontextanfrage");
  if (activePath) selected.unshift(activePath);
  const focus = new Set(selected.filter(p => p.length <= 1024).map(p => p.replaceAll("\\", "/")).filter(eligible));
  const terms = [...new Set(words(query.slice(0, 4096)))];
  const { entries, truncated: pending } = await update(root, identity, focus, check);
  let truncated = pending || paths.length > 32 || terms.length > 24 || query.length > 4096;
  terms.length = Math.min(24, terms.length);
  const dependencies = new Map(), targets = new Set();
  for (const path of focus) {
    for (const spec of entries.get(path)?.imports.keys() ?? []) dependencies.set(spec, path);
    for (const name of moduleNames(path)) targets.add(name);
  }
  const candidates = [];
  for (const [path, entry] of entries) {
    if (entry.partial) truncated = true;
    const item = rank(path, entry, terms, focus, dependencies, targets);
    if (item.score) candidates.push(item);
  }
  candidates.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  let remaining = Math.min(maxChars, 65536), attempts = 0;
  const deadline = performance.now() + 800;
  for (const { line, ...item } of candidates) {
    check();
    if (!remaining || sources.length >= Math.min(maxFiles, 32) || ++attempts > 64 || (attempts > 1 && performance.now() >= deadline)) {
      truncated = true;
      break;
    }
    const result = await inspect(root, item.path, null, check);
    if (!result || result.entry.stamp !== entries.get(item.path).stamp) {
      truncated = true;
      continue;
    }
    const lines = result.text.split(/\r\n?|\n/);
    const limit = Math.min(remaining, 4096);
    let startLine = line;
    while (startLine > 1 && startLine > line - 3 &&
      lines.slice(startLine - 2, line).join("\n").length <= limit) startLine--;
    let text = lines.slice(startLine - 1, line + 12).join("\n").slice(0, limit);
    if (/[\uD800-\uDBFF]$/.test(text)) text = text.slice(0, -1);
    if (text.length < result.text.length) truncated = true;
    if (!text) continue;
    remaining -= text.length;
    sources.push({ ...item, text, startLine, endLine: startLine + text.split("\n").length - 1 });
  }
  const after = await stat(root, { bigint: true });
  if (await realpath(cwd) !== root || identity.dev !== after.dev || identity.ino !== after.ino)
    throw Error("Projekt gewechselt");
  check();
  return { sources, truncated };
}
