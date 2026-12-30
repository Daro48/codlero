import { spawn, execFile } from "node:child_process";
import { readdirSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";

function executable() {
  if (process.platform !== "win32") return "codex";
  const dir = join(homedir(), ".vscode", "extensions");
  if (existsSync(dir)) {
    const arch = process.arch === "arm64" ? "windows-aarch64" : "windows-x86_64";
    const versions = readdirSync(dir).filter(n => n.startsWith("openai.chatgpt-"))
      .sort((a,b) => b.localeCompare(a, "en", { numeric: true }));
    for (const name of versions) {
      const file = join(dir, name, "bin", arch, "codex.exe");
      if (existsSync(file)) return file;
    }
  }
  return "codex.exe";
}

function options() {
  const env = { ...process.env };
  delete env.OPENAI_API_KEY;
  delete env.CODEX_API_KEY;
  return { env, windowsHide: true, cwd: homedir() };
}

const missing = "Codex fehlt. Installiere die OpenAI-Codex-Erweiterung in VS Code oder die Codex CLI.";
export async function logoutChatGPT(emit) {
  try {
    const cli = args => promisify(execFile)(executable(), args, { ...options(), timeout: 15000 });
    const { stdout, stderr } = await cli(["login", "status"]).catch(err => {
      if (/Not logged in/i.test(err.stderr + err.stdout)) return { stdout: "", stderr: "" };
      throw err;
    });
    if (/^Logged in using ChatGPT\s*$/im.test(stdout + stderr)) {
      await cli(["logout"]);
      emit({ type: "codexLogout", ok: true, message: "Von ChatGPT abgemeldet." });
    } else {
      emit({ type: "codexLogout", ok: true, message: "Kein ChatGPT-Konto angemeldet." });
    }
  } catch (err) {
    emit({ type: "codexLogout", ok: false, message: err.code === "ENOENT" ? missing : "Abmeldung fehlgeschlagen." });
  }
}

export async function loginChatGPT(emit) {
  try {
    const cli = args => promisify(execFile)(executable(), args, { ...options(), timeout: 180000 });
    const signedIn = async () => {
      const { stdout, stderr } = await cli(["login", "status"]).catch(err => {
        if (err.code === "ENOENT") throw err;
        return { stdout: "", stderr: "" };
      });
      return /^Logged in using ChatGPT\s*$/im.test(stdout + stderr);
    };
    if (!await signedIn()) {
      await cli(["login"]);
      if (!await signedIn()) throw new Error();
    }
    emit({ type: "codexLogin", ok: true, message: "Angemeldet. Wähle im Chat das Modell ChatGPT (Codex)." });
  } catch (err) {
    emit({ type: "codexLogin", ok: false, message: err.code === "ENOENT" ? missing :
      "Anmeldung nicht abgeschlossen. Bitte erneut versuchen." });
  }
}

// Ein lokaler App Server pro Auftrag. Nur der Thread bleibt über mehrere Nachrichten bestehen.
export function runCodex(command, emit, approve, signal, tools = {}) {
  const dynamicTools = Object.entries(tools).map(([name, { description, inputSchema }]) =>
    ({ type: "function", name, description, inputSchema, deferLoading: false }));
  const { agent, cwd, resumeId, images, text, readOnly } = command;
  return new Promise(resolve => {
    const child = spawn(executable(), ["app-server", "--forced-login-method", "chatgpt"], {
      ...options(), stdio: ["pipe", "pipe", "ignore"],
    });
    let ended = false;
    const changes = new Map();
    const streamed = new Set();
    const send = msg => { if (!ended) child.stdin.write(JSON.stringify(msg) + "\n"); };
    function finish(event) {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      child.stdin.end();
      const kill = setTimeout(() => child.kill(), 2000);
      kill.unref();
      child.once("close", () => clearTimeout(kill));
      resolve({ agent, ...event });
    }
    const fail = (message, kind = "codex") => finish({ type: "error", kind, message });
    const cancel = () => {
      child.kill();
      finish({ type: "done", status: "cancelled" });
    };
    const timer = setTimeout(() => fail("Codex antwortet beim Start nicht."), 60000);
    child.on("error", err => fail(err.code === "ENOENT" ? missing : err.message));
    child.stdin.on("error", () => fail("Verbindung zu Codex unterbrochen."));
    child.on("close", () => fail("Codex wurde beendet. Bitte prüfe die Installation und die Anmeldung."));
    if (signal.aborted) return cancel();
    signal.addEventListener("abort", cancel, { once: true });

    async function receive({ id, method, params: p, result, error }) {
      if (ended) return;
      if (error) return fail(error.message);
      if (method && id != null) {
        if (method === "item/tool/call") {
          const tool = !p.namespace && Object.hasOwn(tools, p.tool) && tools[p.tool];
          const reply = (success, text) => send({ id, result: {
            success, contentItems: [{ type: "inputText", text }],
          } });
          if (!tool) return reply(false, "Teamwerkzeug nicht verfügbar.");
          emit({ type: "tool", agent, callId: p.callId, name: p.tool, status: "running" });
          try {
            const answer = await tool.execute(p.arguments ?? {}, { signal });
            if (ended) return;
            emit({ type: "tool", agent, callId: p.callId, name: p.tool, status: "completed" });
            return reply(true, answer);
          } catch (err) {
            if (ended) return;
            emit({ type: "tool", agent, callId: p.callId, name: p.tool, status: "failed" });
            return reply(false, String(err.message ?? err));
          }
        }
        let request;
        if (!readOnly && method === "item/commandExecution/requestApproval" && p.command) {
          request = { kind: "shell", command: p.command, workingDirectory: p.cwd, reason: p.reason };
        } else if (!readOnly && method === "item/fileChange/requestApproval" && changes.get(p.itemId)?.length) {
          const files = changes.get(p.itemId);
          request = { kind: "write", path: files.map(f => f.path).join(", "),
            diff: files.map(f => "  " + f.path + " (" + JSON.stringify(f.kind) + ")\n" + f.diff).join("\n"),
            reason: p.reason };
        } else if (!method.endsWith("/requestApproval")) {
          return send({ id, error: { code: -32601, message: "Nicht unterstützt" } });
        }
        const decision = request && await approve(agent, request, signal);
        return send({ id, result: { decision: decision?.kind === "approved" ? "accept" : "decline" } });
      }
      if (id === 1) {
        send({ method: "initialized" });
        return send({ method: "account/read", id: 2, params: { refreshToken: false } });
      }
      if (id === 2) {
        if (result.account?.type !== "chatgpt") return fail("Bitte unter KI-Konten mit ChatGPT anmelden.", "codexAuth");
        const threadId = resumeId?.startsWith("codex:") ? resumeId.slice(6) : undefined;
        return send({ method: threadId ? "thread/resume" : "thread/start", id: 3,
          params: { threadId, cwd, dynamicTools: threadId ? undefined : dynamicTools, modelProvider: "openai", sandbox: "read-only",
            approvalPolicy: readOnly ? "never" : "on-request" } });
      }
      if (id === 3) {
        const threadId = result.thread.id;
        if (!command.once) emit({ type: "session", agent, sessionId: "codex:" + threadId });
        const input = [{ type: "text", text }, ...(images ?? []).map(i =>
          ({ type: "image", url: "data:" + i.mimeType + ";base64," + i.data }))];
        return send({ method: "turn/start", id: 4, params: { threadId, input } });
      }
      if (id === 4) clearTimeout(timer);
      if (method === "item/agentMessage/delta") {
        streamed.add(p.itemId);
        emit({ type: "text", agent, text: p.delta });
      }
      if (method === "item/started" || method === "item/completed") {
        const item = p.item;
        const done = method === "item/completed";
        if (item.type === "fileChange") changes.set(item.id, item.changes);
        if (item.type === "agentMessage" && done && !streamed.has(item.id)) {
          emit({ type: "text", agent, text: item.text });
        }
        if (["commandExecution", "fileChange", "webSearch"].includes(item.type)) {
          emit({ type: "tool", agent, callId: item.id, name: item.command || item.type,
            status: done ? (item.status === "failed" ? "failed" : "completed") : "running" });
        }
      }
      if (method === "turn/completed") {
        if (p.turn.status === "failed") return fail(p.turn.error?.message || "Codex-Anfrage fehlgeschlagen.");
        finish({ type: "done", status: p.turn.status === "completed" ? "finished" : "cancelled" });
      }
    }
    createInterface({ input: child.stdout }).on("line", line => {
      try { receive(JSON.parse(line)).catch(err => fail(err.message)); }
      catch { fail("Ungültige Antwort von Codex."); }
    });
    send({ id: 1, method: "initialize", params: { capabilities: { experimentalApi: true }, clientInfo: { name: "codlero", version: "0.1.0" } } });
  });
}
