/// <reference types="vite/client" />
import type {CancellationToken, IDisposable, editor} from "monaco-editor"
import {invoke} from "@tauri-apps/api/core"
import {relative, publish, status, type Problem} from "./language-core"
import {absolutePath} from "./editor-monaco-models"
import {positions,validChanges,checkDependencyLimits,type Change} from "./language-client-utils"

type Monaco=typeof import("monaco-editor")
type Model=editor.ITextModel
type FileData={path:string;text:string;version:string}
type Diagnostic={path:string;start:number;length:number;code:number;severity:Problem["severity"];message:string}
type Provider={registerIntelliSense:(m:Monaco,c:Client)=>IDisposable}
type Client={
  projectPath():string
  request(method:string,params:unknown,token?:CancellationToken):Promise<unknown>
  fileText(path:string):Promise<string|null>
  fileVersion(path:string):Promise<string|null>
  applyEdits(edits:Change[]):Promise<boolean>
  openFile(path:string,offset:number):Promise<void>
}

const workers=import.meta.glob<{default:new()=>Worker}>("./ts-analysis.worker.ts",{query:"?worker"})
const providers=import.meta.glob<Provider>("./intellisense.ts")
const owner="codlero-project-ts"
const pause=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms))
const source=/\.[cm]?[jt]sx?$/i

export function projectClient(m:Monaco,projectPath:string,active:()=>boolean,
  pathOf:(model:Model)=>string|undefined, fallback:(enabled:boolean)=>void) {
  const root=absolutePath({projectPath,path:"_"}).slice(0,-2) || "/"
  const abs=(path:string)=>absolutePath({projectPath,path})
  const rel=(path:string)=>relative(root,path)
  const E=m.editor
  let worker:Worker|undefined, registration:IDisposable|undefined
  let dead=false, ready=false, serial=0, epoch=0, timer=0, running=false, rescan=true
  const projectId=crypto.randomUUID()
  const pending=new Map<number,(value:unknown,error?:string)=>void>()
  const disk=new Map<string,FileData>()
  const unavailable=new Set<string>()
  const dependencies=new Set<string>()
  let snapshot=new Map<string,FileData>()
  const tracked=new Map<Model,IDisposable>()
  const reported=new Set<string>()
  const alive=()=>!dead && active()
  function models(){
    const result=new Map<string,Model>()
    for(const model of E.getModels()){
      const path=pathOf(model)
      if(path)result.set(abs(path),model)
    }
    return result
  }
  function rpc(method:string,params:unknown,token?:CancellationToken){
    return new Promise<unknown>((resolve,reject)=>{
      if(!worker||!alive()||token?.isCancellationRequested)return reject(new Error("Canceled"))
      const id=++serial
      const finish=(value:unknown,error?:string)=>{
        clearTimeout(timeout)
        cancel?.dispose()
        pending.delete(id)
        if(error)reject(new Error(error))
        else resolve(value)
      }
      const timeout=setTimeout(()=>finish(null,"Zeitlimit für "+method),90000)
      const cancel=token?.onCancellationRequested(()=>finish(null,"Canceled"))
      pending.set(id,finish)
      try{worker.postMessage({id,projectId,method,params})}
      catch(e){finish(null,String(e))}
    })
  }
  const read=(paths:string[]|null)=>invoke<FileData[]>("language_files",{projectPath,paths})
  async function batches(paths:string[],receive:(f:FileData)=>void){
    for(let i=0;i<paths.length && alive();i+=12){
      const files=await read(paths.slice(i,i+12))
      if(!alive())return
      for(const file of files)receive({...file,path:abs(file.path)})
    }
  }
  async function scan(){
    unavailable.clear()
    dependencies.clear()
    const entries=await read(null)
    if(!alive())return
    const keep=new Set<string>(), load:string[]=[]
    let size=0
    for(const f of entries.sort((a,b)=>Number(source.test(a.path))-Number(source.test(b.path)))){
      size+=Number(f.version.split(":")[0])
      if(size>64*1024*1024)throw Error("Projekt überschreitet das Analyselimit")
      const key=abs(f.path)
      keep.add(key)
      if(disk.get(key)?.version!==f.version)load.push(f.path)
    }
    for(const key of disk.keys())if(!keep.has(key))disk.delete(key)
    const pendingFiles=new Set(load.map(abs))
    await batches(load,f=>{
      pendingFiles.delete(f.path)
      disk.set(f.path,f)
    })
    if(alive()&&pendingFiles.size)throw Error("Projektdateien konnten nicht vollständig gelesen werden")
  }
  function render(list:Diagnostic[]){
    const groups=new Map<string,Diagnostic[]>()
    for(const d of list){
      if(!rel(d.path)||!snapshot.has(d.path))continue
      if(!groups.has(d.path))groups.set(d.path,[])
      groups.get(d.path)!.push(d)
    }
    const open=models()
    for(const [key,model] of open){
      if(dead)break
      if(!snapshot.has(key)||!source.test(key))continue
      const markers=E.getModelMarkers({resource:model.uri})
      for(const name of ["typescript","javascript"])
        if(markers.some(marker=>marker.owner===name))E.setModelMarkers(model,name,[])
      if(markers.length&&!groups.has(key))publish({projectPath,path:rel(key)!,items:[]})
    }
    for(const key of new Set([...reported,...groups.keys()])){
      const path=rel(key)!
      const model=open.get(key)
      const items:Problem[]=[], markers:editor.IMarkerData[]=[]
      const locate=positions(snapshot.get(key)?.text??"")
      for(const d of groups.get(key)??[]){
        const start=locate(d.start),end=locate(d.start+d.length)
        items.push({...start,severity:d.severity,message:d.message})
        markers.push({startLineNumber:start.line,startColumn:start.column,endLineNumber:end.line,
          endColumn:end.column,code:String(d.code),source:"ts",message:d.message,
          severity:d.severity==="error"?m.MarkerSeverity.Error:d.severity==="warning"?m.MarkerSeverity.Warning:m.MarkerSeverity.Info})
      }
      if(model)E.setModelMarkers(model,owner,markers)
      publish({projectPath,path,items})
    }
    reported.clear()
    for(const key of groups.keys())reported.add(key)
  }
  async function synchronize(){
    if(!worker||!alive()||running)return
    running=true
    const current=epoch
    try{
      if(rescan){rescan=false;await scan()}
      if(!alive())return
      const next=new Map(disk), open=models()
      for(const [path,model] of open){
        if(!source.test(path)&&!disk.has(path))continue
        const version="model:"+model.id+":"+model.getVersionId()
        next.set(path,snapshot.get(path)?.version===version?snapshot.get(path)!:{path,version,text:model.getValue()})
      }
      let bytes=0
      for(const file of next.values())bytes+=file.text.length
      if(bytes>96*1024*1024)throw Error("Projekt überschreitet das Analyselimit")
      if(!ready){
        await rpc("initialize",{projectId,root,files:[...next.values()].map(file=>({...file,open:open.has(file.path)}))})
        ready=true
      }else{
        const changes=[]
        for(const [path,file] of next)if(snapshot.get(path)?.version!==file.version)
          changes.push({...file,open:open.has(path)})
        for(const path of snapshot.keys())if(!next.has(path)){
          // Remove both the open overlay and any older disk snapshot.
          changes.push({path,text:null,version:"closed",open:false})
          changes.push({path,text:null,version:"removed"})
        }
        if(changes.length)await rpc("update",{changes})
      }
      snapshot=next
      const tried=new Set<string>()
      for(let round=0;round<24 && current===epoch && alive();round++){
        const diagnostics=await rpc("diagnostics",{}) as Diagnostic[]
        if(current!==epoch)return
        const missing=await rpc("missingFiles",{}) as string[]
        const paths:string[]=[]
        for(const key of missing){
          const path=rel(key)
          if(path && !snapshot.has(key) && !unavailable.has(path) && !tried.has(path)){
            tried.add(path)
            checkDependencyLimits(tried.size,dependencies.size)
            paths.push(path)
          }
        }
        const changes:FileData[]=[]
        await batches(paths,f=>{
          dependencies.add(f.path)
          checkDependencyLimits(tried.size,dependencies.size)
          if((bytes+=f.text.length)>96*1024*1024)throw Error("Typabhängigkeiten überschreiten das Analyselimit")
          changes.push(f)
        })
        if(current!==epoch||!alive())return
        for(const path of paths)unavailable.add(path)
        if(changes.length){
          for(const f of changes){disk.set(f.path,f);snapshot.set(f.path,f)}
          await rpc("update",{changes})
          continue
        }
        if(!registration){
          const provider=await Object.values(providers)[0]()
          if(!alive()||current!==epoch)return
          fallback(false)
          registration=provider.registerIntelliSense(m,client)
          status("typescript","TypeScript/JavaScript bereit")
        }
        render(diagnostics)
        return
      }
      if(current===epoch&&alive())throw Error("Zu viele Abhängigkeitsebenen")
    }catch(error){fail(error)}
    finally{
      running=false
      if(current!==epoch && alive())schedule()
    }
  }
  function schedule(scanAgain=false){
    if(dead)return
    epoch++
    rescan ||= scanAgain
    clearTimeout(timer)
    timer=window.setTimeout(()=>{timer=0;void synchronize()},220)
  }
  function track(model:Model){
    const path=pathOf(model)
    if(!path||tracked.has(model)||!/\.(?:[cm]?[jt]sx?|json)$/i.test(path))return
    tracked.set(model,model.onDidChangeContent(()=>{
      if(reported.delete(abs(path))){
        E.setModelMarkers(model,owner,[])
        publish({projectPath,path,items:[]})
      }
      schedule()
    }))
    schedule()
  }
  function detach(model:Model){
    if(!tracked.has(model))return
    tracked.get(model)?.dispose()
    tracked.delete(model)
    schedule()
  }
  function openFile(key:string,offset:number){
    const path=rel(key), file=snapshot.get(key)
    if(!path||!file||!alive())throw Error("Datei nicht verfügbar")
    const point=positions(file.text)(offset)
    window.dispatchEvent(new CustomEvent("codlero:open-file",{detail:{projectPath,path,...point}}))
  }
  async function applyEdits(edits:Change[]){
    if(!alive()||running||timer||!edits.length)return false
    const base=snapshot
    const groups=new Map<string,Change[]>()
    for(const e of edits){
      const path=rel(e.path)
      if(!path||path.split("/").includes("node_modules")||!base.has(e.path))return false
      if(!groups.has(e.path))groups.set(e.path,[])
      groups.get(e.path)!.push(e)
    }
    const before=models()
    for(const [key,changes] of groups){
      const file=base.get(key)!
      if(!validChanges(file.text,file.version,changes))return false
      if(!before.has(key)){
        openFile(key,0)
        for(let i=0;i<100 && alive()&&!models().has(key);i++)await pause(30)
        if(!alive()||!models().has(key))return false
      }
    }
    const verified=new Map<string,FileData>()
    await batches([...groups.keys()].map(k=>rel(k)!),f=>verified.set(f.path,f))
    const targets=[]
    const open=models()
    for(const [key,changes] of groups){
      const model=open.get(key), file=base.get(key)!, actual=verified.get(key)
      if(!model||!actual||actual.version!==disk.get(key)?.version||actual.text!==disk.get(key)?.text||
        model.getValue()!==file.text || (before.has(key)&&file.version!=="model:"+model.id+":"+model.getVersionId()))return false
      targets.push({model,ops:changes.map(e=>({range:m.Range.fromPositions(model.getPositionAt(e.start),
        model.getPositionAt(e.start+e.length)),text:e.newText}))})
    }
    if(!alive())return false
    const undo:Array<()=>void>=[]
    try{
      for(const {model,ops} of targets){
        model.pushStackElement()
        model.pushEditOperations(null,ops,inverse=>{
          undo.push(()=>{model.pushEditOperations(null,inverse,()=>null)})
          return null
        })
        model.pushStackElement()
      }
      return true
    }catch(error){
      for(const rollback of undo.reverse())rollback()
      status("error",String(error))
      return false
    }
  }
  const client:Client={
    projectPath:()=>root,
    async request(method,params,token){
      if(timer&&!running){clearTimeout(timer);timer=0;void synchronize()}
      while(alive()&&running&&!token?.isCancellationRequested)await pause(20)
      if(timer||!alive()||token?.isCancellationRequested)throw Error("Canceled")
      const version=epoch
      const result=await rpc(method,params,token)
      if(version!==epoch||!alive())throw Error("Canceled")
      return result
    },
    async fileText(path){return alive()?snapshot.get(path)?.text??null:null},
    async fileVersion(path){return alive()?snapshot.get(path)?.version??null:null},
    async openFile(path,offset){openFile(path,offset)},
    applyEdits
  }
  function dispose(){
    if(dead)return
    dead=true
    clearTimeout(timer)
    worker?.terminate()
    worker=undefined
    for(const finish of pending.values())finish(null,"Canceled")
    for(const item of tracked.values())item.dispose()
    tracked.clear()
    registration?.dispose()
    if(registration)render([])
    registration=undefined
    unavailable.clear()
    dependencies.clear()
    disk.clear()
    snapshot.clear()
    if(active())fallback(true)
  }
  function fail(error:unknown){
    if(!alive())return
    dispose()
    status("typescript","Monaco übernimmt. "+String(error))
  }
  async function start(){
    if(!Object.keys(workers).length||!Object.keys(providers).length)return
    const module=await Object.values(workers)[0]()
    if(!alive())return
    worker=new module.default()
    worker.onerror=e=>fail(e.message)
    worker.onmessageerror=()=>fail("Ungültige Worker-Antwort")
    worker.onmessage=({data})=>{
      if(data.projectId===projectId)pending.get(data.id)?.(data.result,data.error)
    }
    E.getModels().forEach(track)
    schedule()
  }
  void start().catch(fail)
  return {dispose,track,detach,changed:()=>schedule(true),
    owns:(path:string)=>!dead && !!registration && snapshot.has(abs(path)) && (source.test(path)||reported.has(abs(path)))}
}
