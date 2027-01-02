import type { ApprovalRequest } from "./approvals.ts";

export type Model = { id: string; name: string; params: { id: string; value: string }[] };

/** `id` ist "a1", "a2", … und bleibt im Verlauf gültig, auch wenn der Agent entfernt wird. */
export type Agent = { id: string; model: Model };

export type Task = { agent: string; title: string; instructions: string };

/** Verweis auf ein gespeichertes Bild. Die Bilddaten liegen in einer eigenen Datei neben dem Chat. */
export type ImageRef = { id: string; mimeType: string };

export type PlanEntry = {
  kind: "plan";
  id: string;
  goal: string;
  report?: string;
  /** Bilder zum Ziel, die beim Start jeder Agent bekommt. */
  images?: ImageRef[];
  tasks: Task[];
  status: "open" | "running" | "done" | "interrupted" | "discarded";
};

export type ToolCall = { callId: string; name: string; status: string };

export type LeadMode = "ask" | "solo" | "planning";

export type Entry =
  | { kind: "user"; text: string; images?: ImageRef[]; mode?: LeadMode; sources?: string[]; used?: string[] }
  | { kind: "text"; agent: string; text: string }
  | { kind: "tools"; agent: string; calls: ToolCall[] }
  | { kind: "note"; text: string; error?: boolean }
  | PlanEntry;

export type Chat = {
  id: string;
  title: string;
  projectPath: string;
  projectName: string;
  updatedAt: number;
  agents: Agent[];
  entries: Entry[];
  /** Kennung beim SDK, um die Unterhaltung nach einem Neustart fortzusetzen. */
  leadSession: string | null;
  sessionScope?: string;
  sessionThrough?: number;
  contextOptions?: Partial<Record<LeadMode, string[]>>;
  /** Ergebnisse der letzten Teamrunde, die der Koordinator noch nicht kennt. */
  leadContext: string;
};

export type ChatSummary = Pick<Chat, "id" | "title" | "projectName" | "updatedAt">;

export type Outcome = {
  agentId: string;
  status: "merged" | "unchanged" | "conflict" | "kept" | "failed";
  /** Leer, wenn die Arbeit nicht auf ihrem Branch gesichert werden konnte. */
  branch: string;
  files: string[];
  message: string | null;
};

export type AgentEvent =
  | { type: "codexLogin"; ok: boolean; message: string }
  | { type: "codexLogout"; ok: boolean; message: string }
  | { type: "started"; agent: string }
  | { type: "session"; agent: string; sessionId: string }
  | { type: "text"; agent: string; text: string }
  | { type: "tool"; agent: string; callId: string; name: string; status: string }
  | { type: "note"; agent: string; text: string }
  | { type: "approval"; agent: string; requestId: string; request: ApprovalRequest }
  | { type: "withdrawn"; agent: string; requestId: string }
  /** Der Agent will die letzten Zeilen aus dem Terminal seines Projekts lesen. */
  | { type: "terminal"; agent: string; requestId: string; lines: number }
  | { type: "done"; agent: string; status: string; message?: string; tokens?: number }
  | { type: "error"; agent: string; kind: string; message: string }
  | { type: "exited" };
