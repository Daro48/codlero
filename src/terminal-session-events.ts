type Kind = "opened" | "focused" | "command" | "output" | "exit" | "closed";
type Extra = { text?: string; command?: string; exitCode?: number | null };
type Detail = Extra & {
  version: 1; kind: Kind; projectPath: string; sessionId: string; runId: string | null;
  seq: number; timestamp: number; cwd: string;
};

export function sessionEvents(projectPath: string, sessionId: string,
  send = (detail: Detail) => { window.dispatchEvent(new CustomEvent("codlero:terminal-event", { detail })); }) {
  const decoder = new TextDecoder();
  let seq = 0, cwd = projectPath, closed = false;
  let runId: string | null = null;
  let state = "text", marker = "", tail = "", pendingCR = false;
  let error: { text: string; runId: string | null } | undefined;

  function emit(kind: Kind, extra: Extra = {}) {
    if (!closed) send({ version: 1, projectPath, sessionId, runId, cwd,
      seq: ++seq, timestamp: Date.now(), kind, ...extra });
  }
  function finish(exitCode: number | null) {
    if (exitCode !== null && exitCode !== 0 && tail) error = { text: tail, runId };
    emit("exit", { exitCode });
    runId = null;
    tail = "";
  }
  function command(command: string) {
    if (runId) finish(null);
    runId = crypto.randomUUID();
    tail = "";
    emit("command", { command });
  }
  function control() {
    const [osc, token, kind, value] = marker.split(";");
    if (osc !== "633" || token !== sessionId || !value) return;
    let decoded: string;
    try {
      decoded = new TextDecoder("utf8", { fatal: true }).decode(Uint8Array.from(atob(value), c => c.charCodeAt(0)));
    } catch { return; }
    if (kind === "C" && decoded.trim()) command(decoded);
    if (kind === "D") {
      if (runId) finish(null);
      cwd = decoded;
    }
  }

  // Keep escape sequences and incomplete UTF-8 bytes across PTY reads.
  function write(bytes?: Uint8Array) {
    if (closed) return;
    let text = "";
    function flush() {
      if (!text) return;
      const previous = tail.slice(-128);
      tail = (tail + text).slice(-8192);
      if (/(?:\berror\b|exception|fehler|traceback|failed|panic:)/i.test(previous + text)) {
        error = { text: tail, runId };
      }
      emit("output", { text });
      text = "";
    }
    for (const c of decoder.decode(bytes, { stream: !!bytes })) {
      if (pendingCR) {
        pendingCR = false;
        text += "\n";
        if (c === "\n") continue;
      }
      if (state === "string" || state === "st") {
        if (c === "\x07" || c === "\x9c" || (state === "st" && c === "\\")) {
          flush();
          control();
          marker = "";
          state = "text";
        } else {
          state = c === "\x1b" ? "st" : "string";
          if (state === "string" && marker.length < 16384) marker += c;
        }
      } else if (c === "\x1b") state = "esc";
      else if (c === "\x9b" || (state === "esc" && c === "[")) state = "csi";
      else if (/[\x90\x98\x9d\x9e\x9f]/.test(c) || (state === "esc" && "]P^_X".includes(c))) {
        state = "string";
        marker = c === "]" || c === "\x9d" ? "" : "-";
      } else if (state === "esc" || state === "intermediate") {
        state = c >= " " && c <= "/" ? "intermediate" : "text";
      } else if (state === "csi") {
        if (c >= "@" && c <= "~") state = "text";
      } else if (c === "\r") pendingCR = true;
      else if (c === "\n" || c === "\t" || !/[\x00-\x1f\x7f-\x9f]/.test(c)) text += c;
    }
    if (!bytes && pendingCR) text += "\n";
    flush();
  }
  return {
    open(file?: string) {
      if (seq || closed) return;
      emit("opened");
      if (file) command(file);
    },
    focus() { if (seq) emit("focused"); },
    write,
    close(code: number | null, natural = false) {
      if (closed) return;
      write();
      if (runId || natural) finish(code);
      if (seq) emit("closed");
      closed = true;
    },
    ask(selection: string) {
      const source = selection ? { text: selection, runId: null } : error;
      if (!source) return false;
      window.dispatchEvent(new CustomEvent("codlero:terminal-ask", {
        detail: { version: 1, projectPath, sessionId, ...source },
      }));
      return true;
    },
  };
}
