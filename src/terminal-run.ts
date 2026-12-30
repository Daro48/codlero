import { takeRevision, type RunFile } from "./editor-run.ts";

export function consumeRun(event:CustomEvent<RunFile>, projectPath:string) {
  const revision = takeRevision(event);
  if (!revision || event.detail.projectPath !== projectPath) return;
  return {path:event.detail.path,revision};
}

export type TerminalRun = NonNullable<ReturnType<typeof consumeRun>>;
