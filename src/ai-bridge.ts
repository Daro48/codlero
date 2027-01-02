import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { EditorAIRequest, EditorAIResult } from "./editor-ai.ts";

type Model = { id: string, params: Record<string, unknown> | Array<{ id: string, value: string }> };
type Context = {
  sources: Array<{
    path: string, startLine: number, endLine: number, text: string, score: number,
    reason: string, kind: "file" | "symbol" | "reference" | "dependency"
  }>,
  truncated: boolean
};
type Reply<T> = { type: string, agent?: string, result?: T, error?: string };

function request<T>(root: string, model: Model | null, input: unknown, signal: AbortSignal): Promise<T> {
  const id = crypto.randomUUID().replaceAll("-", "");
  const agent = "ai-" + id;
  return new Promise((resolve, reject) => {
    let stop: (() => void) | undefined;
    let sent: Promise<void> | undefined;
    let done = false;
    function finish(error?: unknown, result?: T, cancel = false) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      stop?.();
      // Abbruch erst nach dem Versand, damit er den Auftrag nicht überholt.
      if (cancel && sent) void sent.then(() => invoke("cancel_agent", { agent })).catch(() => {});
      if (error !== undefined || result === undefined) reject(error ?? new Error("Antwort fehlt"));
      else resolve(result);
    }
    const abort = () => finish(signal.reason, undefined, true);
    const timer = setTimeout(() => finish(new Error("Zeitlimit überschritten"), undefined, true), !model ? 16000 : (input as EditorAIRequest).kind === "complete" ? 14000 : 65000);
    if (signal.aborted) return abort();
    signal.addEventListener("abort", abort, { once: true });
    void listen<Reply<T>>("agent-event", ({ payload }) => {
      if (payload.type === "exited") finish(new Error("Hilfsprozess beendet"));
      if (payload.type === "aiResult" && payload.agent === agent) {
        finish(payload.error ? new Error(payload.error) : undefined, payload.result);
      }
    }).then(unlisten => {
      if (done) return unlisten();
      stop = unlisten;
      sent = invoke<void>("ai_request", { root, id, model, input });
      return sent;
    }).catch(error => finish(error));
  });
}

export function requestProjectContext(root: string, input: {
  query: string, activePath?: string, paths?: string[], maxChars: number, maxFiles: number
}, signal: AbortSignal): Promise<Context> {
  return request(root, null, input, signal);
}

export function requestEditorAI(root: string, model: Model, input: EditorAIRequest,
  signal: AbortSignal): Promise<EditorAIResult> {
  if (input.kind === "complete") {
    const { kind, path, language, version, prefix, suffix, range } = input;
    return request(root, model, { kind, path, language, version, range,
      prefix: prefix.slice(-4000), suffix: suffix.slice(0, 1200) }, signal);
  }
  return request(root, model, input, signal);
}
