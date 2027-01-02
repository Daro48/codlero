import {projectClient} from "./language-client"
import {invoke} from "@tauri-apps/api/core"
import { getCurrentWindow } from "@tauri-apps/api/window";
import type {editor,languages,IDisposable,CancellationToken,IPosition} from "monaco-editor"
import {getMonaco,getActiveEditor} from "./editor-api"
import {diagnostics,publish,status,family,position,range,relative,currentVersion,documentKey,renameTargets} from "./language-core"

type Model=editor.ITextModel
type Monaco=typeof import("monaco-editor")
type Server={sessionId:string;baseUri:string;capabilities:Record<string,any>}
type Message={sessionId:string;projectPath:string;method:string;params:any}
type Document={model:Model;path:string;uri:string;version:number;wire:number;timer?:number;listener:IDisposable}
type Connection=Server & {language:string;docs:Map<string,Document>;subscriptions:IDisposable[];queue:Promise<void>;rename?:languages.RenameProvider}
const tsSelector=["typescript","javascript"].map(language=>({language,scheme:"file",exclusive:true}))
const rejected={edits:[],rejectReason:"Umbenennung abgebrochen. Eine betroffene Datei ist geschlossen oder wurde geändert."}
const owner="codlero-lsp"
const names:Record<string,string>={typescript:"TypeScript/JavaScript",python:"Python",rust:"Rust"}
const servers:Record<string,string>={typescript:"typescript-language-server",python:"pyright-langserver",rust:"rust-analyzer"}
function wirePath(path:string){
  return path.split("/").map(part=>{
    if(!part.startsWith("_lsp_")&&/^[a-zA-Z0-9._-]+$/.test(part))return part
    return "_lsp_"+part.replace(/[^a-zA-Z0-9.-]/gu,c=>"_"+c.codePointAt(0)!.toString(16)+"_")
  }).join("/")
}
function edit(item:any):languages.TextEdit{return {range:range(item.range),text:item.newText}}

export function createLanguageService(context:{projectPath:()=>string}){
  let projectPath="",dead=false,generation=0,requestId=0,wire=0,ready=false,listening=false
  let monaco:Monaco
  let client:ReturnType<typeof projectClient>|undefined
  let rename:IDisposable|undefined
  function fallback(enabled:boolean){
    rename?.dispose()
    rename=undefined
    if(enabled&&!dead){
      rename=monaco.languages.registerRenameProvider(tsSelector,tsRename)
      for(const d of [monaco.typescript.typescriptDefaults,monaco.typescript.javascriptDefaults])
        d.setDiagnosticsOptions({...d.getDiagnosticsOptions()})
    }
  }
  let available:Record<string,boolean>={}
  const subscriptions:IDisposable[]=[]
  const sessions=new Map<string,Connection>()
  const started=new Set<string>()
  const removed=new Set<Model>()
  const events=new AbortController()
  function pathOf(model:Model){
    if(!projectPath||model.isDisposed()||removed.has(model)||model.uri.scheme!=="file")return
    return relative(projectPath,model.uri.fsPath)
  }
  function report(model:Model){
    const path=pathOf(model)
    if(!path)return
    const markers=monaco.editor.getModelMarkers({resource:model.uri})
    if(client?.owns(path)&&/\.[cm]?[jt]sx?$/i.test(path)){
      for(const name of ["typescript","javascript"])
        if(markers.some(marker=>marker.owner===name))monaco.editor.setModelMarkers(model,name,[])
      return
    }
    const external=sessions.has(family(model.getLanguageId())??"")
    const items=markers.filter(m=>external?m.owner===owner:m.owner!==owner).map(m=>({
      line:m.startLineNumber,column:m.startColumn,message:m.message,
      severity:m.severity===monaco.MarkerSeverity.Error?"error" as const:m.severity===monaco.MarkerSeverity.Warning?"warning" as const:"info" as const
    }))
    publish({projectPath,path,items})
  }
  function clear(doc:Document){
    if(!doc.model.isDisposed())monaco.editor.setModelMarkers(doc.model,owner,[])
    publish({projectPath,path:doc.path,items:[]})
  }
  function send(s:Connection,method:string,params:any){
    const args={projectPath,sessionId:s.sessionId,method:"textDocument/"+method,params}
    s.queue=s.queue.then(()=>invoke<void>("lsp_notify",args)).catch(e=>{
      if(sessions.get(s.language)===s)stop(s,String(e))
    })
  }
  function flush(s:Connection,d:Document){
    clearTimeout(d.timer)
    if(d.model.isDisposed()||d.version===d.model.getVersionId())return
    d.version=d.model.getVersionId()
    d.wire=++wire
    send(s,"didChange",{textDocument:{uri:d.uri,version:d.wire},contentChanges:[{text:d.model.getValue()}]})
  }
  function close(s:Connection,d:Document){
    clearTimeout(d.timer)
    d.listener.dispose()
    s.docs.delete(documentKey(d.uri))
    send(s,"didClose",{textDocument:{uri:d.uri}})
    clear(d)
  }
  function stop(s:Connection,reason?:string){
    sessions.delete(s.language)
    const args={projectPath,sessionId:s.sessionId}
    for(const d of s.docs.values())close(s,d)
    for(const sub of s.subscriptions)sub.dispose()
    void s.queue.then(()=>invoke("lsp_stop",args)).catch(()=>{})
    if(reason)status(s.language,names[s.language]+": "+reason)
  }
  function receive({projectPath:project,sessionId,method,params}:Message){
    if(project!==projectPath||project!==context.projectPath())return
    const s=[...sessions.values()].find(c=>c.sessionId===sessionId)
    if(!s)return
    if(method==="exit"){stop(s,"Sprachserver beendet. Nur lokale Funktionen verfügbar.");return}
    if(method!=="textDocument/publishDiagnostics")return
    const d=s.docs.get(documentKey(params.uri))
    if(!d||d.model.isDisposed()||!currentVersion(d.version,d.model.getVersionId(),d.wire,params.version)||
      !Array.isArray(params.diagnostics))return
    const severity=monaco.MarkerSeverity
    monaco.editor.setModelMarkers(d.model,owner,params.diagnostics.map((item:any)=>({
      ...range(item.range),message:item.message,source:item.source??names[s.language],
      severity:item.severity===1?severity.Error:item.severity===2?severity.Warning:severity.Info
    })))
    report(d.model)
  }
  function providers(s:Connection){
    const caps=s.capabilities,L=monaco.languages
    const selector=s.language==="typescript"?tsSelector:[s.language]
    const add=(...items:IDisposable[])=>s.subscriptions.push(...items)
    async function ask(model:Model,method:string,token:CancellationToken,p?:IPosition,extra={}):Promise<any>{
      const d=[...s.docs.values()].find(d=>d.model===model)
      if(!d||token.isCancellationRequested)return
      const version=model.getVersionId()
      for(const doc of s.docs.values())flush(s,doc)
      await s.queue
      const valid=()=>!dead&&context.projectPath()===projectPath&&sessions.get(s.language)===s&&
        s.docs.get(documentKey(d.uri))===d&&!model.isDisposed()&&model.getVersionId()===version&&!token.isCancellationRequested
      if(!valid())return
      const args={projectPath,sessionId:s.sessionId,requestId:++requestId}
      const cancel=token.onCancellationRequested(()=>void invoke("lsp_cancel",args).catch(()=>{}))
      try{
        const result=await invoke("lsp_request",{...args,method:"textDocument/"+method,
          params:{textDocument:{uri:d.uri},...(p?{position:position(p)}:{}),...extra}})
        if(valid())return result
      }catch(e){if(valid())status(s.language,names[s.language]+": "+String(e))}
      finally{cancel.dispose()}
    }
    function locations(value:any):languages.Location[]{
      return [value].flat().flatMap(item=>{
        const target=s.docs.get(documentKey(item?.uri??item?.targetUri??""))
        if(item&&!target)status(s.language,names[s.language]+": Navigation nur in geöffneten Projektdateien.")
        return target?[{uri:target.model.uri,range:range(item.range??item.targetSelectionRange)}]:[]
      })
    }
    if(caps.completionProvider)add(L.registerCompletionItemProvider(selector,{
      triggerCharacters:caps.completionProvider.triggerCharacters,
      async provideCompletionItems(m,p,_,token){
        const result=await ask(m,"completion",token,p)
        if(!result)return
        const w=m.getWordUntilPosition(p)
        return {incomplete:result.isIncomplete,suggestions:(result.items??result).map((i:any)=>({
          label:i.label,detail:i.detail,sortText:i.sortText,filterText:i.filterText,
          kind:[L.CompletionItemKind.Text,L.CompletionItemKind.Text,L.CompletionItemKind.Method,L.CompletionItemKind.Function,
            L.CompletionItemKind.Constructor,L.CompletionItemKind.Field,L.CompletionItemKind.Variable,L.CompletionItemKind.Class,
            L.CompletionItemKind.Interface,L.CompletionItemKind.Module,L.CompletionItemKind.Property][i.kind]??L.CompletionItemKind.Text,
          insertText:i.textEdit?.newText??i.insertText??i.label,
          range:i.textEdit?range(i.textEdit.range??i.textEdit.replace):new monaco.Range(p.lineNumber,w.startColumn,p.lineNumber,p.column)
        }))}
      }
    }))
    if(caps.hoverProvider)add(L.registerHoverProvider(selector,{async provideHover(m,p,t){
      const h=await ask(m,"hover",t,p)
      if(h)return {contents:[h.contents].flat().map(i=>({value:typeof i==="string"?i:i.value,isTrusted:false})),range:h.range?range(h.range):undefined}
    }}))
    if(caps.definitionProvider)add(L.registerDefinitionProvider(selector,{async provideDefinition(m,p,t){
      return locations(await ask(m,"definition",t,p))
    }}))
    if(caps.referencesProvider)add(L.registerReferenceProvider(selector,{async provideReferences(m,p,context,t){
      return locations(await ask(m,"references",t,p,{context}))
    }}))
    if(caps.documentFormattingProvider)add(L.registerDocumentFormattingEditProvider(selector,{
      displayName:names[s.language],async provideDocumentFormattingEdits(m,options,t){
        return (await ask(m,"formatting",t,undefined,{options}))?.map(edit)
      }
    }))
    if(caps.renameProvider)s.rename={async provideRenameEdits(m,p,newName,t){
      const versions=new Map([...s.docs.values()].map(d=>[d,d.model.getVersionId()]))
      const result=await ask(m,"rename",t,p,{newName})
      if(!result)return
      const edits:languages.IWorkspaceTextEdit[]=[]
      const changes=result.documentChanges??Object.entries(result.changes??{}).map(([uri,edits])=>({textDocument:{uri},edits}))
      const targets=renameTargets(changes,s.docs,versions,d=>pathOf(d.model)===d.path?d.model.getVersionId():undefined)
      if(!targets)return rejected
      for(const {doc:d,items} of targets){
        for(const item of items)edits.push({resource:d.model.uri,versionId:d.version,textEdit:edit(item)})
      }
      return {edits}
    }}
    if(s.rename&&s.language!=="typescript")add(L.registerRenameProvider(selector,s.rename))
  }

  // Monaco's built-in rename adapter silently skips missing models and omits versionId.
  const tsRename:languages.RenameProvider={async provideRenameEdits(m,p,newName,t){
    const external=sessions.get("typescript")?.rename
    if(external)return external.provideRenameEdits(m,p,newName,t)
    if(!pathOf(m))return rejected
    const current=generation,offset=m.getOffsetAt(p),file=m.uri.toString()
    const models=monaco.editor.getModels().filter(model=>pathOf(model)&&family(model.getLanguageId())==="typescript")
    const versions=new Map(models.map(model=>[model,model.getVersionId()]))
    const ts=monaco.typescript
    const factory=await (m.getLanguageId()==="javascript"?ts.getJavaScriptWorker():ts.getTypeScriptWorker())
    const worker=await factory(...models.map(model=>model.uri))
    const info=await worker.getRenameInfo(file,offset,{allowRenameOfImportPath:false})
    if(!info.canRename||info.fileToRename)return {edits:[],rejectReason:"Dieses Symbol kann nicht umbenannt werden."}
    const locations=await worker.findRenameLocations(file,offset,false,false,true)
    if(dead||t.isCancellationRequested)return
    if(!locations||current!==generation||projectPath!==context.projectPath()||
      models.some(model=>!pathOf(model)||model.getVersionId()!==versions.get(model)))return rejected
    const edits:languages.IWorkspaceTextEdit[]=[]
    for(const loc of locations){
      const target=models.find(model=>model.uri.toString()===loc.fileName)
      if(!target)return rejected
      const {start,length}=loc.textSpan
      edits.push({resource:target.uri,versionId:versions.get(target),textEdit:{
        range:monaco.Range.fromPositions(target.getPositionAt(start),target.getPositionAt(start+length)),
        text:(loc.prefixText??"")+newName+(loc.suffixText??"")
      }})
    }
    return {edits}
  }}

  async function attach(model:Model){
    client?.track(model)
    const path=pathOf(model),language=family(model.getLanguageId())
    if(!path||!language||!available[language]||dead)return
    if(context.projectPath()!==projectPath)return
    const s=sessions.get(language)
    if(!s){
      if(started.has(language))return
      started.add(language)
      const current=generation,project=projectPath
      try{
        const result=await invoke<Server>("lsp_start",{projectPath,language})
        if(dead||current!==generation||project!==context.projectPath()){
          await invoke("lsp_stop",{projectPath:project,sessionId:result.sessionId})
          return
        }
        const connection:Connection={...result,language,docs:new Map(),subscriptions:[],queue:Promise.resolve()}
        sessions.set(language,connection)
        providers(connection)
        status(language,names[language]+" aktiv · Nur geöffnete Dateien werden analysiert und umbenannt.")
        monaco.editor.getModels().forEach(attach)
      }catch(e){
        if(current===generation){
          const failed=sessions.get(language)
          if(failed)stop(failed)
          status(language,names[language]+": Start fehlgeschlagen. "+String(e))
        }
      }
      return
    }
    const uri=s.baseUri+wirePath(path)
    if(s.docs.has(documentKey(uri)))return
    const version=model.getVersionId()
    const d:Document={path,uri,model,version,wire:++wire,listener:model.onDidChangeContent(()=>{
      clear(d)
      clearTimeout(d.timer)
      d.timer=window.setTimeout(()=>flush(s,d),120)
    })}
    s.docs.set(documentKey(uri),d)
    send(s,"didOpen",{textDocument:{uri,languageId:model.getLanguageId(),version:d.wire,text:model.getValue()}})
    report(model)
  }
  function detach(model:Model){
    client?.detach(model)
    const path=pathOf(model)
    if(path)publish({projectPath,path,items:[]})
    for(const s of sessions.values())for(const d of s.docs.values())if(d.model===model)close(s,d)
    removed.delete(model)
  }
  function reset(){
    client?.dispose()
    client=undefined
    rename?.dispose()
    rename=undefined
    generation++
    for(const s of sessions.values())stop(s)
    for(const path of diagnostics.files.keys())publish({projectPath:diagnostics.project,path,items:[]})
    started.clear()
    removed.clear()
    available={}
  }
  function refresh(){
    if(dead||!ready)return
    const project=context.projectPath()
    if(project===projectPath){monaco.editor.getModels().forEach(attach);return}
    reset()
    projectPath=project
    diagnostics.select(project)
    if(!project)return
    const current=generation
    fallback(true)
    client=projectClient(monaco,projectPath,()=>current===generation&&context.projectPath()===projectPath&&!dead,pathOf,fallback)
    monaco.editor.getModels().forEach(report)
    if(!listening){
      status("error","Sprachserver-Ereignisse sind nicht verfügbar.")
      return
    }
    void invoke<Record<string,boolean>>("lsp_detect",{projectPath}).then(found=>{
      if(current!==generation)return
      available={...found,typescript:false}
      delete found.typescript
      for(const lang in names)if(lang!=="typescript")status(lang,found[lang]?names[lang]+" bereit":
        servers[lang]+" fehlt oder ist nicht sicher verfügbar. "+(lang==="typescript"?"Monaco übernimmt.":names[lang]+" ohne LSP."))
      monaco.editor.getModels().forEach(attach)
    }).catch(e=>{if(current===generation)status("error","Servererkennung fehlgeschlagen: "+String(e))})
  }
  async function init(){
    monaco=await getMonaco()
    if(dead)return
    const E=monaco.editor
    subscriptions.push(
      E.onDidCreateModel(attach),E.onWillDisposeModel(detach),
      E.onDidChangeModelLanguage(({model})=>{detach(model);void attach(model)}),
      E.onDidChangeMarkers(uris=>{for(const uri of uris){const m=E.getModel(uri);if(m)report(m)}}),
      E.registerEditorOpener({openCodeEditor(_,resource,pos){
        const path=resource.scheme==="file"&&relative(projectPath,resource.fsPath)
        if(!path||!projectPath||context.projectPath()!==projectPath)return false
        const line=pos&&("lineNumber" in pos?pos.lineNumber:pos.startLineNumber)
        const column=pos&&("column" in pos?pos.column:pos.startColumn)
        window.dispatchEvent(new CustomEvent("codlero:open-file",{detail:{projectPath,path,line,column}}))
        return true
      }}))
    for(const type of ["editor-active","file-saved","file-changed"]){
      window.addEventListener("codlero:"+type,event=>{
        const info=(event as CustomEvent).detail
        if(info.projectPath!==projectPath)return
        if(type!=="editor-active")client?.changed()
        if(type==="editor-active"){
          const m=getActiveEditor()?.getModel()
          if(m)void attach(m)
        }else if(type==="file-saved"){
          for(const s of sessions.values())for(const d of s.docs.values())if(d.path===info.path){
            flush(s,d)
            send(s,"didSave",{textDocument:{uri:d.uri}})
          }
        }else{
          const old=info.oldPath??(/^(delete|remove)/i.test(info.kind)?info.path:null)
          if(!old)return
          for(const m of E.getModels()){
            const path=pathOf(m)
            if(path===old||path?.startsWith(old+"/")){detach(m);removed.add(m)}
          }
          for(const path of diagnostics.files.keys())if(path===old||path.startsWith(old+"/"))publish({projectPath,path,items:[]})
        }
      },{signal:events.signal})
    }
    try{
      const off=await getCurrentWindow().listen<Message>("codlero:lsp-event",e=>receive(e.payload))
      if(dead){off();return}
      subscriptions.push({dispose:off})
      listening=true
    }catch{
      if(dead)return
    }
    ready=true
    refresh()
  }
  void init().catch(e=>{if(!dead)status("error","Monaco konnte nicht geladen werden: "+String(e))})
  return {refresh,dispose(){
    if(dead)return
    dead=true
    events.abort()
    subscriptions.forEach(sub=>sub.dispose())
    reset()
    diagnostics.select("")
  }}
}
