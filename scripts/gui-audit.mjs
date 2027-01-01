import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'

const sizes = ['1920x1080','1600x900','1366x768','1280x720','1024x768','800x600','640x400']
const scenes = ['chat','editor','split','explorer','parallel','terminal','problems','filename',
  'message','running','approval','settings','accounts','empty','error','keyboard','reopen','dialog','notification']

export function matrix(args = []) {
  const full = args.includes('--full')
  const options = {}
  for (const arg of args) {
    if (['--full','--quick','--reduced'].includes(arg)) continue
    const m = /^--(size|theme|zoom|scenario)=(.+)$/.exec(arg)
    if (!m) throw Error('Unbekannte Option '+arg)
    options[m[1]] = [...new Set(m[2].split(','))]
  }
  function select(key, all, quick = all) {
    const list = options[key] ?? (full ? all : quick)
    for (const item of list) if (!all.includes(item)) throw Error(key+' ungültig: '+item)
    return list
  }
  const cases = []
  for (const size of select('size',sizes,['1366x768','640x400']))
    for (const theme of select('theme',['light','dark']))
      for (const z of select('zoom',['100','125','150','200'],['100']))
        for (const scenario of select('scenario',scenes,['chat','settings','keyboard','reopen'])) {
          const [width,height] = size.split('x').map(Number)
          cases.push({viewport:{width,height},theme,zoom:Number(z),scenario,
            reduced:args.includes('--reduced'),status:'not-run',findings:[],screenshot:null})
        }
  return cases
}

export function verdict(findings, screenshot) {
  if (!screenshot || findings.some(f => f.severity === 'blocked')) return 'blocked'
  return findings.some(f => f.severity === 'error') ? 'failed' : 'passed'
}

export function contrast(a,b) {
  const luminance = rgb => rgb.reduce((sum,c,i) => {
    const v = c/255
    return sum + [0.2126,0.7152,0.0722][i]*(v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4)
  },0)+0.05
  const ratio = luminance(a)/luminance(b)
  return Math.max(ratio,1/ratio)
}

export function overlap(a,b) {
  return Math.min(a.right,b.right)-Math.max(a.left,b.left)>2 &&
    Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>2
}

// Läuft vor den Modulen der Anwendung im isolierten Browser.
function setup(mockIPC,mockWindows,emit) {
  const {theme,scenario} = JSON.parse(location.hash.slice(1) && decodeURIComponent(location.hash.slice(1)))
  localStorage.clear()
  localStorage.setItem('codlero.theme',theme)
  document.documentElement.dataset.theme = theme
  const projectPath = 'C:/QA/Demo'
  localStorage.setItem('codlero.project',projectPath)
  const file = scenario==='filename' ? 'Projektübersicht-'.repeat(10)+'Ende.ts' : 'demo.ts'
  window.qa = {projectPath,file,emit,errors:[]}
  addEventListener('error',e=>qa.errors.push(e.message))
  addEventListener('unhandledrejection',e=>qa.errors.push(String(e.reason)))
  mockWindows('main')
  mockIPC((cmd,args)=>{
    switch(cmd) {
      case 'inspect_project': return {path:projectPath,name:'Demo'}
      case 'lsp_detect': return {}
      case 'list_chats': case 'list_models': return []
      case 'has_api_key': qa.ready=true; return false
      case 'list_dir': return scenario==='empty'?[]:[{path:file,name:file,isDir:false}]
      case 'read_file': return {text:'export const demo = 1;',size:22,revision:'1',reason:null}
      case 'git_overview': return {isRepo:false,changes:[],log:[]}
      case 'repo_state': return {isRepo:false,changes:[]}
      case 'send_message':
        if (scenario==='error') throw Error('QA-Verbindung unterbrochen')
        qa.agent=args.request.chatId+':lead'
        return null
      default: return null
    }
  },{shouldMockEvents:true})
}

async function prepare(scene) {
  const $ = s=>document.querySelector(s)
  const visible = s=>!!$(s)?.getClientRects().length
  const wait = ms=>new Promise(r=>setTimeout(r,ms))
  const until = async (fn,label) => {
    for(let i=0;i<120;i++) { if(fn()) return; await wait(50) }
    throw Error('Offen: '+label)
  }
  const click = s=>{
    if (!$(s) || $(s).disabled) throw Error('Schalter fehlt oder deaktiviert: '+s)
    qa.steps.push(s)
    $(s).click()
  }
  qa.steps=['Demo öffnen']
  await until(()=>qa.ready && $('.composer textarea'),'Initialisierung')
  if (visible('#key-panel')) click('#key-button')
  if (['editor','split','reopen'].includes(scene)) {
    qa.steps.push('demo.ts öffnen')
    dispatchEvent(new CustomEvent('codlero:open-file',{detail:{projectPath:qa.projectPath,path:qa.file}}))
    await until(()=>visible('.monaco-editor'),'Monaco')
    if (scene==='editor' && visible('#ide-chats')) click('#ide-focus-chats')
    if (scene!=='editor' && !visible('#ide-chats')) click('#ide-focus-chats')
    if (scene==='reopen') {
      await wait(200)
      qa.before=$('#ide-editor').getBoundingClientRect().width
      click('#ide-focus-editor')
      await wait(200)
      qa.collapsed=!visible('#ide-editor')
      click('#ide-focus-editor')
    }
  }
  if (scene==='chat' && visible('#ide-editor')) click('#ide-focus-editor')
  if (['explorer','filename','empty'].includes(scene)) {
    if (!visible('#files-panel')) click('#files-button')
    await until(()=>visible('#files-panel') && (scene==='empty' ?
      $('#files-panel').innerText.trim() : $('#files-panel').textContent.includes(qa.file)),'Dateibaum')
  }
  if (scene==='parallel') {
    click('#split-button')
    await until(()=>document.querySelectorAll('#panes > .pane').length>1,'zweiter Chat')
  }
  if (['terminal','problems'].includes(scene)) {
    if (!visible('#terminal-panel')) click('#terminal-button')
    await until(()=>visible('#terminal-panel .xterm'),'Terminal')
    if (scene==='problems') {
      click('#ide-problems-button')
      await until(()=>visible('#ide-problems'),'Probleme')
    }
  }
  if (['settings','accounts','dialog'].includes(scene)) {
    click('#key-button')
    await until(()=>visible('#key-panel'),'Kontenpanel')
    const required = scene==='accounts' ? ['settings-cursor','settings-codex','settings-project'] :
      scene==='dialog'?['ui-dialog']:[]
    for(const id of required) if(!visible('[data-testid="'+id+'"]')) throw Error('Offen: '+id)
  }
  if (scene==='keyboard') { await wait(100); $('#key-button').focus() }
  if (scene==='notification') {
    qa.steps.push('Simuliertes codexLogout-Ereignis')
    await qa.emit('agent-event',{type:'codexLogout',ok:true,message:'Von ChatGPT abgemeldet.'})
    await wait(160)
    if (!visible('[data-testid="ui-notification"]')) throw Error('Offen: ui-notification')
  }
  if (['message','running','approval','error'].includes(scene)) {
    const input=$('.composer textarea')
    input.value=scene==='message'?'Lange Nachricht '.repeat(80):'QA-Test'
    input.dispatchEvent(new Event('input',{bubbles:true}))
    click('.composer-send')
    if (scene==='error') {
      await until(()=>document.body.innerText.includes('QA-Verbindung'),'Fehlermeldung')
    } else {
      await until(()=>qa.agent && visible('.composer-cancel'),'laufender Agent')
      const approval=scene==='approval'
      await qa.emit('agent-event',{agent:qa.agent,...(approval ?
        {type:'approval',requestId:'qa',request:{kind:'write',path:qa.file,diff:'-alt\n+neu'}} :
        {type:'text',text:'Antwort '.repeat(60)+'\n\n```ts\nconst demo = "'+'a'.repeat(240)+'"\n```'})})
      await until(()=>visible(approval?'.approval-card .approval-code':'.message.agent pre'),'Diff oder Code')
    }
  }
  await document.fonts.ready
  await wait(220)
  return qa.steps
}

// Messung ohne Änderungen am Layout. Unklare Befunde bleiben Sichtprüfungen.
function measure(test,contrast,overlap) {
  const root=document.documentElement
  const $=s=>document.querySelector(s)
  const visible=s=>!!$(s)?.getClientRects().length
  const findings=[]
  const add=(component,observed,expected,severity='review')=>{
    findings.push({component,severity,observed,expected,steps:qa.steps})
  }
  const actual={width:innerWidth,height:innerHeight,dpr:devicePixelRatio,
    scale:test.viewport.width/innerWidth,theme:root.dataset.theme,
    reduced:matchMedia('(prefers-reduced-motion: reduce)').matches}
  if (actual.theme!==test.theme || actual.reduced!==test.reduced ||
      Math.abs(innerWidth-test.viewport.width*100/test.zoom)>1 ||
      Math.abs(innerHeight-test.viewport.height*100/test.zoom)>1)
    add('Emulation',JSON.stringify(actual),'Vorgaben des Prüffalls','blocked')
  if (root.scrollWidth>innerWidth+1)
    add('Dokument',root.scrollWidth+'px','maximal '+innerWidth+'px','error')
  const scene=test.scenario
  if (scene==='reopen' && (!qa.collapsed || Math.abs($('#ide-editor').getBoundingClientRect().width-qa.before)>2))
    add('#ide-editor','Einklappen oder Breite nach Wiederöffnung abweichend','wieder '+qa.before+'px','error')
  if (['chat','editor','split','reopen'].includes(scene)) {
    if (visible('#ide-editor')!==(scene!=='chat') || visible('#ide-chats')!==(scene!=='editor'))
      add('#ide-stage','Editor/Chat '+visible('#ide-editor')+'/'+visible('#ide-chats'),scene,'error')
  }
  if (['accounts','settings','keyboard'].includes(scene)) {
    for(const id of ['key-panel','codex-login','codex-logout','codex-status','key-input','project-button','project-name'])
      if(!$('#'+id)) add('#'+id,'fehlt','vorhanden','blocked')
    if(!visible('#key-input')) add('#key-input','nicht sichtbar','erreichbares Eingabefeld','error')
  }
  for(const error of qa.errors) add('Browser',error,'keine Laufzeitfehler','blocked')
  const tokens={}
  for(const name of ('surface-raised surface-subtle success focus-ring radius-sm radius-md radius-lg space-1 space-2 space-3 space-4 space-5 space-6 font-xs font-sm font-ui font-md font-lg control-height toolbar-height transition-fast').split(' '))
    tokens[name]=getComputedStyle(root).getPropertyValue('--'+name).trim()
  const missing=Object.keys(tokens).filter(k=>!tokens[k])
  if(missing.length) add('Designsystem',missing.join(', '),'Tokens definiert')
  for (const e of document.querySelectorAll('#panes,.agents,.workspace,.approvals,.composer,#ide-stage,#key-panel,.topbar')) {
    if (e.clientWidth && e.scrollWidth>e.clientWidth+2)
      add(e.id?'#'+e.id:'.'+e.classList[0],e.scrollWidth+'px Inhalt bei '+e.clientWidth+'px Breite','kein unerwarteter horizontaler Überlauf')
  }
  for(const pane of document.querySelectorAll('#panes > .pane')) {
    if(!pane.getClientRects().length) continue
    const input=pane.querySelector('.composer textarea')
    if(!input?.getClientRects().length || input.clientHeight<12 || input.clientWidth<24)
      add('.composer textarea','Eingabe fehlt oder ist zu klein','sichtbare Eingabefläche')
  }
  const controls=[]
  const label=e=>e.id?'#'+e.id:e.localName+'.'+[...e.classList].join('.')
  const rgb=value=>/^rgb\(/.test(value)?value.match(/\d+/g).map(Number):null
  for(const e of document.querySelectorAll('button,input,textarea,select,header,span,label,p,h2,.message,.composer-bar,.topbar,svg.icon')) {
    if(!e.getClientRects().length || e.closest('.monaco-editor,.xterm,pre,code,.approval-code,.diff')) continue
    const r=e.getBoundingClientRect(), c=getComputedStyle(e), id=label(e)
    const control=e.matches('button,input,textarea,select')
    const text=[...e.childNodes].some(n=>n.nodeType===3 && n.textContent.trim())
    if (control && text && c.textOverflow!=='ellipsis') {
      const range=document.createRange()
      range.selectNodeContents(e)
      const ink=range.getBoundingClientRect()
      if (ink.left<r.left-1 || ink.right>r.right+1 || ink.top<r.top-1 || ink.bottom>r.bottom+1)
        add(id,'Inhalt '+Math.round(ink.width)+'×'+Math.round(ink.height)+'px ragt aus '+Math.round(r.width)+'×'+Math.round(r.height)+'px','Beschriftung innerhalb der Schaltfläche')
    }
    if(control && !e.disabled) {
      const x=r.left+r.width/2,y=r.top+r.height/2
      if(!e.contains(document.elementFromPoint(x,y))) add(id,'Mitte verdeckt oder außerhalb ('+Math.round(x)+','+Math.round(y)+')','durch Scrollen oder direkt erreichbar')
      for(const [other,box] of controls)
        if(other.parentElement===e.parentElement && overlap(r,box)) add(id,'Überlappt '+label(other),'getrennte Trefferflächen')
      controls.push([e,r])
    }
    if(!e.matches('input,textarea') && e.clientWidth && e.scrollWidth>e.clientWidth+2 &&
       !(c.textOverflow==='ellipsis' && e.closest('[title],[aria-label]')))
      add(id,'Inhalt '+e.scrollWidth+' / '+e.clientWidth+'px','kein Textverlust oder ungewolltes Scrollen')
    if(text && e.clientHeight && e.scrollHeight>e.clientHeight+2 && ['hidden','clip'].includes(c.overflowY))
      add(id,'Höhe '+e.scrollHeight+' / '+e.clientHeight+'px','Text vollständig')
    if(text) {
      if(![11,12,13,14,16].includes(parseFloat(c.fontSize))) add(id,c.fontSize,'Schrift 11/12/13/14/16px')
      const fg=rgb(c.color)
      for(let p=e;fg && p;p=p.parentElement) {
        const style=getComputedStyle(p),bg=rgb(style.backgroundColor)
        if(style.backgroundImage!=='none' || style.opacity!=='1') break
        if(bg) {
          const ratio=contrast(fg,bg)
          if(ratio<4.5) add(id,'Kontrast '+ratio.toFixed(2),'4,5:1 für normalen Text')
          break
        }
        if(style.backgroundColor!=='rgba(0, 0, 0, 0)') break
      }
    }
    if(control || e.matches('.topbar,.composer-bar,header')) {
      if(![0,4,6,10].includes(parseFloat(c.borderRadius))) add(id,c.borderRadius,'Radius 4/6/10px')
      if([c.rowGap,c.columnGap,c.paddingLeft,c.paddingTop].some(v=>parseFloat(v)%4)) add(id,c.gap+' / '+c.padding,'4px-Raster')
      const ms=parseFloat(c.transitionDuration)*1000
      if(test.reduced ? ms>1 || parseFloat(c.animationDuration)>0.001 : ms && Math.abs(ms-140)>25)
        add(id,c.transitionDuration+' / '+c.animationDuration,test.reduced?'reduzierte Bewegung':'ca. 140ms')
    }
    const height=e.matches('.topbar')?38:e.matches('.topbar button')?30:e.matches('svg.icon')?16:0
    if(height && Math.abs(r.height-height)>1) add(id,r.height+'px',height+'px')
  }
  const unique = new Map()
  for (const item of findings) {
    const key=JSON.stringify(item)
    const previous=unique.get(key)
    if(previous) previous.count++
    else unique.set(key,{...item,count:1})
  }
  return {actual,tokens,findings:[...unique.values()]}
}

async function connect(profile) {
  const binary=[process.env.IDE_BROWSER,'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium','/usr/bin/google-chrome'].find(p=>p && existsSync(p))
  if(!binary) throw Error('IDE_BROWSER auf Edge oder Chromium setzen')
  const child=spawn(binary,['--headless=new','--no-first-run','--disable-sync','--disable-background-networking',
    '--disable-extensions','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    '--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{windowsHide:true,stdio:['ignore','ignore','pipe']})
  const closed=once(child,'close').catch(()=>{})
  let socket,call
  async function close() {
    if(call) await Promise.race([call('Browser.close').catch(()=>{}),sleep(500)])
    socket?.close()
    await Promise.race([closed,sleep(1500)])
    if(child.exitCode===null && !child.signalCode) child.kill()
    await closed
  }
  try {
    const port=await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('DevTools Timeout')),15000)
      child.stderr.on('data',data=>{
        const m=/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(String(data))
        if(m){clearTimeout(timer);resolve(m[1])}
      })
      closed.then(()=>{clearTimeout(timer);reject(Error('Browser beendet'))})
    })
    const pages=await (await fetch('http://127.0.0.1:'+port+'/json/list',{signal:AbortSignal.timeout(5000)})).json()
    socket=new WebSocket(pages.find(p=>p.type==='page').webSocketDebuggerUrl)
    await once(socket,'open',{signal:AbortSignal.timeout(5000)})
    const pending=new Map()
    let id=0
    socket.onmessage=({data})=>{
      const msg=JSON.parse(data)
      pending.get(msg.id)?.(msg)
    }
    call=(method,params={})=>new Promise((resolve,reject)=>{
      if(socket.readyState!==1) return reject(Error('Browser getrennt'))
      const key=++id
      const timer=setTimeout(()=>{pending.delete(key);reject(Error('Timeout '+method))},30000)
      pending.set(key,msg=>{
        clearTimeout(timer)
        pending.delete(key)
        if(msg.error) reject(Error(msg.error.message))
        else resolve(msg.result)
      })
      socket.send(JSON.stringify({id:key,method,params}))
    })
    return {call,close}
  } catch(e) { await close(); throw e }
}

async function audit(call,url,test,out,i) {
  const {viewport,theme,scenario,zoom,reduced}=test
  const run=async expression=>{
    const {result,exceptionDetails}=await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true})
    if(exceptionDetails) throw Error(exceptionDetails.exception?.description || exceptionDetails.text)
    return result.value
  }
  let steps=[scenario]
  const problem=(component,observed,expected,severity='blocked')=>
    test.findings.push({component,severity,observed,expected,steps:[...steps]})
  await call('Emulation.setDeviceMetricsOverride',{width:Math.round(viewport.width*100/zoom),
    height:Math.round(viewport.height*100/zoom),deviceScaleFactor:1,mobile:false})
  await call('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:reduced?'reduce':'no-preference'}]})
  await call('Page.navigate',{url:url+'?case='+i+'#'+encodeURIComponent(JSON.stringify({theme,scenario}))})
  for(let n=0;n<300;n++){
    if(await run('location.search==="?case='+i+'" && !!window.qa && document.readyState==="complete"').catch(()=>false)) break
    await sleep(50)
  }
  test.actual=await run('({width:innerWidth,height:innerHeight,dpr:devicePixelRatio,scale:'+viewport.width+'/innerWidth,theme:document.documentElement.dataset.theme})')
  try {
    steps=await run('('+prepare+')('+JSON.stringify(scenario)+')')
    const key=async (key,shift=false)=>{
      steps.push((shift?'Shift+':'')+key)
      for(const type of ['keyDown','keyUp']) await call('Input.dispatchKeyEvent',
        {type,key,code:key,text:key==='Enter' && type==='keyDown'?'\r':'',windowsVirtualKeyCode:{Enter:13,Tab:9,Escape:27}[key],modifiers:shift?8:0})
      await sleep(180)
    }
    const panel='!!document.querySelector("#key-panel")?.getClientRects().length'
    if(scenario==='keyboard') {
      await key('Enter')
      if(!await run(panel)) problem('#key-button','Enter öffnet nicht','Panel offen','error')
      for(const shift of [false,true]) {
        await key('Tab',shift)
        const focus=await run(`(()=>{
          const e=document.activeElement,c=getComputedStyle(e)
          return {id:e.id||e.className,inside:!!e.closest('#key-panel'),visible:e.matches(':focus-visible') &&
            (c.outlineStyle!=='none'||c.boxShadow!=='none')}
        })()`)
        if(!focus.inside || !focus.visible) problem('Fokus',JSON.stringify(focus),'sichtbar im Panel','review')
      }
    }
    const result=await run('('+measure+')('+JSON.stringify(test)+','+contrast+','+overlap+')')
    test.actual=result.actual
    test.tokens=result.tokens
    test.findings.push(...result.findings)
    if(scenario==='keyboard') {
      await key('Escape')
      await sleep(180)
      if(await run(panel+' || document.activeElement.id!=="key-button"'))
        problem('#key-panel','Nach Escape Fokus auf '+await run('document.activeElement.id||document.activeElement.tagName'),
          'Panel zu und Fokus auf #key-button','error')
    }
  } catch(e) {
    steps=await run('window.qa?.steps').catch(()=>null) || steps
    problem(scenario,e.message.split('\n')[0],'Szenario erreichbar')
  }
  const file= [i,viewport.width+'x'+viewport.height,theme,zoom,scenario].join('-')+'.png'
  const {data}=await call('Page.captureScreenshot',{format:'png'})
  await writeFile(join(out,file),Buffer.from(data,'base64'))
  test.screenshot=file
}

async function main() {
  const tests=matrix(process.argv.slice(2))
  const out=await mkdtemp(join(tmpdir(),'codlero-audit-'))
  console.log(out)
  const save=()=>writeFile(join(out,'results.json'),JSON.stringify(tests))
  let browser,server,stop=false
  const interrupt=()=>{stop=true;process.exitCode=130}
  process.on('SIGINT',interrupt)
  process.on('SIGTERM',interrupt)
  try {
    await save()
    const {build,preview}=await import('vite')
    const config={configFile:false,envDir:false,cacheDir:join(out,'cache'),logLevel:'error',
      build:{outDir:join(out,'app')},worker:{format:'es'}}
    await build({...config,
      plugins:[{name:'audit',enforce:'pre',
        transformIndexHtml:{order:'pre',handler(html) {
          return html.replace('<head>',`<head><meta http-equiv="Content-Security-Policy" content="default-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; connect-src 'self'; object-src 'none'; form-action 'none'">
          <script type="module">
          import {mockIPC,mockWindows} from '@tauri-apps/api/mocks'
          import {emit} from '@tauri-apps/api/event'
          (${setup})(mockIPC,mockWindows,emit)
          </script>`)
        }}
      }]})
    server=await preview({...config,preview:{host:'127.0.0.1',port:0,open:false}})
    browser=await connect(join(out,'profile'))
    for(const [i,t] of tests.entries()) {
      if(stop) break
      try { await audit(browser.call,server.resolvedUrls.local[0],t,out,i) }
      catch(e) { t.findings.push({component:'Browser',severity:'blocked',observed:e.message,expected:'Messung',steps:[t.scenario]}) }
      t.status=verdict(t.findings,t.screenshot)
      if(t.status!=='passed') process.exitCode=1
      console.log(i,t.scenario,t.status,t.findings.find(f=>f.severity!=='review')?.observed??'')
      if(i%50===0) await save()
    }
  } catch(e) {
    for(const t of tests.filter(t=>t.status==='not-run')) {
      t.status='blocked'
      t.findings.push({component:'Start',severity:'blocked',observed:e.message,expected:'Browser und Vite bereit',steps:[t.scenario]})
    }
    throw e
  } finally {
    await Promise.allSettled([browser?.close(),server?.close(),save()]).then(results=>{
      for(const r of results) if(r.status==='rejected'){console.error(r.reason);process.exitCode=1}
    })
    for(const dir of ['profile','cache','app']) await rm(join(out,dir),{force:true,recursive:true,maxRetries:10,retryDelay:300})
  }
}
if(import.meta.main) await main()
