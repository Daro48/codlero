import {createServer} from 'vite';
import {spawn} from 'node:child_process';
import {test} from "node:test";
import assert from "node:assert/strict";


async function verify() {
  await import("/src/styles.css");
  const { renderEntry, make } = await import("/src/view.ts");
  const { createApprovals } = await import("/src/approvals.ts");
  await import("/src/agent-ui.css");
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const chat = { id: "demo", agents: ["a1", "a2"].map(id => ({ id, model: { name: "Testmodell" } })) };
  const left = make("section"), right = make("section");
  document.body.style.cssText = "display:grid;grid-template-columns:1fr 1fr;gap:12px;padding:12px";
  document.body.replaceChildren(left, right);
  const actions = { gitHint: async () => "", images: () => make("img") };
  function add(entry) {
    const node = make("div");
    node.style.marginBottom = "12px";
    left.append(node);
    renderEntry(node, chat, entry, actions);
    return node;
  }
  const answer = { kind:"text", agent:"a1", text:"Analyse\n\n```ts\nconst x = 1;\n```" };
  const message = add(answer);
  const code = message.querySelector("code");
  answer.text += "\n\nWeiter";
  renderEntry(message, chat, answer, actions);
  check(code && code === message.querySelector("code"), "Streaming");
  const attachment = add({kind:"user", text:"Bild", images:[{id:"test",mimeType:"image/png"}]});
  check(attachment.querySelector("img"), "Bildanhang");
  const tools = { kind:"tools", agent:"a2", calls:Array.from({length:32}, (_,i) =>
    ({callId:String(i), name:i%2 ? "send_message" : "edit_file", status:i===1?"failed":"completed"})) };
  const group = add(tools);
  const summary = group.querySelector("summary");
  summary.click();
  summary.focus();
  const selection = getSelection();
  selection.selectAllChildren(group.querySelector("code"));
  tools.calls[2].status = "running";
  renderEntry(group, chat, tools, actions);
  check(group.querySelector("details").open && document.activeElement === summary &&
    selection.toString() === "edit_file" && group.dataset.status === "running", "Aktualisierung");
  add({kind:"note",error:true,text:"Fehler beim Lesen " + "lang/".repeat(90)});
  add({kind:"plan",status:"running",tasks:chat.agents.map(({id}) =>
    ({agent:id,title:"Änderungen prüfen",instructions:"Details"}))});
  const sent = [];
  window.__TAURI_INTERNALS__ = { invoke: async (method, args) => sent.push({method,...args}) };
  const approvals = createApprovals({agentLabel:key=>key.split(":").pop(),changed:()=>{}});
  right.className = "approvals";
  approvals.attach(right, make("textarea"), () => "demo");
  const request = {kind:"write",path:"src/"+"ordner/".repeat(10)+"<img>.ts",
    diff:"- vorher\n+ <img onerror=alert()>\n" + " Kontext\n".repeat(40) + "+ Ende"};
  approvals.add("demo:a1", "same", request);
  approvals.add("demo:a2", "same", {kind:"delete",path:"test.ts"});
  check(!right.querySelector("img") && right.querySelectorAll("article").length===2, "Text oder Zuordnung");
  const card = right.querySelector("article");
  card.querySelector(".approval-nav button:last-child").click();
  check(card.querySelector("pre").scrollTop > 0, "Diff-Navigation");
  card.querySelector(".primary").click();
  check(!sent.length, "Klickschutz");
  window.finishTest = async () => {
    const reject = card.querySelector(".approval-choices button:nth-child(2)");
    reject.click();
    reject.click();
    await new Promise(resolve => setTimeout(resolve, 50));
    check(sent.length===1 && sent[0].answer.decision==="reject" && sent[0].agent==="demo:a1" && sent[0].requestId==="same" &&
      sent[0].method==="answer_agent" && right.querySelector(".approval-agent").textContent==="a2", "Ziel");
    return sent[0].answer;
  };
  return "ready";
}

// Absoluten Chrome-Pfad über CODLERO_TEST_CHROME setzen.
test("Agenten, Streaming und getrennte Freigaben im Browser", {
  skip: !process.env.CODLERO_TEST_CHROME, timeout: 30000
}, async () => {
const server=await createServer({configFile:false,server:{port:0,host:'127.0.0.1'},plugins:[{name:'test',configureServer(s){s.middlewares.use((req,res,next)=>{if(req.url!='/test')return next();res.setHeader('content-type','text/html');res.end('<!doctype html><body></body>')})}}]});
await server.listen();
const chrome=spawn(process.env.CODLERO_TEST_CHROME,['--headless','--disable-gpu','--no-first-run','--disable-background-networking','--user-data-dir='+process.cwd()+'/node_modules/.cache/agent-browser','--remote-debugging-port=0','about:blank'],{windowsHide:true});
try{
const port=await new Promise((r,reject)=>{chrome.once('error',reject);chrome.once('exit',()=>reject(Error('Chrome beendet')));chrome.stderr.on('data',d=>{let m=String(d).match(/127.0.0.1:(\d+)\/devtools/);if(m)r(m[1])});});
const page=(await(await fetch('http://127.0.0.1:'+port+'/json')).json()).find(x=>x.type==='page');
const ws=new WebSocket(page.webSocketDebuggerUrl);
await new Promise(r=>ws.onopen=r);
let id=0;
function send(method,params={}){return new Promise(r=>{ws.onmessage=e=>{let o=JSON.parse(e.data);if(o.id===id)r(o.result)};ws.send(JSON.stringify({method,params,id:++id}))})}
async function run(expression){let o=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(o.exceptionDetails)throw Error(o.exceptionDetails.exception.description);return o.result.value}
const pause=ms=>new Promise(r=>setTimeout(r,ms));
await send('Page.navigate',{url:server.resolvedUrls.local[0]+'test'});for(let i=0;i<100;i++){
if(await run('location.pathname==="/test" && document.readyState==="complete"')) break;
await pause(50);
}
assert.equal(await run('('+verify.toString()+')()'),'ready');
for(const theme of ['light','dark'])for(const zoom of [1,1.3]){
await run('document.documentElement.dataset.theme="'+theme+'";document.body.style.zoom='+zoom);
await pause(120);
assert.equal(await run('[...document.querySelectorAll("section")].every(n=>n.scrollWidth===n.clientWidth)'),true);
}
await pause(600); assert.equal((await run('finishTest()')).decision,'reject');ws.close()
}finally{chrome.kill();await server.close()}
});
