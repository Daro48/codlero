export type Problem = {line:number; column:number; severity:"error"|"warning"|"info"; message:string
  source?:string; code?:string; endLine?:number; endColumn?:number
  runId?:string|null; category?:"code"|"dependency-security"
}
export type Report = {projectPath:string; path:string; items:Problem[]; source?:string}
export type Diagnostic = Problem & Required<Pick<Problem,"source"|"category">> & {
  projectPath:string; path:string
}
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
  if (!(prefix[1]===":"||prefix.startsWith("//")?file.toLowerCase().startsWith(prefix.toLowerCase()):file.startsWith(prefix))) return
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
// Resolve lexical paths only. The project file API enforces filesystem boundaries.
export function projectFile(root:string,input:string,cwd=root) {
  if(!root || !input || /[\x00-\x1f]/.test(root+input+cwd))return
  const slash=(s:string)=>s.replaceAll("\\","/")
  root=slash(root)
  input=slash(input)
  cwd=slash(cwd)
  const absolute=(s:string)=>/^(?:[a-z]:)?\//i.test(s)
  if(!absolute(input)){
    if(!absolute(cwd)&&cwd!==root)cwd=root+"/"+cwd
    input=cwd.replace(/\/+$/,"")+"/"+input
  }
  const prefix=input.match(/^(?:[a-z]:\/|\/\/|\/)/i)?.[0]??""
  const parts:string[]=[]
  for(const part of input.slice(prefix.length).split("/")){
    if(!part||part===".")continue
    if(part===".."){
      if(!parts.pop())return
    }else{
      if(part.includes(":")||(/^(?:[a-z]:|\/\/)/i.test(root)&&/[ .]$/.test(part)))return
      parts.push(part)
    }
  }
  return relative(root,prefix+parts.join("/"))
}

export function location(projectPath:string,path:string,{line,column}:Problem){
  const file=projectFile(projectPath,path)
  if(file&&[line,column].every(n=>Number.isSafeInteger(n)&&n>=1&&n<=2147483647))
    return {projectPath,path:file,line,column}
}

export class Diagnostics {
  files=new Map<string,Problem[]>()
  statuses=new Map<string,string>()
  project=""
  generation=0
  private display=new Map<string,string>()
  private reports=new Map<string,Map<string,Problem[]>>()
  select(project:string) {
    if(this.project===project)return
    this.project=project
    this.generation++
    this.reports.clear()
    this.display.clear()
    this.files.clear()
    this.statuses.clear()
  }
  key(path:string){
    return /^(?:[a-z]:|[\\/]{2})/i.test(this.project)?path.toLowerCase():path
  }
  update({projectPath,path,items,source}:Report,owner="editor:"+(source??"")) {
    if(projectPath!==this.project||typeof path!=="string"||!Array.isArray(items))return
    const file=projectFile(projectPath,path)
    if(!file)return
    const key=this.key(file)
    const reports=this.reports.get(key)??new Map<string,Problem[]>()
    const valid=items.filter(i=>i&&typeof i.message==="string"&&i.message.trim()&&
      ["error","warning","info"].includes(i.severity)&&location(projectPath,file,i))
    if(valid.length)reports.set(owner,source?valid.map(i=>({...i,source:i.source??source})):valid)
    else reports.delete(owner)
    if(!reports.size){
      this.reports.delete(key)
      this.files.delete(key)
      this.display.delete(key)
      return
    }
    if(!this.display.has(key))this.display.set(key,file)
    this.reports.set(key,reports)
    const unique=new Map<string,Problem>()
    const rank={error:3,warning:2,info:1}
    for(const list of reports.values())for(const item of list){
      const id=JSON.stringify([item.category??"code",item.line,item.column,item.message.trim().replace(/\s+/g," ")])
      const previous=unique.get(id)
      if(!previous||rank[item.severity]>rank[previous.severity])unique.set(id,item)
    }
    this.files.set(key,[...unique.values()].sort((a,b)=>a.line-b.line||a.column-b.column))
  }
  clearOwner(owner:string){
    for(const [path,reports] of this.reports)if(reports.has(owner))
      this.update({projectPath:this.project,path,items:[]},owner)
  }
  invalidate(path:string,terminalOnly=false){
    const file=projectFile(this.project,path)
    if(!file)return
    const prefix=this.key(file)
    for(const [key,reports] of this.reports){
      if(key!==prefix&&!key.startsWith(prefix+"/"))continue
      for(const owner of reports.keys())if(!terminalOnly||owner.startsWith("terminal:"))
        this.update({projectPath:this.project,path:key,items:[]},owner)
    }
  }
  matches(query:string,severity:string) {
    const groups=new Map<string,Problem[]>()
    const needle=query.trim().toLowerCase()
    for(const [path,list] of this.files) {
      const items=list.filter(i=>(!severity||severity===i.severity)&&
        [path,i.message,i.source,i.code].join(" ").toLowerCase().includes(needle))
      if(items.length)groups.set(this.display.get(path)??path,items)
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
