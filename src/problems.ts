import "./problems.css"
import {diagnostics,type Report} from "./language-core"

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
        label.prepend(severityIcon(severity))
        button.append(label,message)
        button.onclick=()=>window.dispatchEvent(new CustomEvent("codlero:open-file",{detail:{projectPath,path,line,column}}))
        group.append(button)
      }
      fragment.append(group)
    }
    if(!fragment.childNodes.length)fragment.append(diagnostics.files.size?"Keine passenden Meldungen":"Keine Probleme gemeldet")
    list.replaceChildren(fragment)
    restore?.focus({preventScroll:true})
    panel.querySelector("strong")!.textContent=counts.error+" Fehler · "+counts.warning+(counts.warning===1?" Warnung · ":" Warnungen · ")+counts.info+(counts.info===1?" Hinweis":" Hinweise")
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
