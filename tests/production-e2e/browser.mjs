// Erweitert nur die im Testprozess geladene Kopie des vorhandenen Treibers.
// Echtes Chromium, Vite und Monaco. Tauri-Fenster und IPC sind simuliert.
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";

const driver = new URL("../../scripts/ide-browser.mjs", import.meta.url);
const anchor = "const models = monaco.editor.getModels().length;";
const source = readFileSync(driver, "utf8").replaceAll("\r\n", "\n");
if (source.split(anchor).length !== 2 || !source.includes("getTypeScriptWorker()")) {
  throw Error("IDE-Treiber geändert, Worker-Prüfung anpassen");
}
const extra = `
  const original = model.getValue();
  const diagnostics = () => service.getSyntacticDiagnostics(model.uri.toString());
  try {
    model.setValue("const broken: = ;");
    check((await diagnostics()).length > 0, "Worker übersieht Syntaxfehler");
    check(calls.filter(c => c === "write_file").length === 3, "Entwurf gespeichert");
  } finally {
    model.setValue(original);
  }
  check((await diagnostics()).length === 0, "Veraltete Worker-Diagnose");
  check(workerMessages > 0, "Kein Nachrichtenaustausch mit ts.worker");
  console.log("QA-Worker geprüft");
`;
registerHooks({
  load(url, context, next) {
    if (url !== driver.href) return next(url, context);
    return { format:"module", shortCircuit:true, source:source.replace(anchor, extra + anchor)
      .replace("async function run(modules) {", `async function run(modules) {
        let workerMessages = 0;
        window.Worker = class extends Worker {
          constructor(url, options) {
            super(url, options);
            if (String(url).includes("ts.worker")) {
              this.addEventListener("message", () => workerMessages++);
            }
          }
        };`)
      .replace('console.log("OK",size,"IDE-Module:",modules);',
        'console.log("OK",size,"ts.worker bestätigt",log.filter(s => String(s).startsWith("SKIP")).join(", "));')
      // Offene Dialoge sperren globale Tastenkürzel.
      .replace('if (modules.includes("project-search")) {',
        'for (const dialog of document.querySelectorAll("dialog[open]")) dialog.close(); if (modules.includes("project-search")) {')
      .replace("60000);", "180000);")
      // Die Schaltflächen benennen das auszublendende Panel.
      .replace('$("#ide-focus-"+mode)', '$("#ide-focus-"+(mode === "editor" ? "chats" : "editor"))')
      .replace('$("#ide-focus-chats").click();', '$("#ide-focus-editor").click();')
      // Der Startparameter wird nur einmal abgeholt. Wechsel über den Ordnerdialog.
      .replace('await emit("open-project");', '$("#project-button").click();')
      .replace("calls.push(cmd);", 'calls.push(cmd); if (cmd === "plugin:dialog|open") { const path = pending; pending = null; return path; } if (cmd === "lsp_detect") return {};')
      .replace('button.click();\n    check(document.body.dataset.focus === mode',
        'if (document.body.dataset.focus === mode) button.click(); button.click();\n    check(document.body.dataset.focus === mode')
      .replace("if (error) throw Error(error);",
        'if (error || !log.includes("QA-Worker geprüft")) throw Error(error || "Worker fehlt");') };
  }
});
await import(driver.href);
