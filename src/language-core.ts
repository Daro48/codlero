export type Problem = {line:number; column:number; severity:"error"|"warning"|"info"; message:string}
export type Report = {projectPath:string; path:string; items:Problem[]}
export type Point = {line:number; character:number}
export function position(p:{lineNumber:number; column:number}) {
  return {line:p.lineNumber-1,character:p.column-1}
}
export function range(r:{start:Point;end:Point}) {
  return {startLineNumber:r.start.line+1,startColumn:r.start.character+1,
    endLineNumber:r.end.line+1,endColumn:r.end.character+1}
}
export function family(id:string) {
  return id==="javascript"?"typescript":["typescript","rust","python"].includes(id)?id:null
}
export function relative(root:string,file:string) {
  if(!root||file.includes("\0"))return
  const prefix=root.replaceAll("\\","/").replace(/\/+$/,"")+"/"
  file=file.replaceAll("\\","/")
  if (!(prefix[1]===":"?file.toLowerCase().startsWith(prefix.toLowerCase()):file.startsWith(prefix))) return
  const path=file.slice(prefix.length)
  if(path.split("/").some(part=>!part||part==="."||part===".."||part.includes(":"))) return
  return path
}
// VS Code's URI serializer escapes the Windows drive colon and lowercases the drive.
export function documentKey(uri:string) {
  return uri.replace(/^file:\/\/\/([a-z])(?:%3a|:)\//i,(_,drive)=>"file:///"+drive.toLowerCase()+":/")
}

export function currentVersion(sent:number,actual:number,wire:number,reported:unknown){
  return sent===actual&&(reported==null||reported===wire)
}

type Snapshot={version:number;wire:number}
export function renameTargets<T extends Snapshot>(changes:any[], docs:Map<string,T>,
  versions:Map<T,number>, live:(doc:T)=>number|undefined){
  const targets:{doc:T;items:any[]}[]=[]
  for(const change of changes){
    const ref=change?.textDocument
    const doc=typeof ref?.uri==="string"?docs.get(documentKey(ref.uri)):undefined
    if(!doc||versions.get(doc)!==doc.version||!Array.isArray(change.edits))return
    const actual=live(doc)
    if(actual===undefined||!currentVersion(doc.version,actual,doc.wire,ref.version))return
    targets.push({doc,items:change.edits})
  }
  return targets
}
export class Diagnostics {
  files=new Map<string,Problem[]>()
  statuses=new Map<string,string>()
  project=""
  select(project:string) {
    if(this.project===project)return
    this.project=project
    this.files.clear()
    this.statuses.clear()
  }
  update({projectPath,path,items}:Report) {
    if(projectPath!==this.project)return
    if(items.length)this.files.set(path,items)
    else this.files.delete(path)
  }
  matches(query:string,severity:string) {
    const groups=new Map<string,Problem[]>()
    for(const [path,list] of this.files) {
      const items=list.filter(i=>(!severity||severity===i.severity)&&
        (path+" "+i.message).toLowerCase().includes(query.trim().toLowerCase()))
      if(items.length)groups.set(path,items)
    }
    return groups
  }
}
export const diagnostics=new Diagnostics()
export function status(key:string,message:string) {
  diagnostics.statuses.set(key,message)
  window.dispatchEvent(new Event("codlero:language-status"))
}
export function publish(report:Report) {
  diagnostics.update(report)
  window.dispatchEvent(new CustomEvent("codlero:diagnostics",{detail:report}))
}
