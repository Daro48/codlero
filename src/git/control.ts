import { invoke } from "@tauri-apps/api/core";

export type Row = { code: string; path: string; old: string };
export type Change = { kind: "created" | "modified" | "deleted" | "renamed"; path: string; oldPath?: string };
export type Mutation =
  | { op: "stage" | "unstage" | "resolve"; path: string; text?: string }
  | { op: "create" | "switch"; name: string }
  | { op: "commit"; text: string }
  | { op: "apply" | "reverse"; path: string; offset: number };
type Preview = {
  token: string;
  diff?: string;
  oid?: string;
  target?: string;
  changes?: Change[];
  sides?: (string | null)[];
  work?: string;
};
type Read =
  | { op: "status" | "branches" }
  | { op: "history"; offset: number }
  | { op: "index" | "work" | "blame"; path: string };
type Request = Read | (Mutation & { confirmed?: string });
type Response<R extends Request> =
  R extends { confirmed: string } ? null :
  R extends Mutation ? Preview :
  R extends { op: "status" } ? { rows: Row[]; head: string[]; root: string } :
  R extends { op: "index" | "work" } ? { diff: string } : string;

export function control<R extends Request>(projectPath: string, request: R) {
  return invoke<Response<R>>("git_control", { projectPath, request });
}
