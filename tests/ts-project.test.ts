import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { createTsProject } from "../src/ts-project.ts";
import type { ProjectDiagnostic } from "../src/ts-protocol.ts";

const options = { strict: true, lib: ["ES2022"], module: "ESNext", moduleResolution: "bundler", target: "ES2022" };
function setup(input: Record<string, unknown>) {
  const project = createTsProject();
  const files = Object.entries(input).map(([path, value]) => ({
    path: "/app/" + path, text: typeof value === "string" ? value : JSON.stringify(value), version: "1",
  }));
  project.initialize({ projectId: "test", root: "/app", files });
  return { ...project, diagnostics: () => project.request("diagnostics", {}) as ProjectDiagnostic[] };
}

test("unreferenced config follows open roots across initialize, close and deletion", () => {
  const p = createTsProject();
  const path = "/app/page.ts";
  const text = "export const n: number = null;";
  const codes = () => (p.request("diagnostics", {}) as ProjectDiagnostic[]).map(d => d.code);
  p.initialize({ projectId: "draft", root: "/app", files: [
    { path: "/app/tsconfig.json", text: JSON.stringify({ compilerOptions: options, files: ["main.ts"] }), version: "1" },
    { path: "/app/main.ts", text: "", version: "1" },
    { path: "/app/tsconfig.next.json", text: JSON.stringify({ compilerOptions: options, files: ["page.ts"] }), version: "1" },
    { path, text, version: "1", open: true },
  ] });
  assert.deepEqual(codes(), [2322]);
  p.update([{ path, text, version: "2", open: false }]);
  assert.deepEqual(codes(), []);
  p.update([{ path, text, version: "3", open: true }]);
  assert.deepEqual(codes(), [2322]);
  p.update([{ path, text: null, version: "closed", open: false },
    { path, text: null, version: "removed" }]);
  assert.deepEqual(codes(), []);
  assert.equal(p.request("hover", { path, offset: 13 }), undefined);
  p.dispose();
});

test("matches installed tsc --noEmit", () => {
  const dir = "tests/fixtures/ts-project";
  const cli = createRequire(import.meta.url).resolve("typescript/bin/tsc");
  const result = spawnSync(process.execPath, [cli, "--noEmit", "--pretty", "false", "-p", dir], { encoding: "utf8" });
  const project = setup(Object.fromEntries(["tsconfig.json", "index.ts"].map(name =>
    [name, readFileSync(dir + "/" + name, "utf8")])));
  const codes = [...result.stdout.matchAll(/error TS(\d+)/g)].map(m => Number(m[1]));
  assert.deepEqual(codes, [2322], result.stdout);
  assert.deepEqual(project.diagnostics().map(d => d.code), codes);
  const valid = spawnSync(process.execPath, [cli, "--noEmit", "--pretty", "false", "-p", dir,
    "--strictNullChecks", "false"], { encoding: "utf8" });
  assert.equal(valid.status, 0, valid.stdout + valid.stderr);
  const config = JSON.parse(readFileSync(dir + "/tsconfig.json", "utf8"));
  config.compilerOptions.strictNullChecks = false;
  project.update([{ path: "/app/tsconfig.json", text: JSON.stringify(config), version: "2" }]);
  assert.deepEqual(project.diagnostics(), []);
  project.dispose();
});

test("extended config, barrel, exports, aliases and overlay on closed dependency", () => {
  const source = 'import { value } from "@/barrel"; import { size } from "pkg"; export const total: number = value + size;';
  const p = setup({
    "base.json": { compilerOptions: { ...options, paths: { "@/*": ["./src/*"] } } },
    "tsconfig.json": { extends: "./base.json", include: ["src"], exclude: ["src/ignored.ts"] },
    "src/ignored.ts": "const bad = ;",
    "src/barrel.ts": 'export * from "./value";',
    "src/value.ts": "export const value = 2;",
    "src/main.ts": source,
    "node_modules/pkg/package.json": { exports: { ".": { types: "./types.d.ts" } } },
    "node_modules/pkg/types.d.ts": "export declare const size: number;",
  });
  assert.deepEqual(p.diagnostics(), []);
  const ignored = "/app/src/ignored.ts";
  p.update([{ path: ignored, text: "const bad = ;", version: "2", open: true }]);
  assert.deepEqual(p.diagnostics().map(d => d.code), [1109]);
  p.update([{ path: ignored, text: null, version: "3", open: false }]);
  assert.deepEqual(p.diagnostics(), []);
  const params = { path: "/app/src/main.ts", offset: source.lastIndexOf("value") };
  for (const method of ["hover", "definition", "references", "rename"]) {
    const result = structuredClone(p.request(method, { ...params, newName: "count" }));
    assert.ok(result);
    if (method === "definition") assert.ok(Array.isArray(result) && result.some(d => d.fileName === "/app/src/value.ts"));
    if (method === "references") assert.ok(Array.isArray(result) && result.some(g =>
      g.references.some((r: { fileName: string }) => r.fileName === "/app/src/value.ts")));
    if (method === "rename") assert.ok(Array.isArray(result) && result.some(e =>
      e.path === params.path && e.start === params.offset && e.length === 5 && e.newText === "count"));
  }
  const path = "/app/src/value.ts";
  p.update([{ path, text: 'export const value = "bad";', version: "2", open: true }]);
  p.update([{ path, text: "export const value = 3;", version: "3" }]);
  assert.deepEqual(p.diagnostics().map(d => d.code), [2322]);
  p.update([{ path, text: null, version: "4", open: false }]);
  assert.deepEqual(p.diagnostics(), []);
  p.dispose();
});

test("late @types, absolute imports, config changes and project switch", () => {
  const config = { ...options, types: ["demo"] };
  const path = "/app/node_modules/@types/demo/index.d.ts";
  const p = setup({
    "tsconfig.json": { compilerOptions: config },
    "a.ts": 'import { n } from "/app/b"; export const v: number = n + globalNumber;',
    "b.ts": "export const n = 1;",
  });
  assert.ok(p.diagnostics().some(d => d.code === 2688));
  const missing = p.request("missingFiles", {});
  assert.ok(Array.isArray(missing) && missing.every(s => typeof s === "string") && missing.includes(path));
  p.update([{ path, text: "declare const globalNumber: number;", version: "1" }]);
  assert.deepEqual(p.diagnostics(), []);
  p.update([{ path, text: "declare const globalNumber: string;", version: "1", open: true }]);
  p.update([{ path, text: null, version: "removed" }]);
  assert.deepEqual(p.diagnostics().map(d => d.code), [2322]);
  p.update([{ path, text: null, version: "closed", open: false }]);
  assert.ok(p.diagnostics().some(d => d.code === 2688));
  p.update([{ path: "/app/tsconfig.json", text: JSON.stringify({ compilerOptions: options }), version: "2" }]);
  assert.deepEqual(p.diagnostics().map(d => d.code), [2304]);
  p.initialize({ root: "/new", projectId: "next", files: [
    { path: "/new/a.ts", text: "export const n: number = 1;", version: "1" },
  ] });
  assert.deepEqual(p.diagnostics(), []);
  assert.equal(p.request("hover", { path: "/app/b.ts", offset: 13 }), undefined);
  p.dispose();
});

test("nested jsconfig reports JS, config and syntax errors", () => {
  const p = setup({
    "sub/jsconfig.json": { compilerOptions: { ...options, checkJs: true, unknownSetting: true } },
    "sub/index.js": "/** @type {number} */\nconst x = 'error';",
    "other.ts": "const invalid = ;",
  });
  const diagnostics = p.diagnostics();
  for (const code of [2322, 5023, 1109]) assert.ok(diagnostics.some(d => d.code === code), JSON.stringify(diagnostics));
});

test("worker results survive structured cloning with UTF-16 offsets", () => {
  const text = '/* 🧪 */ export function add(n:number){return n+1}\nadd(1);\nMath.abs(1);\nMath.abss(1);';
  const path = "/app/main.ts";
  const p = setup({ "tsconfig.json": { compilerOptions: options }, "main.ts": text });
  const ask = (method: string, args: object) => structuredClone(p.request(method, { path, ...args }));
  const offset = text.indexOf("abs");
  const info = ask("completion", { offset, triggerCharacter: "." }) as { entries: { name: string }[] };
  assert.ok(info.entries.some(e => e.name === "abs"));
  assert.ok(ask("completionDetails", { offset, name: "abs" }));
  assert.ok(ask("signatureHelp", { offset: text.indexOf("add(1)") + 4 }));
  const [error] = p.diagnostics();
  assert.equal(error.start, text.indexOf("abss"));
  for (const [method, args] of Object.entries({
    codeFixes: { start: error.start, end: error.start + error.length, codes: [error.code] },
    symbols: { query: "add", maxResults: 10 },
    format: {},
  })) {
    const result = ask(method, args);
    assert.ok(Array.isArray(result) && result.length > 0, method);
  }
  p.request("dispose", {});
});

test("composite reference resolves unbuilt source and validates consumer", () => {
  const p = setup({
    "tsconfig.json": { files: [], references: [{ path: "./client" }] },
    "client/tsconfig.json": { compilerOptions: { ...options, composite: true }, references: [{ path: "../core" }] },
    "core/tsconfig.json": { compilerOptions: { ...options, composite: true } },
    "core/index.ts": "export const item = 1;",
    "client/index.ts": 'import { item } from "../core/index"; export const name: string = item;',
  });
  assert.deepEqual(p.diagnostics().map(d => d.code), [2322]);
});
