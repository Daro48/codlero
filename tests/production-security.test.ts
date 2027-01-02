import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

function config(path: string) {
  return JSON.parse(readFileSync(new URL("../src-tauri/" + path, import.meta.url), "utf8"));
}

test("Tauri grants only reviewed permissions to local project windows", () => {
  const cap = config("capabilities/default.json");
  assert.deepEqual(cap.windows.slice().sort(), ["main", "project-*"]);
  assert.equal(cap.remote, undefined);
  assert.equal(cap.webviews, undefined);
  assert.deepEqual(cap.permissions.slice().sort(), [
    "clipboard-manager:allow-read-text",
    "clipboard-manager:allow-write-text",
    "core:default",
    "core:webview:allow-set-webview-zoom",
    "core:window:allow-set-theme",
    "dialog:allow-open",
    "opener:default",
  ]);
});

test("production CSP limits scripts and IPC connections", () => {
  const { security } = config("tauri.conf.json").app;
  const directives = security.csp.split(";").map((s: string) => s.trim().split(/\s+/));
  const sources = (name: string) => directives.find(([key]: string[]) => key === name)?.slice(1);
  assert.deepEqual(sources("default-src"), ["'self'"]);
  assert.deepEqual(sources("script-src") ?? sources("default-src"), ["'self'"]);
  assert.deepEqual(sources("script-src-elem") ?? ["'self'"], ["'self'"]);
  assert.deepEqual(sources("connect-src"), ["ipc:", "http://ipc.localhost"]);
  assert.ok(!security.dangerousDisableAssetCspModification);
});
