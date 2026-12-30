// node scripts/ide-browser.mjs — Vite + lokales Chromium, ohne echte Tauri-Befehle.
import { createServer } from "vite";
import { existsSync, mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { once } from "node:events";

async function run(modules) {
  const { mockIPC, mockWindows } = await import("@tauri-apps/api/mocks");
  mockWindows("main");
  const projectPath = "C:/QA/A";
  const files = new Map(["a.ts", "b.ts"].map(path => [path, {
    text: "const x = 1;\nexport { x };", revision: "1", size: 26, reason: null,
  }]));
  localStorage.setItem("codlero.project", projectPath);
  const calls = [];
  const replacements = [];
  let pending = null;
  mockIPC((cmd, args) => {
    calls.push(cmd);
    if (cmd === "list_chats") return [];
    if (cmd === "git_overview") {
      if (args.projectPath !== projectPath) throw Error("Git-Projekt");
      return { isRepo:true,branch:"qa-branch",changes:[{kind:"M",path:"a.ts"}],
        remote:null,ahead:0,log:[] };
    }
    if (cmd === "inspect_project") return { path: args.path, name: args.path.split("/").pop() };
    if (cmd === "take_project_to_open") {
      const path = pending;
      pending = null;
      return path;
    }
    if (cmd === "list_dir") return Array.from(files.keys(), path => ({ name:path, path, isDir:false }));
    if (cmd === "read_file" || cmd === "write_file") {
      const file = files.get(args.path);
      if (!file || args.projectPath !== projectPath) throw Error("Falsches Testziel");
      if (cmd === "read_file") return { ...file };
      if (args.expectedRevision !== file.revision) throw Error("REVISION_CONFLICT: QA");
      file.text = args.text;
      file.revision = String(Number(file.revision) + 1);
      return { revision:file.revision };
    }
    if (cmd === "has_api_key") return false;
    if (cmd === "project_search_replace") {
      replacements.push(args.request);
      if (!args.request.preview) throw Error("Schreiben ohne Bestätigung");
      return { changed:[], errors:[], files:[{path:"a.ts",version:"1",matches:[{
        id:"qa",line:2,column:1,endLine:2,endColumn:7,preview:"export { x };",
        offset:0,length:6,replacement:args.request.replacement,
      }]}] };
    }
    if (cmd === "project_search_start") {
      const { request, onEvent } = args;
      if (request.projectPath !== projectPath || request.query !== "export") throw Error("Suchparameter");
      const hit = { id:"qa", line:2, column:1, endLine:2, endColumn:7,
        preview:"export { x };", offset:0, length:6, replacement:null };
      for (const kind of ["results","done"]) {
        onEvent.onmessage({ projectPath, requestId:request.requestId, kind, skipped:0, message:null,
          files:kind === "results" ? [{path:"a.ts",version:"1",matches:[hit]}] : [] });
      }
    }
    return null;
  }, { shouldMockEvents:true });
  const $ = selector => document.querySelector(selector);
  const check = (ok, label) => { if (!ok) throw Error(label); };
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function until(fn, label) {
    for (let i=0; i<250; i++) {
      if (fn()) return;
      await delay(40);
    }
    throw Error(label);
  }
  const visible = selector => !!$(selector)?.getClientRects().length;
  const key = (node, key, options={}) => node.dispatchEvent(new KeyboardEvent("keydown",
    { key, bubbles:true, cancelable:true, ...options }));
  const events = [];
  for (const name of ["open-file","editor-active","file-changed","file-saved","diagnostics"]) {
    window.addEventListener("codlero:"+name, e => events.push({ name, ...e.detail }));
  }
  const send = (name, detail) => window.dispatchEvent(new CustomEvent("codlero:"+name,
    { detail:{ projectPath, ...detail } }));
  if (modules.includes("ide-keys")) {
    const path = "/src/ide-keys.ts";
    const { bindIdeKeys } = await import(/* @vite-ignore */ path);
    const controller = new AbortController();
    let saves = 0;
    bindIdeKeys(controller.signal, undefined, () => saves++);
    const all = {ctrlKey:true,shiftKey:true};
    check(key(document.body,"s",{ctrlKey:true}), "Zentrale fängt Strg+S ab");
    check(key($("#terminal-panel"),"S",all), "Terminalkürzel blockiert");
    check(!key(document.body,"S",all), "Alle speichern nicht behandelt");
    key(document.body,"S",{...all,repeat:true});
    controller.abort();
    check(key(document.body,"S",all) && saves === 1, "Wiederholung oder Listener nach Abbau");
  } else console.log("SKIP ide-keys fehlt");
  for (const [name, factory] of Object.entries({
    editor:"createEditor", "project-search":"createProjectSearch",
    problems:"createProblemsPanel", "language-service":"createLanguageService",
  })) {
    if (!modules.includes(name)) {
      console.log("SKIP "+name+" fehlt");
      continue;
    }
    const module = await import(/* @vite-ignore */ "/src/"+name+".ts");
    const root = document.createElement("section");
    document.body.append(root);
    let project = projectPath;
    const context = { projectPath: () => project };
    const api = name === "language-service" ? module[factory](context) : module[factory](root, context);
    for (project of ["C:/QA/B", projectPath]) await api.refresh();
    if (name === "project-search") {
      api.open(true);
      check(root.querySelector("input[type=search]"), "Suchfeld");
    }
    if (name === "editor") api.layout();
    await api.dispose();
    root.remove();
    const reads = calls.filter(c => c === "read_file").length;
    send("open-file",{path:"a.ts"});
    await delay(120);
    check(calls.filter(c => c === "read_file").length === reads, "Lesen nach dispose "+name);
  }
  events.length = 0;
  await import("/src/theme.ts");
  await import("/src/zoom.ts");
  await import("/src/main.ts");
  await until(() => calls.includes("has_api_key"), "Start unvollständig");
  for (const mode of ["dark","light"]) {
    $("#theme-button").click();
    check(document.documentElement.dataset.theme === mode && localStorage.getItem("codlero.theme") === mode, mode);
  }
  for (const percent of [110,125,150,175,200,175,150,125,110,100,90,80,67,50]) {
    const current = Number(localStorage.getItem("codlero.zoom") || 100);
    $(current < percent ? "#zoom-in" : "#zoom-out").click();
    await until(() => Number(localStorage.getItem("codlero.zoom")) === percent, "Zoom "+percent);
  }
  $("#zoom-reset").click();
  await until(() => localStorage.getItem("codlero.zoom") === "100", "Zoom zurück");
  $("#split-button").click();
  check(document.querySelectorAll("#panes .chat-view").length === 2, "Zwei Chatansichten");
  const [left,right] = document.querySelectorAll("#panes .message-input");
  left.focus();
  left.value = "Entwurf A";
  left.dispatchEvent(new Event("input",{bubbles:true}));
  check(key(left,"s",{ctrlKey:true}) && left.value === "Entwurf A", "Strg+S im Chat");
  right.focus();
  check(!right.value && left.value === "Entwurf A", "Getrennte Entwürfe");
  left.focus();
  for (const id of ["terminal-panel","files-panel","git-panel","ide-editor","ide-search","ide-problems"]) {
    const panel = $("#"+id);
    if (!panel) continue;
    const button = document.createElement("button");
    panel.append(button);
    button.dispatchEvent(new PointerEvent("pointerdown",{bubbles:true}));
    button.dispatchEvent(new FocusEvent("focusin",{bubbles:true}));
    let submits = 0;
    const intercept = e => { e.preventDefault(); e.stopImmediatePropagation(); submits++; };
    document.addEventListener("submit",intercept,true);
    key(button,"Enter");
    document.removeEventListener("submit",intercept,true);
    button.remove();
    check(!submits, "Chat aus "+id);
  }
  const resize = $("#sidebar [role=separator]");
  if (visible("#sidebar") && resize) {
    const before = $("#sidebar").offsetWidth;
    key(resize, "ArrowRight");
    check($("#sidebar").offsetWidth > before && localStorage.getItem("codlero.size.sidebar"), "Breite speichern");
    const { createResizer } = await import("/src/ui-resize.ts");
    const restored = document.createElement("aside");
    createResizer(restored,{edge:"right",name:"sidebar",label:"QA"});
    check(restored.style.getPropertyValue("--size") === $("#sidebar").offsetWidth+"px", "Breite wiederherstellen");
    resize.dispatchEvent(new MouseEvent("dblclick"));
    check(!localStorage.getItem("codlero.size.sidebar"), "Reset");
  } else console.log("SKIP Seitenleiste verborgen");
  for (const id of ["terminal","git"]) {
    const panel = $("#"+id+"-panel");
    const button = $("#"+id+"-button");
    if (panel.hidden) button.click();
    await until(() => !panel.hidden, id+" öffnen");
    if (id === "git") await until(() => panel.textContent.includes("qa-branch") &&
      panel.textContent.includes("a.ts"), "Git-Zweig und Änderung");
    if (id === "terminal") {
      await until(() => calls.includes("terminal_open") && panel.querySelector("textarea"), "Terminalstart");
      const input = panel.querySelector("textarea");
      input.focus();
      key(input,"s",{ctrlKey:true});
      key(input,"S",{ctrlKey:true,shiftKey:true});
    }
    button.click();
    await until(() => panel.hidden, id+" schließen");
  }
  check(!calls.includes("write_file") && !calls.includes("send_message") &&
    left.value === "Entwurf A", "Nebenwirkung in Terminal oder Chat");
  if (!visible("#files-panel")) $("#files-button").click();
  const row = '#files-panel [data-path="a.ts"]';
  await until(() => $(row), "Explorer Testdatei");
  $(row).click();
  $(row).dispatchEvent(new MouseEvent("dblclick",{ bubbles:true }));
  if (modules.includes("editor") && modules.includes("ide-integration")) {
    await until(() => events.some(e => e.name === "open-file" && e.path === "a.ts" &&
      e.projectPath === projectPath), "Explorer öffnet");
    await until(() => visible("#ide-editor .monaco-editor"), "Monaco nach Doppelklick");
  }
  if (!modules.includes("ide-integration")) {
    console.log("SKIP Zentrale IDE-Integration fehlt");
    return;
  }
  for (const mode of modules.includes("editor") ? ["editor","chats"] : []) {
    const button = $("#ide-focus-"+mode);
    button.click();
    check(document.body.dataset.focus === mode, mode);
    button.click();
    check(document.body.dataset.focus !== mode, "Fokus zurück");
  }
  if (modules.includes("project-search")) {
    for (const letter of ["f","h"]) {
      key(document.body, letter, {ctrlKey:true,shiftKey:true});
      await until(() => visible("#ide-search input[type=search]"), "Suche "+letter);
      if (letter === "h") check(visible("#ide-search [data-replace] input"), "Ersetzen");
    }
    const query = $("#ide-search input[type=search]");
    const replacement = $("#ide-search [data-replace] input");
    replacement.value = "QA";
    replacement.dispatchEvent(new Event("input",{bubbles:true}));
    query.value = "export";
    query.dispatchEvent(new Event("input",{bubbles:true}));
    key(query,"Enter");
    await until(() => visible("#ide-search button.ps-hit"), "Treffer");
    const mark = events.length;
    $("#ide-search button.ps-hit").click();
    await until(() => events.slice(mark).some(e => e.name === "open-file" &&
      e.projectPath === projectPath && e.path === "a.ts" && e.line === 2 && e.column === 1), "Treffernavigation");
    key(document.body,"h",{ctrlKey:true,shiftKey:true});
    $("#ide-search [data-all]").click();
    await until(() => visible("#ide-search [data-confirm]"), "Ersetzungsvorschau");
    $("#ide-search [data-back]").click();
    check(replacements.length === 1 && replacements[0].preview &&
      replacements[0].replacement === "QA", "Vorschau abbrechen");
  }
  if (modules.includes("problems")) {
    if (!visible("#ide-problems")) $("#ide-problems-button").click();
    const publish = items => send("diagnostics", {path:"a.ts",items});
    publish([{line:2,column:3,message:"QA-Fehler",severity:"error"}]);
    await until(() => $("#ide-problems button.problem-item")?.textContent.includes("QA-Fehler"), "Probleme");
    await until(() => /\b1\b/.test($("#ide-errors").textContent), "Fehlerzahl");
    send("diagnostics",{projectPath:"C:/QA/B",path:"a.ts",items:[]});
    check($("#ide-problems").textContent.includes("QA-Fehler"), "Fremde Diagnose verdrängt lokale");
    const start = events.length;
    $("#ide-problems button.problem-item").click();
    await until(() => events.slice(start).some(e => e.name === "open-file" &&
      e.projectPath === projectPath && e.path === "a.ts" && e.line === 2 && e.column === 3), "Problemnavigation");
    publish([]);
    await until(() => !$("#ide-problems").textContent.includes("QA-Fehler"), "Alte Diagnose");
    await until(() => /\b0\b/.test($("#ide-errors").textContent), "Fehlerzahl zurück");
  }
  if (!modules.includes("editor")) return;
  const apiPath = "/src/editor-api.ts";
  const { getActiveEditor, getMonaco } = await import(/* @vite-ignore */ apiPath);
  const active = () => events.findLast(e => e.name === "editor-active");
  const open = async path => {
    send("open-file",{path,line:2,column:3});
    await until(() => active()?.path === path && active().line === 2 && active().column === 3 &&
      visible("#ide-editor .monaco-editor"), "Editorposition "+path);
    check(active().projectPath === projectPath && active().language && typeof active().dirty === "boolean", "Statusdaten");
    await until(() => /2\D+3/.test($("#ide-position").textContent) &&
      /typescript|\bts\b/i.test($("#ide-language").textContent), "Statusleiste");
  };
  $("#ide-focus-chats").click();
  await open("a.ts");
  send("open-file",{path:"fremd.ts",projectPath:"C:/QA/B"});
  await delay(150);
  check(!$('.ed-tab[data-path="fremd.ts"]'), "Fremdes Projekt");
  for (const path of ["a.ts","b.ts"]) {
    await open(path);
    getActiveEditor().setValue("// "+path+"\nexport {};");
    await until(() => active().dirty, "Ungespeichert "+path);
  }
  check(document.querySelectorAll(".ed-tab[data-path]").length === 2, "Tabs");
  send("file-changed",{path:"b.ts",kind:"modified"});
  await delay(200);
  check(getActiveEditor().getValue().includes("// b.ts"), "Lokale Änderung");
  key(left,"s",{ctrlKey:true});
  await delay(120);
  check(!calls.includes("write_file"), "Chat speichert Editor");
  key(document.body,"s",{ctrlKey:true,shiftKey:true});
  await until(() => [...files].every(([path,file]) => file.text.includes("// "+path)), "Alle speichern");
  check(calls.filter(c => c === "write_file").length === 2, "Doppelte Schreibzugriffe");
  for (const path of files.keys()) check(events.some(e => e.name === "file-saved" &&
    e.projectPath === projectPath && e.path === path), "file-saved "+path);
  const monaco = await getMonaco();
  getActiveEditor().setValue("// einzeln\nexport {};");
  getActiveEditor().focus();
  key($("#ide-editor .monaco-editor textarea") || $("#ide-editor .monaco-editor"),
    "s",{ctrlKey:true,code:"KeyS",keyCode:83});
  await until(() => files.get("b.ts").text.includes("einzeln"), "Einzeln speichern");
  check(calls.filter(c => c === "write_file").length === 3, "Einmal speichern");
  const model = getActiveEditor().getModel();
  check(model.getLanguageId() === "typescript", "Spracherkennung");
  const worker = await monaco.typescript.getTypeScriptWorker();
  const service = await worker(model.uri);
  check((await service.getSyntacticDiagnostics(model.uri.toString())).length === 0, "TypeScript-Worker");
  const models = monaco.editor.getModels().length;
  const { emit } = await import("@tauri-apps/api/event");
  for (let i=0;i<5;i++) {
    for (const name of ["B","A"]) {
      pending = "C:/QA/"+name;
      await emit("open-project");
      await until(() => $("#project-name").textContent.trim() === name, "Projekt "+name);
    }
    await open("a.ts");
  }
  check(monaco.editor.getModels().length <= models, "Wachsende Modellzahl");
  check(!calls.includes("send_message"), "Unbeabsichtigter Auftrag");
}

const modules = ["ide-integration","ide-keys","editor","project-search","problems","language-service"]
  .filter(name => existsSync("src/"+name+".ts"));
const browser = process.env.IDE_BROWSER || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
if (!existsSync(browser)) throw Error("IDE_BROWSER auf Chromium oder Edge setzen");
const result = Promise.withResolvers();
const server = await createServer({
  server:{ host:"127.0.0.1", port:0, strictPort:false, open:false, hmr:false },
  plugins:[{
    name:"ide-browser-test",
    configureServer(server) {
      server.middlewares.use("/qa-result", (req,res) => {
        let data = "";
        req.on("data", chunk => data += chunk);
        req.on("end", () => { res.end(); result.resolve(data); });
      });
    },
    transformIndexHtml:{ order:"pre", handler(html) {
      const code = run.toString();
      return html.replace(/<script\b[^>]*>[^<]*<\/script>/g,"").replace("</body>",
        `<script type="module">
          const log = [];
          console.log = msg => log.push(msg);
          const finish = error => fetch('/qa-result',{method:'POST',body:JSON.stringify({log,error})});
          window.onerror = msg => finish(String(msg));
          window.onunhandledrejection = e => finish(String(e.reason));
          (${code})(${JSON.stringify(modules)}).then(()=>finish(null),e=>finish(String(e)+' '+e.stack));
        </script></body>`);
    }},
  }],
});
const profile = mkdtempSync(resolve("node_modules","qa-edge-"));
try {
  await server.listen();
  for (const size of ["1600,1000","800,600"]) {
    const child = spawn(browser, ["--headless=new","--no-first-run","--disable-background-networking",
      "--user-data-dir="+profile+ "/"+size,"--window-size="+size,server.resolvedUrls.local[0]],
      { windowsHide:true, stdio:"ignore" });
    const closed = once(child,"exit");
    const timer = setTimeout(()=>result.reject(Error("Browser-Timeout")),60000);
    try {
      const { log,error } = JSON.parse(await Promise.race([result.promise,closed.then(()=>{throw Error("Browser beendet");})]));
      console.log(size,log);
      if (error) throw Error(error);
      console.log("OK",size,"IDE-Module:",modules);
    } finally {
      clearTimeout(timer);
      child.kill();
      await closed;
      Object.assign(result, Promise.withResolvers());
    }
  }
} finally {
  await server.close();
  // Edge-Hilfsprozesse können Profildateien nach dem Prozessende kurz sperren.
  await rm(profile,{recursive:true,force:true,maxRetries:10,retryDelay:300});
}
