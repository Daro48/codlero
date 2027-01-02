import {test} from "node:test"
import assert from "node:assert/strict"
import {Diagnostics} from "../src/language-core.ts"

test("group and filter diagnostics, replace on update and clear on project change",()=>{
  const store=new Diagnostics()
  store.select("one")
  const item={line:1,column:2,message:"Fehlender Wert",severity:"error" as const}
  const report={projectPath:"one",path:"src/a.ts",items:[item]}
  store.update(report)
  store.update({...report,path:"b.rs",items:[{...item,severity:"warning"}]})
  assert.deepEqual([...store.matches(" WERT ","warning").keys()],["b.rs"])
  assert.deepEqual(store.matches("SRC","").get(report.path),[item])
  store.update({...report,items:[]})
  assert.equal(store.files.size,1)
  store.statuses.set("rust","bereit")
  store.select("two")
  store.update(report)
  assert.equal(store.files.size+store.statuses.size,0)
})

import {location,projectFile} from "../src/language-core.ts"
import {TerminalDiagnostics,type TerminalEvent} from "../src/problem-diagnostics-terminal.ts"

function fixture(projectPath="/work",cwd=projectPath){
  const store=new Diagnostics()
  store.select(projectPath)
  const terminal=new TerminalDiagnostics(store)
  let seq=0
  function send(kind:TerminalEvent["kind"],extra:Partial<TerminalEvent>={}){
    return terminal.accept({version:1,projectPath,cwd,sessionId:"s",runId:"1",
      seq:++seq,timestamp:seq,kind,...extra})
  }
  function parse(command:string,text:string){
    send("command",{command})
    for(let i=0;i<text.length;i+=7)send("output",{text:text.slice(i,i+7)})
    send("exit")
    return [...store.files.values()].flat()
  }
  return {store,terminal,send,parse}
}

test("fragmented pretty tsc, Windows cwd, ANSI, continuation and navigation",()=>{
  const {parse,store}=fixture("C:\\Repo","c:\\repo\\app")
  const [item]=parse("npm run build","\x1b[96m../Src/View.tsx\x1b[0m:12:8 - error TS2322: Wrong type\r\n  Type 'string' is not assignable.\r\n  12 | const x = 1")
  assert.equal(item.message,"Wrong type\nType 'string' is not assignable.")
  assert.equal(item.source,"TypeScript")
  const [path]=store.matches("ts2322","error").keys()
  assert.deepEqual(location(store.project,path,item),{projectPath:"C:\\Repo",path:"Src/View.tsx",line:12,column:8})
  assert.equal(location(store.project,path,{...item,line:0}),undefined)
  for(const unsafe of ["../outside.ts","C:\\repo2\\x.ts","/elsewhere.ts","x.ts:stream"])
    assert.equal(projectFile(store.project,unsafe),undefined)
})

test("ESLint stylish, several files and rule search",()=>{
  const {parse,store}=fixture()
  const items=parse("npx eslint .","/work/src/a.js\n  2:5  warning  unused  no-unused-vars\n  4:3  error  undef  no-undef\n\nsrc/b.ts\n  1:1  error  stop  rule")
  assert.equal(items.length,3)
  assert.equal(store.matches("unused-vars","warning").get("src/a.js")?.[0].column,5)
  assert.equal(items[2].source,"ESLint")
})

for(const [command,text,source,line,column] of [
  ["cargo check","error[E0308]: mismatched types\n  --> src/main.rs:11:4","Rust",11,4],
  ["gcc -Wall","/work/main.c:6:2: warning: unused [-Wunused]","C/C++",6,2],
  ["dotnet build","A.cs(5,9): error CS0103: unknown name",".NET",5,9],
  ["vite build","✘ [ERROR] Expected identifier\n\n    src/a.ts:5:0:","Build",5,1],
  ["webpack","ERROR in ./src/a.js 4:2-6 Module not found","Build",4,3],
  ["tsc","src/a.ts(9,3): error TS2345: Bad argument","TypeScript",9,3]
] as const)test(command+" location",()=>{
  const [item]=fixture().parse(command,text)
  assert.deepEqual([item.source,item.line,item.column],[source,line,column])
})

test("separate audit details and clean rerun",()=>{
  const {parse,send,store}=fixture()
  const items=parse("npm audit","lodash  <4.17.21\nSeverity: high\nPrototype Pollution\n1 high severity vulnerability")
  assert.equal(items.length,1)
  assert.equal(items[0].category,"dependency-security")
  assert.match(items[0].message,/lodash/)
  assert.equal(items[0].severity,"warning")
  send("command",{command:"npm audit",runId:"2"})
  assert.equal(store.files.size,0)
})

const error="src/a.ts(3,2): error TS1234: broken\n"
test("interleaved builds in one cwd survive another shell's clean rerun",()=>{
  const {store,send}=fixture()
  const marker={line:8,column:1,message:"editor",severity:"warning" as const}
  store.update({projectPath:"/work",path:"src/a.ts",items:[marker]})
  for(const sessionId of ["a","b"]){
    send("opened",{sessionId,runId:null})
    send("command",{sessionId,command:"npm run build"})
  }
  send("output",{sessionId:"a",text:error.slice(0,12)})
  send("output",{sessionId:"b",text:error.replace("a.ts","b.ts")})
  send("output",{sessionId:"a",text:error.slice(12)})
  send("exit",{sessionId:"a",exitCode:null})
  assert.equal(store.files.get("src/a.ts")?.length,2)
  send("command",{sessionId:"a",runId:"2",command:"npm run build"})
  send("exit",{sessionId:"a",runId:"2",exitCode:0})
  send("closed",{sessionId:"a",runId:null})
  assert.deepEqual(store.files.get("src/a.ts"),[marker])
  assert.equal(store.files.get("src/b.ts")?.length,1)
})
test("parallel sources, stale same-source session, exit and sequence barriers",()=>{
  const {store,send}=fixture()
  send("command",{command:"tsc"})
  send("output",{text:error+error})
  assert.equal(store.files.get("src/a.ts")?.length,1)
  send("command",{command:"eslint .",runId:"2"})
  send("output",{text:"src/a.ts\n  4:2  warning  missing  rule\n",runId:"2"})
  send("command",{command:"tsc",sessionId:"next"})
  send("output",{text:error})
  assert.equal(send("output",{text:error,sessionId:"next",seq:1}),false)
  send("exit",{sessionId:"next"})
  assert.equal(send("output",{text:error,sessionId:"next"}),false)
  assert.deepEqual(store.files.get("src/a.ts")?.map(i=>i.source),["ESLint"])
  send("closed",{runId:null})
  assert.equal(send("output",{text:error,runId:"2"}),false)
})

test("edit keeps independent report, directory removal clears it and blocks late lines",()=>{
  const {store,send,terminal}=fixture()
  send("command",{command:"tsc"})
  send("output",{text:error})
  const report={projectPath:"/work",path:"src/a.ts",source:"worker",items:[
    {severity:"error" as const,line:3,column:2,message:"broken"}]}
  store.update(report)
  assert.equal(store.files.get(report.path)?.length,1)
  terminal.invalidate(report.path,true)
  assert.equal(store.files.get(report.path)?.[0].source,"worker")
  terminal.invalidate("src")
  send("output",{text:error+error.replace("a.ts","b.ts")})
  assert.equal(store.files.size,0)
  store.select("/other")
  assert.equal(send("output",{text:error}),false)
  store.update(report)
  assert.equal(store.files.size,0)
  send("command",{projectPath:"/other",cwd:"/other",seq:1,command:"tsc"})
  send("output",{projectPath:"/other",cwd:"/other",seq:2,text:error})
  assert.equal(store.files.size,1)
})

test("switching away and back rejects the previous run even before another event",()=>{
  const {store,send}=fixture()
  send("command",{command:"tsc"})
  send("output",{text:error})
  store.select("/other")
  store.select("/work")
  assert.equal(send("output",{text:error}),false)
  assert.equal(store.files.size,0)
})
