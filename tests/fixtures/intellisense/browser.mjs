// Run from the repository root with playwright-core and CHROME_PATH.
import {createServer} from "vite";
import {execFileSync} from "node:child_process";
import {resolve} from "node:path";
import {strict as assert} from "node:assert";
const {chromium}=await import("playwright-core").catch(()=>import("../../../node_modules/.browser/node_modules/playwright-core/index.mjs"));

// Serve saved modules from memory, without modifying the checkout.
const modules=new Map();
// Prefer the integrated checkout. During parallel development only the
// client is missing, so serve its two modules from a pinned snapshot.
if (!(await import("node:fs")).existsSync("src/language-client.ts")) {
  for (const name of ["language-client","language-client-utils"]) {
    const file="src/"+name+".ts";
    modules.set(resolve(file).replaceAll("\\","/"),
      execFileSync("git",["show","784f632:"+file],{encoding:"utf8"}));
  }
}
const server=await createServer({configFile:false,server:{port:0,host:"127.0.0.1",watch:null},
  optimizeDeps:{noDiscovery:true,include:["monaco-editor","typescript","@tauri-apps/api/core"]},
  plugins:[{name:"saved-modules",enforce:"pre",
    resolveId(id){
      const [path,query]=id.split("?");
      for(const file of modules.keys())if(path.endsWith("/"+file.split("/").pop())||path.endsWith("/language-client-utils")&&file.endsWith("/language-client-utils.ts"))
        return file+(query?"?"+query:"");
    },
    load(id){return modules.get(id)}
  }]});
let browser;
try{
  await server.listen();
  browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
  const page=await browser.newPage();
  page.setDefaultTimeout(15000);
  page.on("worker",worker=>console.log("worker",worker.url().slice(-60)));
  page.on("pageerror",e=>console.error(e.message));
  page.on("console",m=>{if(["warning","error"].includes(m.type()))console.log(m.text().slice(0,250))});
  await page.goto(server.resolvedUrls.local[0]+"tests/fixtures/intellisense/",{timeout:120000});
  await page.waitForFunction(()=>window.providers?.registerCompletionItemProvider,null,{timeout:20000}).catch(async error=>{
    console.error(await page.evaluate(async()=>[...(await import("/src/language-core.ts")).diagnostics.statuses]));
    throw error;
  });
  console.log("ready");
  const key=k=>page.keyboard.press(k);
  const set=text=>page.evaluate(text=>{
    if(text!==null)model.setValue(text);
    view.focus();
    view.setPosition(text===null?{lineNumber:2,column:2}:model.getPositionAt(text.length));
  },text);
  await set(null);
  await key("F12");
  await page.waitForFunction(()=>opened.length===1);
  assert.equal(await page.evaluate(()=>opened[0].path),"lib.tsx");
  const point=await page.evaluate(()=>{
    const r=view.getDomNode().getBoundingClientRect(),p=view.getScrolledVisiblePosition(view.getPosition());
    return {x:r.x+p.left+2,y:r.y+p.top+6};
  });
  await page.keyboard.down("Control");
  await page.mouse.move(point.x,point.y);
  await page.waitForTimeout(500);
  await page.mouse.click(point.x,point.y);
  await page.keyboard.up("Control");
  await page.waitForFunction(()=>opened.length>=2);
  console.log("navigation OK");
  await set(null);
  // Renaming the imported binding creates a local alias. Rename the export
  // to exercise a single edit batch across both unsaved models.
  await page.evaluate(()=>{
    model.setValue(model.getValue()+"\n// unsaved");
    lib.setValue(lib.getValue()+"\n// unsaved");
    view.setModel(lib);
    view.setPosition({lineNumber:1,column:18});
    view.focus();
  });
  await key("F2");
  await page.locator("dialog input").fill("total");
  await key("Enter");
  await page.waitForFunction(()=>lib.getValue().includes("function total")&&model.getValue().includes("total(1"));
  assert.ok(await page.evaluate(()=>[model,lib].every(m=>m.getValue().endsWith("// unsaved"))));
  await page.evaluate(()=>view.setModel(model));
  for(const theme of ["vs","vs-dark"]){
    await page.evaluate(t=>{monaco.editor.setTheme(t);view.focus()},theme);
    await key("Control+t");
    await page.locator("dialog input").fill("Card");
    await page.locator("dialog button").first().waitFor();
    console.log(theme,await page.evaluate(()=>{
      const d=document.querySelector("dialog"),s=getComputedStyle(d);
      return [s.backgroundColor,s.color,d.scrollWidth<=d.clientWidth];
    }));
    await key("ArrowDown");
    await key("Enter");
    await page.waitForFunction(()=>!document.querySelector("dialog"));
  }
  console.log("rename and symbols OK");
  await set("const x = Car");
  await key("Control+Space");
  const cardRow=page.locator(".suggest-widget .monaco-list-row").filter({hasText:"Card"});
  await cardRow.waitFor();
  await cardRow.click();
  await page.waitForFunction(()=>model.getValue().includes("import"));
  assert.match(await page.evaluate(()=>model.getValue()),/import.*Card[\s\S]*const x = Card/);
  await key("Control+z");
  assert.equal(await page.evaluate(()=>model.getValue()),"const x = Car");
  await key("Control+y");
  assert.match(await page.evaluate(()=>model.getValue()),/import.*Card/);
  console.log("auto import and history OK");
  await page.evaluate(async()=>{
    const token={isCancellationRequested:false,onCancellationRequested:()=>({dispose(){}})};
    const check=(v,name)=>{if(!v)throw Error(name);console.log(name)};
    const load=text=>{model.setValue(text);return model.getPositionAt(text.length)};
    const complete=async text=>{
      const pos=load(text),p=providers.registerCompletionItemProvider;
      return (await p.provideCompletionItems(model,pos,{},token)).suggestions;
    };
    check((await complete("const obj={field:1};obj.")).some(i=>i.label==="field"),"member");
    check((await complete('import {Card} from "./lib"; const c=<Card ')).some(i=>i.label==="title"),"props");
    const card=(await complete("const c=<Car")).find(i=>i.label.label==="Card");
    check((await providers.registerCompletionItemProvider.resolveCompletionItem(card,token)).detail.includes("Card"),"component details");
    const pos=load('import {total} from "./lib"; total(1, ');
    check((await providers.registerSignatureHelpProvider.provideSignatureHelp(model,pos,token)).value.activeParameter===1,"signature");
    const call=model.getPositionAt(model.getValue().lastIndexOf("total"));
    check((await providers.registerHoverProvider.provideHover(model,call,token)).contents[0].value.includes("total"),"hover");
    check((await providers.registerReferenceProvider.provideReferences(model,call,{includeDeclaration:true},token)).length>=3,"references");
    load("const x=1");
    check((await providers.registerDocumentFormattingEditProvider.provideDocumentFormattingEdits(model,{tabSize:2,insertSpaces:true},token)).length,"format");
    load("const x = Card");
    const fixes=await providers.registerCodeActionProvider.provideCodeActions(model,null,{markers:[{
      code:"2304",startLineNumber:1,startColumn:11,endLineNumber:1,endColumn:15}]},token);
    check(await fixes.actions[0].command.arguments[0]()&&model.getValue().includes("import"),"quick fix");
    // Inspect Monaco's effective provider lists, including its built-in fallbacks.
    let features;
    for(let service=view._instantiationService;service;service=service._parent){
      for(const [id,value] of service._services._entries)
        if(String(id)==="ILanguageFeaturesService")features=value;
    }
    const registries=["completionProvider","documentFormattingEditProvider","hoverProvider",
      "definitionProvider","referenceProvider","signatureHelpProvider","codeActionProvider"];
    for(const key of registries){
      const active=features[key].ordered(model);
      check(active.length===1,key+" count "+active.length);
    }
    client.dispose();
    for(const key of registries)
      check(!features[key].ordered(model).some(p=>Object.values(providers).includes(p)),key+" disposal");
    view.dispose();
    model.dispose();
    lib.dispose();
  });
  console.log("providers OK");
}finally{
  await browser?.close();
  await server.close();
}
