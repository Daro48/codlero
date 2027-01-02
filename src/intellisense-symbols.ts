import type { editor } from "monaco-editor";
import type { IntelliSenseClient } from "./intellisense.ts";

export function localPath(root: string, path: string) {
  const base = root.replaceAll("\\", "/").replace(/\/+$/, "");
  const win = /^[a-z]:\//i.test(path);
  return !!root && (win || path.startsWith("/")) &&
    !/[\\\x00-\x1f:]/.test(path.slice(win ? 2 : 0)) &&
    !path.split("/").some(part => part === "." || part === "..") &&
    (win ? path.toLowerCase().startsWith(base.toLowerCase() + "/") : path.startsWith(base + "/"));
}

interface SymbolHit {
  fileName: string;
  textSpan: { start: number };
  name: string;
  kind: string;
}

export function picker(client: IntelliSenseClient, view: editor.ICodeEditor,
    rename?: { name: string; submit(value: string): Promise<boolean> }) {
  const root = client.projectPath();
  const model = view.getModel()!;
  const version = model.getVersionId();
  const dialog = document.createElement("dialog");
  const input = document.createElement("input");
  const list = document.createElement("div");
  const status = document.createElement("div");
  const style = getComputedStyle(view.getDomNode()!);
  dialog.style.cssText = "width:min(560px,85vw);margin:10vh auto auto;padding:12px;border:1px solid #8888;border-radius:8px;box-shadow:0 10px 40px #0004;font:14px system-ui";
  dialog.style.background = style.getPropertyValue("--vscode-editor-background") || "Canvas";
  dialog.style.color = style.getPropertyValue("--vscode-editor-foreground") || "CanvasText";
  input.style.cssText = "box-sizing:border-box;width:100%;padding:8px;background:transparent;color:inherit;border:1px solid #888";
  input.placeholder = rename ? "Neuer Symbolname" : "Projektsymbole filtern";
  input.setAttribute("aria-label", input.placeholder);
  input.value = rename?.name ?? "";
  list.style.cssText = "max-height:50vh;overflow:auto";
  status.setAttribute("role", "status");
  dialog.append(input, status, list);
  document.body.append(dialog);
  let index = 0, generation = 0, timer = 0;
  let hits: SymbolHit[] = [];
  const subscriptions = [view.onDidDispose(close), view.onDidChangeModel(close), model.onDidChangeContent(close)];
  function close() {
    generation++;
    clearTimeout(timer);
    subscriptions.splice(0).forEach(s => s.dispose());
    if (!dialog.isConnected) return;
    dialog.close();
    dialog.remove();
    if (view.getModel() === model && view.getDomNode()?.isConnected) view.focus();
  }
  function select(next: number) {
    if (!hits.length) return;
    list.children[index]?.removeAttribute("aria-current");
    (list.children[index] as HTMLElement).style.background = "";
    index = (next + hits.length) % hits.length;
    const row = list.children[index] as HTMLElement;
    row.style.background = "#408cff44";
    row.setAttribute("aria-current", "true");
    row.scrollIntoView({ block: "nearest" });
  }
  async function accept() {
    if (input.disabled || root !== client.projectPath() || model.getVersionId() !== version) return;
    try {
      if (rename) {
        const name = input.value.trim();
        if (!name || name === rename.name) return close();
        input.disabled = true;
        if (await rename.submit(name)) return close();
        status.textContent = "Umbenennung nicht möglich. Bitte Dateistand prüfen.";
      } else if (hits[index]) {
        const hit = hits[index];
        close();
        await client.openFile(hit.fileName, hit.textSpan.start);
      }
    } catch { status.textContent = "Aktion fehlgeschlagen."; }
    finally { input.disabled = false; }
  }
  function search() {
    const id = ++generation;
    hits = [];
    index = 0;
    list.replaceChildren();
    clearTimeout(timer);
    status.textContent = "Suche …";
    timer = window.setTimeout(async () => {
      try {
        const result = await client.request("symbols", { query: input.value, maxResults: 100 }) as SymbolHit[];
        if (generation !== id || root !== client.projectPath()) return;
        hits = (result ?? []).filter(h => localPath(root, h.fileName)).slice(0, 100);
        status.textContent = hits.length ? "" : "Keine Treffer";
        for (const [i, hit] of hits.entries()) {
          const row = document.createElement("button");
          row.style.cssText = "display:block;width:100%;background:transparent;color:inherit;text-align:left;border:none;padding:7px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:pointer";
          row.textContent = hit.name + " · " + hit.kind + " · " + hit.fileName;
          row.title = hit.fileName;
          row.onclick = () => { select(i); void accept(); };
          list.append(row);
        }
        select(0);
      } catch { if (id === generation) status.textContent = "Suche fehlgeschlagen."; }
    }, 100);
  }
  dialog.oncancel = close;
  dialog.onkeydown = event => {
    event.stopPropagation();
    if (event.key === "Escape") close();
    else if (event.key === "Enter" && event.target === input) void accept();
    else if (event.key === "ArrowDown" || event.key === "ArrowUp") select(index + (event.key === "ArrowDown" ? 1 : -1));
    else return;
    event.preventDefault();
  };
  dialog.showModal();
  input.select();
  if (!rename) { input.oninput = search; search(); }
  return close;
}
