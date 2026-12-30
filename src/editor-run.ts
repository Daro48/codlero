import { validPath } from "./editor-tabs.ts";
import type { DocumentBuffer } from "./editor-documents.ts";

export type RunFile = Readonly<{ projectPath:string; path:string; language:"python"|"javascript" }>;

declare global {
  interface WindowEventMap {
    "codlero:run-file": CustomEvent<RunFile>;
  }
}

export function languageFor(path:string):RunFile["language"] | undefined {
  if (!validPath(path) || /[\r\n]/.test(path)) return;
  const match = /.+\.(py|[mc]?js)$/i.exec(path.split("/").pop()!);
  if (match) return match[1].toLowerCase() === "py" ? "python" : "javascript";
}

// Only the original event can authorize one session, even if its detail is copied.
const tickets = new WeakMap<CustomEvent<RunFile>,string>();

export async function prepareRun(projectPath:string, doc:DocumentBuffer, current:()=>boolean) {
  const {path,text} = doc;
  const language = languageFor(path);
  if (!language || !projectPath || !current() || doc.conflict) return;
  await doc.save();
  await doc.idle();
  const revision = doc.savedRevision;
  if (!revision || !current() || doc.path !== path || doc.text !== text) return;
  const event = new CustomEvent<RunFile>("codlero:run-file", {
    detail:Object.freeze({projectPath,path,language})
  });
  tickets.set(event,revision);
  return event;
}

export function takeRevision(event:CustomEvent<RunFile>) {
  const revision = tickets.get(event);
  tickets.delete(event);
  return revision;
}
