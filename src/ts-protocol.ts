/** Absolute slash paths, zero-based UTF-16 offsets. */
export type ProjectFile = { path: string; text: string; version: string; open?: boolean };
export type ProjectChange = Omit<ProjectFile, "text"> & { text: string | null; open?: boolean };
export type ProjectDiagnostic = {
  path: string;
  start: number;
  length: number;
  code: number;
  severity: "error" | "warning" | "info";
  message: string;
};
export type ProjectRequest = { id: number; projectId: string; method: string; params: unknown };
export type ProjectReply = { id: number; projectId: string; result?: unknown; error?: string };
