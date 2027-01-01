import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const source = (file: string) => readFileSync(new URL("../src/" + file, import.meta.url), "utf8");

test("Werkzeugleisten behalten Fokusrahmen und gemeinsame Maße", () => {
  for (const name of ["terminal", "git-panel", "project-search", "problems"]) {
    const css = source(name + ".css");
    assert.match(css, /:focus-visible/, name);
    assert.match(css, /var\(--control-height, 30px\)/, name);
    assert.doesNotMatch(css, /:root\s*\{/, name);
  }
});

// IDE_BROWSER auf eine lokale Chromium- oder Edge-Programmdatei setzen.
test("Schmale Panels mit IPC-Testdaten bei 200 %", { skip: !process.env.IDE_BROWSER }, async () => {
  const { createServer } = await import("vite");
  const profile = await mkdtemp(join(tmpdir(), "codlero-tools-"));
  const server = await createServer({
    server: { host: "127.0.0.1", port: 0, hmr: false, open: false },
    plugins: [{
      name: "tools-fixture",
      configureServer(server) {
        server.middlewares.use("/tools-test", async (_req, res) => {
          res.setHeader("Content-Type", "text/html");
          res.end(await server.transformIndexHtml("/index.html", `
            <html data-theme="dark"><head><link rel="stylesheet" href="/src/styles.css"></head>
            <body style="zoom:2;display:grid;grid-template-columns:repeat(3,212px);grid-template-rows:460px 190px">
              <div id="git-panel" style="position:static;width:auto;height:auto;min-width:0"></div>
              <div id="search" style="min-height:0"></div><div id="issues" style="min-height:0"></div>
              <div id="terminal-panel" style="position:static;width:318px;height:auto;grid-column:span 3"></div>
              <script type="module">
                import { mockIPC } from "@tauri-apps/api/mocks";
                import { createTerminalPanel } from "/src/terminal";
                import { createGitPanel } from "/src/git-panel";
                import { createProjectSearch } from "/src/project-search";
                import { createProblemsPanel } from "/src/problems";
                const projectPath = "C:/QA", path = "src/" + "LangerName".repeat(6) + ".ts";
                const context = { projectPath: () => projectPath, projectBusy: () => false };
                const $ = selector => document.querySelector(selector);
                mockIPC(cmd => cmd === "git_overview" ? {
                  isRepo:true, branch:"qa", changes:[{path,kind:"Konflikt"}], remote:null, ahead:0, log:[]
                } : null, { shouldMockEvents:true });
                createGitPanel($("#git-panel"),context).refresh();
                createTerminalPanel($("#terminal-panel"),context).refresh();
                createProjectSearch($("#search"),context);
                const problems = createProblemsPanel($("#issues"),context);
                const items = ["warning","info","error"].map(severity => ({
                  severity,line:21,column:7,message:"Unbekannter Bezeichner in der Funktion"
                }));
                window.dispatchEvent(new CustomEvent("codlero:diagnostics",{detail:{projectPath,path,items}}));
                problems.refresh();
                for(let i=0;i<5;i++) $(".term-head > .term-button").click();
                await new Promise(resolve => setTimeout(resolve,300));
                const boxes = [".git-body",".term-head",".project-search",".problem-list"];
                document.title = JSON.stringify({
                  overflow:boxes.filter(s => $(s).scrollWidth > $(s).clientWidth + 1),
                  icons:document.querySelectorAll(".problem-item svg").length,
                  compact:$(".problem-item").offsetHeight < 100,
                  status:$(".git-kind").textContent,
                  active:document.querySelectorAll(".term-active").length,
                  tabs:document.querySelectorAll(".term-tab").length
                });
              </script>
            </body></html>`));
        });
      }
    }]
  });
  try {
    await server.listen();
    const { stdout } = await promisify(execFile)(process.env.IDE_BROWSER!, [
      "--headless=new", "--no-first-run", "--disable-background-networking",
      "--user-data-dir=" + profile, "--window-size=1380,1410", "--virtual-time-budget=5000",
      "--dump-dom", server.resolvedUrls!.local[0] + "tools-test"
    ], { windowsHide:true, timeout:30000, maxBuffer:5000000 });
    const report = stdout.match(/<title>(.*?)<\/title>/)?.[1];
    assert.ok(report, "Browser hat keine Messung geliefert");
    assert.deepEqual(JSON.parse(report), {
      overflow:[], icons:3, compact:true, status:"Konflikt", active:1, tabs:6
    });
  } finally {
    await server.close();
    await rm(profile, { recursive:true, force:true, maxRetries:10, retryDelay:300 });
  }
});
