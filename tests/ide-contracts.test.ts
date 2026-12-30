import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import { decideKey } from "../src/ui-keys.ts";
import { zoomKey, ZOOM_STEPS, nextZoom, savedZoom } from "../src/zoom-steps.ts";

const html = readFileSync("index.html", "utf8").replace(/<!--[\s\S]*?-->/g, "");
const ids = Array.from(html.matchAll(/\sid\s*=\s*["']([^"']+)["']/gi), m => m[1]);
const legacy = `sidebar new-chat split-button chat-list save-error zoom zoom-out zoom-reset zoom-in
sidebar-button project-button project-name terminal-button files-button git-button key-button theme-button
key-panel codex-login codex-logout codex-status key-link key-input key-save key-delete key-status panes
terminal-panel files-panel git-panel pane-template`;

test("Alle bisherigen HTML-IDs bleiben eindeutig", () => {
  for (const id of legacy.split(/\s+/)) assert.equal(ids.filter(i => i === id).length, 1, id);
});

const modules = [
  ["files", "createFilesPanel", "api.toggle()"],
  ["editor", "createEditor", "api.layout(); api.save(); api.saveAll(); api.dispose()"],
  ["project-search", "createProjectSearch", "api.open(); api.open(true); api.open(false); api.dispose()"],
  ["language-service", "createLanguageService", "api.dispose()"],
  ["problems", "createProblemsPanel", "api.dispose()"],
];
const present = (name: string) => existsSync("src/" + name + ".ts");
if (process.env.IDE_REQUIRE_ALL === "1") {
  test("Abschlussprüfung enthält alle IDE-Module", () => {
    const required = ["ide-integration", "ide-layout", "ide-keys", ...modules.map(([name]) => name)];
    assert.deepEqual(required.filter(name => !present(name)), [], "Fehlende IDE-Module");
  });
}
test("IDE-Container sind jeweils einmal vorhanden", {
  skip: present("ide-integration") || present("ide-layout") || ids.some(id => id.startsWith("ide-"))
    ? false : "IDE-Rahmen von Chat 4 fehlt",
}, () => {
  for (const id of ["files-panel", "ide-editor", "ide-search", "ide-problems"])
    assert.equal(ids.filter(i => i === id).length, 1, id);
});

// Virtueller Aufrufer im echten tsconfig. Keine generierten Quelldateien.
const config = ts.readConfigFile("tsconfig.json", ts.sys.readFile);
const { options, fileNames } = ts.parseJsonConfigFileContent(config.config, ts.sys, process.cwd());
const probes = new Map<string, string>();
for (const [name, factory, calls] of modules) {
  const path = resolve("src", "qa-" + name + ".ts").replaceAll("\\", "/");
  probes.set(path, `import { ${factory} } from "./${name}.ts";
    let project = "A";
    const context = { projectPath: () => project };
    const api = ${factory}(${name === "language-service" ? "" : "document.createElement('div'), "}context);
    project = "B";
    api.refresh(); ${calls};
    type IsAny<T> = 0 extends (1 & T) ? true : false;
    export const typed: IsAny<typeof api> = false;`);
  test(factory + " akzeptiert den gemeinsamen Kontext und alle Pflichtaufrufe", {
    skip: present(name) ? false : "src/" + name + ".ts fehlt",
  }, () => {
    const source = program.getSourceFile(path);
    assert.ok(source);
    const errors = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
    assert.equal(errors.length, 0, errors.map(e => ts.flattenDiagnosticMessageText(e.messageText, "\n")).join("\n"));
  });
}
const host = ts.createCompilerHost(options);
const read = host.readFile;
host.readFile = file => probes.get(file.replaceAll("\\", "/")) ?? read(file);
const program = ts.createProgram([...fileNames, ...probes.keys()], options, host);

test("Chat und Zoom lassen IDE-, Terminal- und Suchkürzel frei", () => {
  for (const key of ["s", "f", "h", "t", "c", "v", "Enter", "F2", "F12"]) {
    for (const shiftKey of [true, false]) {
      const press = { key, shiftKey, ctrlKey: !key.startsWith("F"), altKey: false,
        metaKey: false, repeat: false, isComposing: false, defaultPrevented: false };
      assert.equal(zoomKey(press), null);
      for (const place of ["composer", "elsewhere", "page"] as const)
        assert.equal(decideKey(press, place, true), null, key);
    }
  }
});

test("Zoomstufen bleiben nach Wiederherstellung in beide Richtungen erreichbar", () => {
  assert.deepEqual(ZOOM_STEPS, [50,67,80,90,100,110,125,150,175,200]);
  for (const [i, step] of ZOOM_STEPS.entries()) {
    assert.equal(savedZoom(String(step)), step);
    assert.equal(nextZoom(step, "out"), ZOOM_STEPS[i-1] ?? 50);
    assert.equal(nextZoom(step, "in"), ZOOM_STEPS[i+1] ?? 200);
  }
});
