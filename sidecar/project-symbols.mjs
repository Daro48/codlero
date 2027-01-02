import { posix } from "node:path";

export function words(text) {
  return text.toLowerCase().match(/[\p{L}\p{N}_$]+/gu)?.filter(w => w.length <= 64) ?? [];
}

// Sprachfamilien analog language-core, ohne Editor- oder LSP-Prozess.
export function symbols(path, text) {
  const definitions = new Map(), references = new Map(), imports = new Map();
  const python = /\.pyi?$/.test(path), rust = path.endsWith(".rs");
  const js = /\.[cm]?[jt]sx?$/.test(path);
  let partial = false, number = 0;
  function add(map, key, limit) {
    if (map.has(key)) return;
    if (map.size >= limit || key.length > 128) partial = true;
    else map.set(key, number);
  }
  for (const raw of text.split(/\r\n?|\n/)) {
    number++;
    if (raw.length > 2048) partial = true;
    const line = raw.slice(0, 2048).trim();
    if (!line || /^(?:\/\/|# |\/\*|\*)/.test(line)) continue;
    const declaration = python ? /^(?:async\s+)?(?:def|class)\s+(\w+)/ :
      rust ? /\b(?:fn|struct|trait|enum|type|const|static|mod)\s+(\w+)/ :
      /\b(?:function(?:\s*\*)?|class|interface|type|enum|const|let|var|func|struct)\s+([\p{L}_$][\p{L}\p{N}_$]*)/u;
    for (const [, name] of line.matchAll(new RegExp(declaration, declaration.flags + "g")))
      add(definitions, name.toLowerCase(), 48);
    for (const word of words(line)) add(references, word, 160);
    const dir = posix.dirname(path);
    if (js) {
      for (const [, spec] of line.matchAll(/\b(?:from|import|require)\s*\(?\s*["'](\.[^"']+)["']/g))
        add(imports, posix.join(dir, spec), 32);
    } else if (python) {
      const spec = /^(?:from|import)\s+([.\w]+)/.exec(line)?.[1];
      if (spec) {
        const dots = spec.match(/^\.+/)?.[0].length ?? 0;
        const module = spec.slice(dots).replaceAll(".", "/");
        if (!dots) add(imports, module, 32);
        add(imports, posix.join(dir, "../".repeat(Math.max(0, dots - 1)), module), 32);
      }
    } else if (rust) {
      const spec = /\b(?:mod|use)\s+((?:\w+::)*\w+)/.exec(line)?.[1];
      if (spec) {
        const parts = spec.split("::");
        let base = dir;
        if (parts[0] === "crate") {
          base = path.includes("src/") ? path.slice(0, path.lastIndexOf("src/") + 3) : dir;
          parts.shift();
        } else if (parts[0] === "self") parts.shift();
        else if (parts[0] === "super") { base = posix.dirname(dir); parts.shift(); }
        for (const part of parts.slice(0, 10)) add(imports, base = posix.join(base, part), 32);
      }
    }
  }
  return { definitions, references, imports, partial };
}

export function moduleNames(path) {
  const stem = path.replace(/\.(?:[cm]?[jt]sx?|pyi?|rs)$/, "");
  const names = [path, stem, stem.replace(/\/(?:index|__init__|mod)$/, "")];
  if (/\.[cm]?tsx?$/.test(path)) names.push(stem + path.slice(stem.length).replace("ts", "js").replace("jsx", "js"));
  return names;
}
