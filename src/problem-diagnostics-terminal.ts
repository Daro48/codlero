import {projectFile,type Diagnostic,type Diagnostics} from "./language-core.ts"

export type TerminalEvent={
  version:1; projectPath:string; sessionId:string; runId:string|null; seq:number; timestamp:number
  kind:"opened"|"focused"|"command"|"output"|"exit"|"closed"
  cwd:string; command?:string; text?:string; exitCode?:number|null
}

function tool(command=""){
  if(/\b(?:npm|pnpm|yarn)\s+audit\b/i.test(command))return "Audit"
  if(/\beslint\b|\brun lint\b/i.test(command))return "ESLint"
  if(/\btsc\b|\btypecheck\b/i.test(command))return "TypeScript"
  if(/\b(?:cargo|rustc)\b/i.test(command))return "Rust"
  if(/\b(?:gcc|g\+\+|clang|cl\.exe)\b/i.test(command))return "C/C++"
  if(/\b(?:dotnet|msbuild)\b/i.test(command))return ".NET"
  if(/\b(?:build|vite|webpack|make|esbuild)\b/i.test(command))return "Build"
  return ""
}

function severity(value:string):Diagnostic["severity"]{
  return /warn/i.test(value)?"warning":/note|info|hint/i.test(value)?"info":"error"
}

class Parser {
  tail=""
  eslint=""
  audit=""
  rust?:{level:string;code?:string;message:string}
  build=""
  auditDetails=false
  last?:Diagnostic
  parse(raw:string,event:TerminalEvent,source:string):Diagnostic|undefined{
    const line=raw.replace(/\x1b\][^\x07]*?(?:\x07|\x1b\\)/g,"")
      .replace(/(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g,"").replace(/[\x00-\x08\x0b-\x1f]/g,"")
    const text=line.trim()
    const {projectPath,cwd,runId}=event
    const make=(file:string,row:string,col:string,level:string,message:string,name:string,code?:string)=>{
      const path=projectFile(projectPath,file.trim().replace(/^["']|["']$/g,""),cwd)
      if(!path||!message.trim())return
      return {projectPath,path,line:Number(row),column:Number(col),severity:severity(level),
        source:name,code,message:message.trim(),runId,category:"code" as const}
    }
    const last=this.last
    this.last=undefined
    if(!text)return
    if(source==="Audit"||/^(?:Severity: |[\d]+ (?:\w+ )?vulnerabilit|found \d+ .*vulnerabilit)/i.test(text)){
      const level=text.match(/^Severity:\s*(low|moderate|high|critical)/i)
      const summary=text.match(/^(?:found )?([1-9]\d*) (?:\w+ )?vulnerabilit(?:y|ies)\b/i)
      if(summary&&this.auditDetails)return
      if(level)this.auditDetails=true
      if(level||summary){
        const item=make("package.json","1","1","warning",level&&this.audit?this.audit+" · "+text:text,"Audit",level?.[1])
        if(item)return {...item,category:"dependency-security"}
      }
      if(source==="Audit"&&/^@?[\w./-]+\s+[\d<>=*~^]/.test(text))this.audit=text
    }
    const rust=text.match(/^(error|warning|note)(?:\[(\w+)\])?:\s+(.+)/i)
    if(rust)this.rust={level:rust[1],code:rust[2],message:rust[3]}
    const arrow=text.match(/^-->\s+(.+):(\d+):(\d+)$/)
    if(arrow&&this.rust){
      const {level,message,code}=this.rust
      this.rust=undefined
      return make(arrow[1],arrow[2],arrow[3],level,message,"Rust",code)
    }
    const lint=text.match(/^(\d+):(\d+)\s+(error|warning|info)\s+(.+)$/i)
    if(lint&&this.eslint){
      const parts=lint[4].split(/\s{2,}/)
      const code=parts.length>1?parts.pop():undefined
      return make(this.eslint,lint[1],lint[2],lint[3],parts.join(" "),"ESLint",code)
    }
    if(/\.[cm]?[jt]sx?$|\.vue$|\.svelte$/i.test(text)){this.eslint=text;return}
    const header=text.match(/^(?:✘\s*)?\[ERROR\]\s*(.+)|^ERROR in (.+)$/i)
    if(header)this.build=header[1]??header[2]
    const webpack=text.match(/^ERROR in (.+?) (\d+):(\d+)(?:-\d+)?\s*(.*)$/)
    if(webpack){
      this.build=""
      const item=make(webpack[1],webpack[2],String(Number(webpack[3])+1),"error",webpack[4]||"Build error","Build")
      return item
    }
    const point=text.replace(/^(?:ERROR in |file:\s*)/i,"").match(
      /^(.+?)(?:\((\d+)(?:,\s*(\d+))?\)|:(\d+)(?::(\d+))?)\s*(?::\s*|\s+-\s+|\s+|$)(.*)$/)
    if(point){
      const [,file,a,b,c,d,body]=point
      const detail=body.match(/^(?:(?:fatal )?(error|warning|warn|note|info|hint)\b\s*)?([a-z]+\d+)?\s*:?\s*(.*)$/i)
      if(!detail)return
      const [,level,code,message]=detail
      const name=/^TS/i.test(code??"")?"TypeScript":this.build?"Build":source||"Compiler"
      if(!level&&!code&&!this.build&&(!source||!/\.\w+$/.test(file)))return
      if(/^(?:at |https?:|npm )/.test(file))return
      const result=make(file,a||c,b||(d&&this.build&&source==="Build"?String(Number(d)+1):d)||"1",level||"error",message||this.build,name,code)
      this.build=""
      return result
    }
    if(last&&last.category==="code"&&/^\s+\S/.test(line)&&!/^(\d+\s*\||[|~^]|at\s|-->)/.test(text)&&last.message.length<4096){
      last.message+="\n"+text
      return last
    }
  }
}

type Run={
  named:boolean; session:string; parser:Parser; source:string; started:number; owners:Set<string>
  files:Map<string,Diagnostic[]>; invalid:Set<string>
}

export class TerminalDiagnostics {
  private store:Diagnostics
  private generation=-1
  private seq=new Map<string,number>()
  private runs=new Map<string,Run>()
  private latest=new Map<string,{started:number;id:string}>()
  private closed=new Set<string>()
  private ended=new Set<string>()
  constructor(store:Diagnostics){this.store=store}

  invalidate(path:string,terminalOnly=false){
    const file=projectFile(this.store.project,path)
    if(!file)return
    for(const run of this.runs.values())run.invalid.add(this.store.key(file))
    this.store.invalidate(file,terminalOnly)
  }

  accept(e:TerminalEvent){
    const store=this.store
    if(!e||e.version!==1||!store.project||e.projectPath!==store.project||
      !Number.isSafeInteger(e.seq)||!Number.isFinite(e.timestamp)||typeof e.cwd!=="string"||
      typeof e.sessionId!=="string"||!(e.runId===null||typeof e.runId==="string"))return false
    if(this.generation!==store.generation){
      this.generation=store.generation
      this.seq.clear()
      for(const [key,active] of this.runs)if(active.named)this.ended.add(key)
      this.runs.clear()
      this.latest.clear()
      this.closed.clear()
    }
    const session=e.sessionId
    if(this.closed.has(session)||e.seq<=(this.seq.get(session)??-1))return false
    this.seq.set(session,e.seq)
    const id=JSON.stringify([store.project,session,e.runId])
    if(e.kind==="opened"||e.kind==="focused")return false
    if(e.kind==="closed"){
      this.closed.add(session)
      for(const [key,active] of this.runs)if(active.session===session&&key!==id)this.runs.delete(key)
    }
    if(this.ended.has(id))return false
    if(e.kind==="command"&&e.runId!==null)this.runs.delete(JSON.stringify([store.project,session,null]))
    let run=this.runs.get(id)
    if(e.kind==="command"||!run){
      if(e.kind!=="command"&&e.kind!=="output")return false
      this.ended.delete(id)
      run={named:e.runId!==null,session,parser:new Parser(),started:e.timestamp,source:tool(e.command),owners:new Set(),files:new Map(),invalid:new Set()}
      this.runs.set(id,run)
    }
    const current=run
    let changed=false
    const claim=(source:string)=>{
      const owner="terminal:"+JSON.stringify([store.key(projectFile(store.project,"__cwd__",e.cwd)??e.cwd),source,source==="Build"?session:null])
      const prior=this.latest.get(owner)
      if(current.owners.has(owner))return prior?.id===id?owner:undefined
      if(prior&&prior.started>current.started)return
      this.latest.set(owner,{started:current.started,id})
      current.owners.add(owner)
      store.clearOwner(owner)
      changed=true
      return owner
    }
    if(e.kind==="command"){
      if(run.source)claim(run.source)
      return changed
    }
    const finish=e.kind==="exit"||e.kind==="closed"
    const parser=run.parser
    const lines=(parser.tail+(typeof e.text==="string"?e.text:"")).split(/\r\n?|\n/)
    parser.tail=finish?"":lines.pop()??""
    if(parser.tail.length>16384)parser.tail=""
    const dirty=new Map<string,{owner:string;path:string;items:Diagnostic[]}>()
    for(const line of lines){
      if(line.length>16384)continue
      const previous=parser.last
      const item=parser.parse(line,e,run.source)
      if(!item)continue
      const path=store.key(item.path)
      if([...run.invalid].some(p=>path===p||path.startsWith(p+"/")))continue
      const owner=claim(item.category==="dependency-security"?"Audit":run.source||item.source)
      if(!owner)continue
      parser.last=item
      const key=JSON.stringify([owner,path])
      const items=run.files.get(key)??[]
      if(previous!==item&&items.length<2000)items.push(item)
      run.files.set(key,items)
      dirty.set(key,{owner,path:item.path,items})
    }
    for(const {owner,path,items} of dirty.values())store.update({projectPath:e.projectPath,path,items},owner)
    if(finish){
      this.runs.delete(id)
      if(e.runId!==null)this.ended.add(id)
      if(this.ended.size>512)this.ended.delete(this.ended.values().next().value!)
    }
    return changed||dirty.size>0
  }
}
