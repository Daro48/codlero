import "./problems.css"
import {diagnostics,type Report} from "./language-core"

export function createProblemsPanel(root:HTMLElement,context:{projectPath:()=>string}) {
  const panel=document.createElement("section")
  panel.className="problems-panel"
  panel.innerHTML=`<header><strong aria-live="polite"></strong>
    <input type="search" aria-label="Probleme filtern" placeholder="Datei oder Meldung">
    <select aria-label="Schweregrad"><option value="">Alle</option><option value="error">Fehler</option>
    <option value="warning">Warnungen</option><option value="info">Hinweise</option></select></header>
    <div class="problem-list"></div><footer role="status"></footer>`
  root.append(panel)
  const input=panel.querySelector("input")!, select=panel.querySelector("select")!
  const list=panel.querySelector(".problem-list")!
  const labels={error:"Fehler",warning:"Warnung",info:"Hinweis"}
  function refresh(){
    const projectPath=context.projectPath()
    diagnostics.select(projectPath)
    const closed=new Set(Array.from(list.querySelectorAll<HTMLDetailsElement>("details:not([open])"),e=>e.dataset.path))
    const focus=document.activeElement instanceof HTMLElement?document.activeElement.dataset.problem:undefined
    const counts={error:0,warning:0,info:0}
    const fragment=document.createDocumentFragment()
    let restore:HTMLElement|undefined
    for(const [path,items] of diagnostics.matches(input.value,select.value)){
      const group=document.createElement("details"),title=document.createElement("summary")
      group.dataset.path=path
      group.open=!closed.has(path)
      title.textContent=path+" ("+items.length+")"
      group.append(title)
      for(const {severity,line,column,message} of items){
        counts[severity]++
        const button=document.createElement("button"),label=document.createElement("span")
        button.type="button"
        button.className="problem-item "+severity
        button.dataset.problem=JSON.stringify([path,line,column,message])
        if(button.dataset.problem===focus)restore=button
        label.textContent=labels[severity]+" "+line+":"+column
        button.append(label,message)
        button.onclick=()=>window.dispatchEvent(new CustomEvent("codlero:open-file",{detail:{projectPath,path,line,column}}))
        group.append(button)
      }
      fragment.append(group)
    }
    if(!fragment.childNodes.length)fragment.append(diagnostics.files.size?"Keine passenden Meldungen":"Keine Probleme gemeldet")
    list.replaceChildren(fragment)
    restore?.focus({preventScroll:true})
    panel.querySelector("strong")!.textContent=counts.error+" Fehler · "+counts.warning+" Warnungen · "+counts.info+" Hinweise"
    panel.querySelector("footer")!.textContent=[...diagnostics.statuses.values()].join(" · ")
  }
  let frame=0
  function schedule(){
    if(!frame)frame=requestAnimationFrame(()=>{frame=0;refresh()})
  }
  function report(event:Event){
    diagnostics.update((event as CustomEvent<Report>).detail)
    schedule()
  }
  window.addEventListener("codlero:diagnostics",report)
  window.addEventListener("codlero:language-status",schedule)
  input.oninput=select.onchange=refresh
  refresh()
  return {refresh,dispose(){
    cancelAnimationFrame(frame)
    window.removeEventListener("codlero:diagnostics",report)
    window.removeEventListener("codlero:language-status",schedule)
    panel.remove()
  }}
}
