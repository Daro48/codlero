export function validPath(path: unknown): path is string {
  return typeof path === "string" && !/[\\:\0]/.test(path)
    && path.split("/").every(part => !!part && part !== "." && part !== "..");
}

export function movedPath(path: string, from: string, to: string) {
  return path === from || path.startsWith(from + "/") ? to + path.slice(from.length) : path;
}

export class Tabs {
  paths: string[] = [];
  pinned = new Set<string>();
  closed: {path:string; index:number; pinned:boolean}[] = [];

  open(path: string, index = this.paths.length, pinned = false) {
    if (!validPath(path) || this.paths.includes(path)) return;
    this.closed = this.closed.filter(item => item.path !== path);
    if (pinned) this.pinned.add(path);
    this.paths.splice(pinned ? Math.min(index, this.pinned.size - 1) : Math.max(index, this.pinned.size), 0, path);
  }

  close(path: string) {
    const index = this.paths.indexOf(path);
    if (index < 0) return;
    this.paths.splice(index, 1);
    this.closed.push({ path, index, pinned: this.pinned.delete(path) });
    if (this.closed.length > 30) this.closed.shift();
  }

  reopen() {
    const item = this.closed.pop();
    if (item) this.open(item.path, item.index, item.pinned);
    return item?.path;
  }

  pin(path: string) {
    if (!this.paths.includes(path)) return;
    this.paths.splice(this.paths.indexOf(path), 1);
    const pinned = !this.pinned.delete(path);
    this.open(path, this.pinned.size, pinned);
  }

  move(path: string, index: number) {
    if (!this.paths.includes(path)) return;
    this.paths.splice(this.paths.indexOf(path), 1);
    const pinned = this.pinned.delete(path);
    this.open(path, Math.max(0, index), pinned);
  }

  title(path: string) {
    const parts = path.split("/");
    for (let n = 1; n < parts.length; n++) {
      const suffix = parts.slice(-n).join("/");
      if (!this.paths.some(p => p !== path && (p === suffix || p.endsWith("/" + suffix)))) return suffix;
    }
    return path;
  }
}
