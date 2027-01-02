import "./problems.css"
import {diagnostics,location,relative,type Problem,type Report} from "./language-core"

import {TerminalDiagnostics,type TerminalEvent} from "./problem-diagnostics-terminal"
import {getMonaco} from "./editor-api"

const sharedIcons = Object.values(import.meta.glob<{
  icon(name: string, size?: number): SVGSVGElement
}>("./ui-icon[s].ts", { eager: true }))[0]

function severityIcon(severity: "error" | "warning" | "info") {
  const names = {error:"circle-x", warning:"triangle-alert", info:"info"}
  if (sharedIcons) return sharedIcons.icon(names[severity])
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg")
  const path = document.createElementNS(svg.namespaceURI, "path")
  const circle = "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0"
  path.setAttribute("d", {
    error: circle+"M9 9l6 6m0-6-6 6",
    info: circle+"M12 11v5m0-9v.1",
    warning:"M12 3 2 21h20ZM12 10v4m0 3v.1"
  }[severity])
  for (const [key,value] of Object.entries({width:"16",height:"16",viewBox:"0 0 24 24",
    fill:"none",stroke:"currentColor","stroke-width":"1.75","stroke-linecap":"round","aria-hidden":"true"}))
    svg.setAttribute(key,value)
  svg.append(path)
  return svg
}

export function createProblemsPanel(root:HTMLElement,context:{projectPath:()=>string}) {
  const panel=document.createElement("section")
  panel.className="problems-panel"
  panel.innerHTML=`<header><strong aria-live="polite"></strong>
    <input type="search" aria-label="Probleme filtern" placeholder="Datei, Quelle, Code oder Meldung">
    <select aria-label="Schweregrad"><option value="">Alle</option><option value="error">Fehler</option>
    <option value="warning">Warnungen</option><option value="info">Hinweise</option></select></header>
    <div class="problem-list"></div><footer role="status"></footer>`
  root.append(panel)
  const input=panel.querySelector("input")!, select=panel.querySelector("select")!
  const list=panel.querySelector(".problem-list")!
  const labels={error:"Fehler",warning:"Warnung",info:"Hinweis"}
  const terminal=new TerminalDiagnostics(diagnostics)
  const events=new AbortController()
  const {signal}=events
  let selected=""
  function refresh(){
    const projectPath=context.projectPath()
    diagnostics.select(projectPath)
    if(selected!==projectPath){
      selected=projectPath
      list.replaceChildren()
      input.value=select.value=""
    }
    const closed=new Set(Array.from(list.querySelectorAll<HTMLDetailsElement>("details:not([open])"),e=>e.dataset.path))
    const focus=document.activeElement instanceof HTMLElement?document.activeElement.dataset.problem:undefined
    const counts={error:0,warning:0,info:0,security:0}
    for(const items of diagnostics.files.values())for(const item of items){
      if(item.category==="dependency-security")counts.security++
      else counts[item.severity]++
    }
    const fragment=document.createDocumentFragment()
    let restore:HTMLElement|undefined
    function identify(element:HTMLElement,id:string){
      element.dataset.problem=id
      if(id===focus)restore=element
    }
    function group(id:string,title:string){
      const section=document.createElement("details"),summary=document.createElement("summary")
      section.dataset.path=id
      section.open=!closed.has(id)
      summary.textContent=title
      identify(summary,id)
      section.append(summary)
      return section
    }
    const matches=diagnostics.matches(input.value,select.value)
    for(const security of [false,true]){
      const category=group(String(security),"")
      let total=0
      for(const [path,items] of matches){
        const sources=new Map<string,Problem[]>()
        for(const item of items){
          if((item.category==="dependency-security")!==security)continue
          const name=item.source||"Sprachdienst"
          if(!sources.has(name))sources.set(name,[])
          sources.get(name)!.push(item)
        }
        if(!sources.size)continue
        const n=[...sources.values()].reduce((sum,rows)=>sum+rows.length,0)
        total+=n
        const file=group(JSON.stringify([security,path]),path+" ("+n+")")
        for(const [name,rows] of sources){
          const source=group(JSON.stringify([security,path,name]),name+" ("+rows.length+")")
          for(const item of rows){
            const {severity,line,column,message,code}=item
            const button=document.createElement("button"),label=document.createElement("span")
            button.type="button"
            button.className="problem-item "+severity
            identify(button,JSON.stringify([security,path,name,line,column,code,message]))
            label.textContent=labels[severity]+" "+line+":"+column
            label.prepend(severityIcon(severity))
            button.append(label,code?code+" · "+message:message)
            button.onclick=()=>{
              const detail=location(projectPath,path,item)
              if(detail&&context.projectPath()===projectPath)
                window.dispatchEvent(new CustomEvent("codlero:open-file",{detail}))
            }
            source.append(button)
          }
          file.append(source)
        }
        category.append(file)
      }
      if(total){
        category.firstElementChild!.textContent=(security?"Sicherheit der Abhängigkeiten":"Code")+" ("+total+")"
        fragment.append(category)
      }
    }
    if(!fragment.childNodes.length){
      const empty=document.createElement("p")
      empty.textContent=!projectPath?"Öffne ein Projekt, um Diagnosen zu sehen.":diagnostics.files.size?
        "Keine Treffer. Ändere die Suche oder den Schweregrad.":
        "Keine Probleme gemeldet. Hier erscheinen Diagnosen geöffneter Dateien und Ergebnisse deiner Terminalprüfungen."
      fragment.append(empty)
    }
    list.replaceChildren(fragment)
    restore?.focus({preventScroll:true})
    panel.querySelector("strong")!.textContent=counts.error+" Fehler · "+counts.warning+
      (counts.warning===1?" Warnung · ":" Warnungen · ")+counts.info+(counts.info===1?" Hinweis":" Hinweise")+
      " · Sicherheit ("+counts.security+")"
    panel.querySelector("footer")!.textContent=[...diagnostics.statuses.values()].join(" · ")
  }
  panel.onkeydown=event=>{
    if(event.target===select||event.altKey||event.ctrlKey||event.metaKey)return
    if(event.key==="Escape"){input.value="";select.value="";refresh();input.focus();return}
    if(event.target===input&&event.key!=="ArrowDown")return
    const rows=[...list.querySelectorAll<HTMLElement>("summary,button")].filter(row=>
      !(row.tagName==="SUMMARY"?row.parentElement?.parentElement:row.parentElement)?.closest("details:not([open])"))
    const index=rows.indexOf(document.activeElement as HTMLElement)
    const row=rows[index]
    const section=row?.closest("details")
    switch(event.key){
      case "Home":rows[0]?.focus();break
      case "End":rows.at(-1)?.focus();break
      case "ArrowDown":rows[index+1]?.focus();break
      case "ArrowUp":(rows[index-1]??input).focus();break
      case "ArrowLeft":
        if(row?.matches("summary")&&section?.open)section.open=false
        else (row?.matches("summary")?section?.parentElement?.closest("details"):section)?.querySelector("summary")?.focus()
        break
      case "ArrowRight":
        if(row?.matches("summary")&&section){
          if(section.open)rows[index+1]?.focus()
          else section.open=true
        }
        break
      default:return
    }
    event.preventDefault()
  }
  let frame=0
  function schedule(){
    if(!frame)frame=requestAnimationFrame(()=>{frame=0;refresh()})
  }
  function listen<T>(name:string,handler:(detail:T)=>void){
    window.addEventListener("codlero:"+name,event=>handler((event as CustomEvent<T>).detail),{signal})
  }
  let monaco:Awaited<ReturnType<typeof getMonaco>>|undefined
  // The language service already filters markers by active provider and document version.
  // Only enrich the markers it published, never reintroduce a suppressed provider.
  listen<Report>("diagnostics",report=>{
    if(!report||!Array.isArray(report.items)||report.projectPath!==context.projectPath())return
    diagnostics.select(report.projectPath)
    if(monaco&&report.items.length&&!report.source){
      const api=monaco
      const model=api.editor.getModels().find(m=>m.uri.scheme==="file"&&relative(report.projectPath,m.uri.fsPath)===report.path)
      if(model){
        const markers=api.editor.getModelMarkers({resource:model.uri})
        report={...report,items:report.items.map(item=>{
          const marker=markers.find(m=>m.startLineNumber===item.line&&m.startColumn===item.column&&m.message===item.message)
          if(!marker||item.source)return item
          return {...item,source:marker.source||marker.owner,endLine:marker.endLineNumber,endColumn:marker.endColumn,
            code:typeof marker.code==="string"?marker.code:marker.code?.value}
        })}
      }
    }
    diagnostics.update(report)
    schedule()
  })
  void getMonaco().then(api=>{
    if(signal.aborted)return
    monaco=api
    const watch=(model:import("monaco-editor").editor.ITextModel)=>{
      if(model.uri.scheme!=="file")return
      const subscription=model.onDidChangeContent(()=>{
        const path=relative(context.projectPath(),model.uri.fsPath)
        if(path&&diagnostics.project===context.projectPath()){
          terminal.invalidate(path,true)
          diagnostics.update({projectPath:diagnostics.project,path,items:[]})
          schedule()
        }
      })
      const dispose=()=>{subscription.dispose();end.dispose();signal.removeEventListener("abort",dispose)}
      const end=model.onWillDispose(dispose)
      signal.addEventListener("abort",dispose)
    }
    api.editor.getModels().forEach(watch)
    const created=api.editor.onDidCreateModel(watch)
    signal.addEventListener("abort",()=>created.dispose())
  }).catch(()=>{/* Language service reports unavailable Monaco in the status footer. */})
  listen<TerminalEvent>("terminal-event",event=>{
    diagnostics.select(context.projectPath())
    if(terminal.accept(event)||selected!==diagnostics.project)schedule()
  })
  for(const name of ["file-changed","file-saved"]){
    listen<{projectPath:string;path:string;oldPath?:string;kind?:string}>(name,change=>{
      if(change?.projectPath!==context.projectPath()||change.projectPath!==diagnostics.project)return
      if(change.oldPath)terminal.invalidate(change.oldPath)
      const removed=/^(delete|remove)/i.test(change.kind??"")
      terminal.invalidate(change.path,!removed)
      if(name==="file-changed"&&!removed&&!monaco?.editor.getModels().some(model=>
        model.uri.scheme==="file"&&relative(change.projectPath,model.uri.fsPath)===change.path))
        diagnostics.update({projectPath:change.projectPath,path:change.path,items:[]})
      schedule()
    })
  }
  window.addEventListener("codlero:language-status",schedule,{signal})
  input.oninput=select.onchange=refresh
  refresh()
  return {refresh,dispose(){
    events.abort()
    cancelAnimationFrame(frame)
    panel.remove()
  }}
}
