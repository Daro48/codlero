/// <reference types="vite/client" />
import { createTsProject } from "./ts-project.ts";
import type { ProjectRequest, ProjectReply } from "./ts-protocol.ts";
import * as framework from "./framework-support.ts";

const raw = import.meta.glob<string>("../node_modules/typescript/lib/lib*.d.ts", {
  eager: true, query: "?raw", import: "default",
});
const libraries = Object.fromEntries(Object.entries(raw).map(([path, text]) =>
  [path.slice(path.lastIndexOf("/") + 1), text]));
const projects = new Map<string, ReturnType<typeof createTsProject>>();

self.onmessage = ({ data }: MessageEvent<ProjectRequest>) => {
  const { id, projectId, method, params } = data;
  const reply: ProjectReply = { id, projectId };
  try {
    let project = projects.get(projectId);
    if (method === "initialize" && !project) {
      project = createTsProject(framework, libraries);
      projects.set(projectId, project);
    }
    if (!project && method !== "dispose") throw new Error("Unknown project " + projectId);
    reply.result = project?.request(method, params);
    if (method === "dispose") projects.delete(projectId);
    self.postMessage(reply);
  } catch (error) {
    self.postMessage({ id, projectId, error: String(error) } satisfies ProjectReply);
  }
};
