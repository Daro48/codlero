// From project root: node tests/git/native.mjs [workspace-ref]
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { resolve, join } from "node:path";
import { stripTypeScriptTypes } from "node:module";
import { authors, cleanEditors, groups } from "../../src/git/model.ts";

const tmp = mkdtempSync(resolve("tests/git/isolated-"));
const repo = join(tmp, "repo");
const read = file => readFileSync(file, "utf8");
const env = { ...process.env, HOME: tmp, XDG_CONFIG_HOME: tmp };
for (const key of Object.keys(env)) if (/^GIT_/i.test(key)) delete env[key];
const run = (cwd, bin, ...args) => execFileSync(bin, args, { cwd, env, encoding: "utf8" });
const git = (...args) => run(repo, "git", ...args);
const moduleFrom = source => import("data:text/javascript;base64," +
  Buffer.from(stripTypeScriptTypes(source)).toString("base64"));

try {
  run(".", "git", "clone", "--quiet", "--no-local", "--single-branch", "--", resolve("."), repo);
  git("remote", "remove", "origin");
  assert.match(read("src-tauri/src/lib.rs"), /git::control::git_control,/);
  const rust = read("src-tauri/src/git/control.rs");
  assert.match(rust, /#\[tauri::command\]\s+pub\(crate\) async fn git_control\([\s\S]*?project_path: String,\s+request: Request,[\s\S]*?execute\(&dir, request\).await/);
  // Replace only the AppHandle/lock boundary. Keep production request decoding and execute().
  writeFileSync(join(tmp, "Cargo.toml"), `[package]
name = "git_probe"
version = "0.1.0"
edition = "2021"
[workspace]
[[bin]]
name = "probe"
path = "main.rs"
[dependencies]
tempfile = "3"
sha2 = "0.11"
serde = { version = "1", features = ["derive"] }
serde_json = "1"
tokio = { version = "1", features = ["process","io-util","rt","macros"] }
`);
  writeFileSync(join(tmp, "main.rs"), rust.split("#[cfg(test)]")[0]
    .replace(/#\[tauri::command\][\s\S]*?\n}/, "") + `
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;
#[tokio::main(flavor="current_thread")]
async fn main() {
    let request = serde_json::from_reader(std::io::stdin()).unwrap();
    let dir = std::env::current_dir().unwrap();
    let result = execute(&dir, request).await;
    println!("{}", serde_json::to_string(&result).unwrap());
}
`);
  run(tmp, "cargo", "build", "--offline", "--target-dir", join(tmp, "target"));
  const invoke = (command, payload) => {
    assert.equal(command, "git_control");
    assert.equal(payload.projectPath, repo);
    const result = JSON.parse(execFileSync(join(tmp, "target/debug/probe"), {
      cwd: repo, env, input: JSON.stringify(payload.request), encoding: "utf8"
    }));
    if ("Err" in result) throw Error(result.Err);
    return result.Ok;
  };
  const factory = await moduleFrom(read("src/git/control.ts")
    .replace(/import .*invoke.*;/, "export function bind(invoke) {")
    .replace("export function control", "return function control")
    .replaceAll("export type", "type") + "\n}");
  const call = request => factory.bind(invoke)(repo, request);
  const path = "README.md";
  const status = () => call({ op: "status" });
  const base = status();
  assert.deepEqual(base.rows, []);
  assert.equal(base.head.length, 2);
  assert.equal(resolve(base.root), repo);
  assert.ok(call({ op: "branches" }).split("\n").includes(git("branch", "--show-current").trim()));
  const history = offset => call({ op: "history", offset }).split("\0");
  const fields = history(0);
  assert.equal(fields[0], git("rev-parse", "HEAD").trim());
  assert.equal(history(1)[0], fields[4]);
  assert.match(fields[1], /^\d{4}-\d\d-\d\d$/);
  const lines = authors(call({ op: "blame", path }));
  const file = join(repo, path);
  assert.equal(lines.length, read(file).trimEnd().split("\n").length);
  assert.ok(lines[0].endsWith("\t" + read(file).split(/\r?\n/)[0]));
  const stage = { op: "stage", path };
  const originalIndex = git("ls-files", "--stage");
  writeFileSync(file, read(file) + "\nprobe one\n");
  assert.equal(groups(status().rows).Arbeitsbaum[0].path, path);
  assert.match(call({ op: "work", path }).diff, /\+probe one/);
  const stale = call(stage).token;
  writeFileSync(file, read(file) + "probe two\n");
  assert.throws(() => call({ ...stage, confirmed: stale }), /Git-Stand/);
  assert.equal(git("ls-files", "--stage"), originalIndex);
  const confirm = req => assert.equal(call({ ...req, confirmed: call(req).token }), null);
  confirm(stage);
  assert.equal(groups(status().rows).Index[0].path, path);
  assert.match(call({ op: "index", path }).diff, /\+probe two/);
  confirm({ op: "unstage", path });
  assert.equal(git("ls-files", "--stage"), originalIndex);
  assert.match(read(file), /probe two/);
  console.log("Rust Git and frontend payloads OK");

  const source = file => process.argv[2]
    ? run(".", "git", "show", process.argv[2] + ":src/" + file) : read("src/" + file);
  const tabs = source("editor-tabs.ts");
  const bridgeSource = source("workspace/bridge.ts").replace(/^import .*$/gm, "");
  const { bridge, rootFor } = await moduleFrom(tabs + "\n" + bridgeSource);
  globalThis.window = Object.assign(new EventTarget(), { setTimeout });
  globalThis.document = { querySelectorAll: () => [] };
  const root = rootFor(repo), rootId = root.id;
  const on = (name, fn) => window.addEventListener("codlero:" + name, e => fn(e.detail));
  const emit = (name, detail) => window.dispatchEvent(new CustomEvent("codlero:" + name, { detail }));
  let location, workspace, batch;
  const api = bridge(new Map([[rootId, root]]), () => rootId, (_, d) => location = d, new AbortController().signal);
  on("workspace-changed", d => workspace = d);
  emit("workspace-request");
  assert.deepEqual(workspace, { version: 1, roots: [root], activeRootId: rootId });
  const target = { rootId, path, line: 2, column: 1 };
  emit("open-location", target);
  assert.deepEqual(location, target);
  assert.equal(cleanEditors(rootId, [path]), false);
  let dirty = [path];
  on("editor-dirty", d => d.respond(dirty));
  assert.equal(cleanEditors(rootId, [path]), false);
  dirty = [];
  assert.equal(cleanEditors(rootId, [path]), true);
  on("files-changed", d => batch = d);
  const changes = ["created", "modified", "deleted", "renamed"].map(kind =>
    ({ kind, path, ...(kind === "renamed" ? { oldPath: "old.md" } : {}) }));
  for (const c of changes) api.files({ ...c, projectPath: repo, kind: c.oldPath ? "moved" : c.kind });
  await new Promise(done => setTimeout(done, 100));
  assert.deepEqual(batch, { rootId, changes });
  console.log("Workspace contracts OK");
} finally {
  rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
}
