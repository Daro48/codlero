import { spawnSync } from "node:child_process";
import { renameSync, copyFileSync, existsSync, readFileSync, constants, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";

process.chdir(fileURLToPath(new URL("../", import.meta.url)));
const git = (...args) => spawnSync("git", args, {encoding:"utf8"}).stdout?.trim();
let run = {
  head:git("rev-parse","HEAD"), branch:git("branch","--show-current"),
  started:new Date().toISOString(), node:process.version, platform:process.platform,
  rows:[]
};
const path = "tests/production-e2e/results.json";
const requested = process.argv.slice(2);
const resume = requested.includes("--resume");
const ids = requested.filter(x=>x!=="--resume");
if (ids.some(x=>!/^QA-00[1-7]$/.test(x))) throw Error("QA-001 bis QA-007 angeben");
if (existsSync(path)) {
  const previous = JSON.parse(readFileSync(path,"utf8"));
  if (resume || ids.length) {
    if (!run.head || previous.head!==run.head || previous.node!==run.node || previous.branch!==run.branch)
      throw Error("Prüfstand geändert, vollständigen Lauf starten");
    run = previous;
  }
  copyFileSync(path,path.replace(".json","-"+Date.now()+".json"),constants.COPYFILE_EXCL);
}
delete run.finished;
function persist() {
  writeFileSync(path+".tmp", JSON.stringify(run,null,2)+"\n");
  renameSync(path+".tmp",path);
  const report = spawnSync(process.execPath, ["scripts/production-report.mjs"], {stdio:"inherit"});
  if (report.status !== 0) throw Error("Bericht fehlgeschlagen");
}
persist();
function check(id, scenario, command) {
  if (ids.length ? !ids.includes(id) : resume && run.rows.some(r=>r.id===id)) return;
  console.log(command);
  const [bin,...args] = command.split(" ");
  // Nur feste Befehle. npm.cmd benötigt unter Windows cmd.exe.
  const win = process.platform === "win32" && bin === "npm";
  const result = spawnSync(win ? "cmd.exe" : bin === "node" ? process.execPath : bin,
    win ? ["/d","/s","/c",command] : args, {
      encoding:"utf8", windowsHide:true, timeout: 3600000, maxBuffer:64*1024*1024,
      env:{...process.env,NO_COLOR:"1",CARGO_BUILD_JOBS:"2"}
    });
  const lines = stripVTControlCharacters([result.stdout,result.stderr,result.error].filter(Boolean)
    .join("\n")).split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  const stats = lines.filter(s=>/^[#ℹ] (tests|pass|fail|skipped|cancelled|todo) \d+|^test result:|^OK \d|^Finished |built in /.test(s));
  const skips = lines.filter(s=>/# SKIP|^﹣|^−|^test .* \.\.\. ignored/i.test(s));
  const errors = lines.filter(s=>/error|failed|^✖|^not ok/i.test(s) && !s.includes("0 failed;"));
  const status = result.error?.code === "ENOENT" || lines.some(s=>s.includes("Error: IDE_BROWSER auf")) ?
    "BLOCKED" : result.status === 0 && !result.error ? "PASS" : "FAIL";
  const evidence = status === "PASS" ? skips : [...errors.slice(0,8),...lines.slice(-8)];
  const row = {id,scenario,command,status,stats,skips,evidence,
    exit:result.status,signal:result.signal,at:new Date().toISOString()};
  run.rows = run.rows.filter(r=>r.id!==id);
  run.rows.push(row);
  persist();
  console.log(status,stats.join(" "),evidence.join("\n"));
  if (status !== "PASS") process.exitCode = 1;
  return status;
}
check("QA-005","TypeScript und Vite","npm run build");
check("QA-006","Edge/Chromium, echter TS-Worker, simulierte Tauri-IPC","node tests/production-e2e/browser.mjs");
check("QA-003","Sidecar separat","npm test --prefix sidecar");
check("QA-004","Rust separat","cargo test --manifest-path src-tauri/Cargo.toml");
check("QA-007","Tauri Release ohne Bundle","npm run tauri -- build --no-bundle");
check("QA-002","Node separat","node --test tests/*.test.ts");
check("QA-001","Gesamtlauf","npm test");
if (run.rows.length===7) run.finished = new Date().toISOString();
persist();
