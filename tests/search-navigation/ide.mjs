// npm exec --prefer-offline --yes --package=playwright-core@1.61.1 -- node tests/search-navigation/ide.mjs
import { createServer, normalizePath } from "vite";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { resolve, delimiter } from "node:path";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const { chromium } = createRequire(import.meta.url)(
  createRequire(import.meta.url).resolve("playwright-core", { paths: process.env.PATH.split(delimiter).map(p=>resolve(p,"..","..")) })
);
const root = normalizePath(process.cwd()) + "/";
const ref = process.env.WORKSPACE_REF || "codlero/691f2e80-dee9e73a-a1";
const overlay = new Map(["files.ts","files.css","workspace/bridge.ts","workspace/imports.ts",
  "workspace/state.ts","workspace/workspace.ts"].map(name=>[root+"src/"+name,
    execFileSync("git",["show",ref+":src/"+name],{encoding:"utf8"})]));
const server = await createServer({
  configFile:false, server:{host:"127.0.0.1",port:0,open:false},
  optimizeDeps:{include:["@tauri-apps/api/mocks","monaco-editor"], noDiscovery:true},
  plugins:[{
    name:"workspace-test", enforce:"pre",
    resolveId(id, importer){
      if (!importer || !id.startsWith(".")) return;
      const path=normalizePath(resolve(importer,"..",id));
      if(overlay.has(path)) return path;
    },
    load(id){return overlay.get(id)},
    configureServer(s){
      s.middlewares.use("/fixture",(_,res)=>{
        res.setHeader("Content-Type","text/html");
        res.end(readFileSync("index.html","utf8").replace(/<script[^>]*><\/script>/g,""));
      });
    }
  }]
});
let browser, page;
try {
  await server.listen();
  browser=await chromium.launch({channel:"msedge"});
  page=await browser.newPage({viewport:{width:1500,height:940}});
  page.setDefaultTimeout(9000);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.on("console",m=>{if(m.type()==="error") console.error(m.text().slice(0,160))});
  await page.route("**/favicon.ico",route=>route.fulfill({status:204}));
  await page.goto(server.resolvedUrls.local[0]+"fixture");
  await page.evaluate(async()=>{
    const {mockWindows,mockIPC}=await import("/node_modules/@tauri-apps/api/mocks.js");
    mockWindows("main");
    const path="same.ts";
    const state=window.test={hold:false,stopped:[],writes:[],attempts:[],unknown:false,external:false};
    window.addEventListener("codlero:dirty-query",e=>{if(state.unknown)e.stopImmediatePropagation()},true);
    state.changes=[];
    window.addEventListener("codlero:files-changed",e=>state.changes.push(e.detail));
    mockIPC((cmd,args)=>{
      const {request:r,onEvent,projectPath}=args;
      if(cmd==="lsp_detect")return {};
      if(cmd==="inspect_project")return {path:args.path};
      if(cmd==="list_dir")return [{path,name:path,isDir:false}];
      if(cmd==="read_file")return {text:"export function needle"+projectPath.slice(1)+"() {}",revision:"v1"};
      if(cmd==="project_search_cancel"){state.stopped.push(args.requestId);return}
      if(cmd==="project_search_start"){
        const hit={id:"1",line:1,column:17,endLine:1,endColumn:23,preview:"export function needle()",offset:16,length:6,replacement:null};
        const file={path,version:"v1",matches:r.pathsOnly?[]:[hit]};
        const finish=()=>onEvent.onmessage({...r,kind:"done",files:[file],skipped:0});
        if(state.hold){state.held=r.requestId;state.finish=finish;return}
        finish();
        return;
      }
      if(cmd==="project_search_replace"){
        const result={files:[],changed:[],errors:[]};
        if(r.preview)result.files=[{path,version:r.files[0].version,matches:[{id:"1",line:1,column:17,endLine:1,endColumn:23,preview:"export function needle()",offset:16,length:6,replacement:r.replacement}]}];
        else {
          state.attempts.push([r.projectPath,r.files[0].version]);
          if(state.external && r.files[0].version!=="v2") result.errors.push("REVISION_CONFLICT");
          else {state.writes.push(r.projectPath);result.changed.push(path)}
        }
        return result;
      }
    },{shouldMockEvents:true});
    localStorage.setItem("codlero.workspace",JSON.stringify({version:1,host:"/alpha",active:"/alpha",roots:["/alpha","/beta"]}));
    const context={projectPath:()=>"/alpha"};
    const {integrateIde}=await import("/src/ide-integration.ts");
    integrateIde(context,()=>{},()=>{}).refresh();
    window.api=await import("/src/editor-api.ts");
  });
  const click=selector=>page.locator(selector).click();
  const active=async name=>{
    await page.waitForFunction(n=>window.api.getActiveEditor()?.getValue()?.includes("needle"+n) &&
      document.querySelector(".ps-crumb").innerText.includes(n) &&
      document.querySelector(".ps-crumb").innerText.includes("same.ts"),name,{timeout:30000});
  };
  await page.keyboard.press("Control+Shift+f");
  await page.waitForSelector("#ide-search input[type=search]");
  for(const name of ["alpha","beta"]){
    await page.keyboard.press("Control+p");
    await page.fill("dialog.ps-picker input","same");
    await page.locator("dialog.ps-picker .ps-list button").filter({hasText:name}).click();
    await active(name);
  }
  await click("nav[aria-label=Projektnavigation] .ps-row button:nth-child(1)");
  await active("alpha");
  await click("nav[aria-label=Projektnavigation] .ps-row button:nth-child(2)");
  await active("beta");
  console.log("Quick Open, roots, breadcrumbs, history OK");
  await page.getByText("Symbole",{exact:true}).click();
  await page.locator(".quick-input-widget").filter({hasText:"needlebeta"}).first().waitFor();
  await page.keyboard.press("Escape");
  console.log("Outline OK");
  await page.evaluate(()=>{window.api.getActiveEditor().setValue("// dirty");test.hold=true});
  await page.fill("#ide-search input[type=search]","needle");
  await page.waitForFunction(()=>test.held);
  await click("[data-stop]");
  await page.waitForFunction(()=>test.stopped.includes(test.held));
  await page.evaluate(()=>{test.hold=false;test.finish()});
  assert.match(await page.innerText("#ide-search output"),/abgebrochen/);
  assert.equal(await page.innerText("#ide-search .ps-list"),"");
  console.log("Cancel OK");
  await click("#ide-search button[type=submit]");
  await click("#ide-search button[aria-expanded]");
  await page.fill("[data-replace] input","fresh");
  for(const mode of ["unknown","external","clean"]){
    await page.evaluate(mode=>{test.unknown=mode==="unknown";test.external=false;test.attempts=[]},mode);
    await click("[data-all]");
    await page.locator("[data-confirm]").filter({hasText:"2 Treffer"}).waitFor();
    assert.match(await page.innerText("#ide-search .ps-list"),/fresh/);
    assert.deepEqual(await page.evaluate(()=>test.writes),[]);
    await page.evaluate(mode=>test.external=mode==="external",mode);
    await click("[data-confirm]");
    await page.locator(".ps-note").filter({hasText:mode==="external"?"REVISION_CONFLICT":mode==="clean"?"1 Dateien":"0 Dateien"}).waitFor();
    assert.deepEqual(await page.evaluate(()=>test.attempts),mode==="unknown"?[]:[["/alpha","v1"]]);
    assert.deepEqual(await page.evaluate(()=>test.writes),mode==="clean"?["/alpha"]:[]);
    console.log("Preview + dirty beta +",mode,"OK");
  }
  assert.deepEqual(await page.evaluate(()=>test.changes),[
    {rootId:"/alpha",changes:[{kind:"modified",path:"same.ts"}]}
  ]);
  assert.deepEqual(errors,[]);
} catch(e) {
  console.error(await page?.locator("body").innerText().then(s=>s.slice(-460)));
  throw e;
} finally {
  await browser?.close();
  await server.close();
}
