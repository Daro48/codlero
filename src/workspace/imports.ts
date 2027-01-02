import type { DirEntry } from "../files-tree.ts";
import { isHeavy } from "../files-tree.ts";
import { movedPath, validPath } from "../editor-tabs.ts";

type Source = { text: string | null; revision?: string };
type Edit = { path: string; text: string; expectedRevision: string; preview: string[] };
const extensions = ["", ".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs", ".json"];

function resolve(file: string, spec: string, files: Set<string>) {
  const parts = file.split("/").slice(0, -1);
  for (const part of spec.split("/")) {
    if (part === "..") {
      if (!parts.pop()) return;
    } else if (part && part !== ".") parts.push(part);
  }
  const base = parts.join("/");
  const candidates = extensions.flatMap(ext => [base + ext, base + "/index" + ext]);
  if (/\.js$/.test(base)) candidates.push(base.slice(0,-3) + ".ts", base.slice(0,-3) + ".tsx");
  const matches = candidates.filter(p => files.has(p));
  if (matches.length === 1) return matches[0];
}

function relative(file: string, target: string) {
  const a = file.split("/").slice(0,-1), b = target.split("/");
  while (a.length && b.length > 1 && a[0] === b[0]) { a.shift(); b.shift(); }
  return (a.length ? "../".repeat(a.length) : "./") + b.join("/");
}

export async function planImports(from: string, to: string,
  list: (path:string)=>Promise<DirEntry[]>, read: (path:string)=>Promise<Source>) {
  const dirs = [""], files = new Set<string>();
  for (const dir of dirs) {
    for (const entry of await list(dir)) {
      if (!validPath(entry.path) || isHeavy(entry) || entry.name === ".git") continue;
      if (entry.isDir) dirs.push(entry.path);
      else files.add(entry.path);
      if (dirs.length + files.size > 5000) throw Error("Mehr als 5000 Einträge");
    }
  }
  const move = (path:string) => movedPath(path, from, to);
  const after = new Set([...files].map(move));
  const edits: Edit[] = [];
  // Vite liefert das CommonJS-Modul im Produktionspaket als Default-Export.
  const { default: ts } = await import("typescript");
  for (const file of files) {
    if (!/\.[cm]?[jt]sx?$/i.test(file)) continue;
    const { text, revision } = await read(file);
    if (!text || !revision || !text.includes(".")) continue;
    const ast = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
    const path = move(file);
    const changes: { start:number; end:number; value:string; label:string }[] = [];
    function visit(node: import("typescript").Node) {
      const literal = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier :
        ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword ? node.arguments[0] : undefined;
      if (literal && ts.isStringLiteral(literal) && /^\.\.?\//.test(literal.text)) {
        const spec = literal.text;
        const target = resolve(file, spec, files);
        if (!target || (target === move(target) && path === file)) return;
        const dest = move(target);
        if (resolve(path, spec, after) === dest) return;
        let next = relative(path, dest);
        const short = next.replace(/\.[cm]?[jt]sx?$/, /\.js$/.test(spec) ? ".js" : "");
        if ((!/\.[^/]+$/.test(spec) || /\.js$/.test(spec)) && resolve(path,short,after) === dest) next = short;
        if (resolve(path,next,after) !== dest) return;
        changes.push({start:literal.getStart(ast), end:literal.end, value:JSON.stringify(next), label:spec + " → " + next});
      } else ts.forEachChild(node, visit);
    }
    visit(ast);
    if (!changes.length) continue;
    let updated = text;
    for (const c of changes.reverse()) updated = updated.slice(0,c.start) + c.value + updated.slice(c.end);
    edits.push({path, text:updated, expectedRevision:revision, preview:changes.map(c=>c.label)});
  }
  return edits;
}
