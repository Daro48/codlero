export type FileData = {text:string|null; size:number; reason:string|null; revision?:string};
export type StorageIO = {
  read(path:string):Promise<FileData>;
  write(path:string,text:string,expectedRevision:string):Promise<{revision:string}>;
  saved(path:string):void;
};

export function readable(file: FileData) {
  if (file.text === null) throw new Error("Keine lesbare Textdatei (" + (file.reason || file.size + " Bytes") + ")");
  return file.text;
}

function revisionOf(file: {revision?:string}) {
  if (!file.revision?.trim()) throw new Error("Dateiversion fehlt. Bitte erneut laden.");
  return file.revision;
}

export class DocumentBuffer {
  path: string;
  text: string;
  private baseline: string;
  private revision?: string;
  private io: StorageIO;
  private queue = Promise.resolve();
  private generation = 0;
  private request = 0;
  private version = 0;
  private replace: (text:string)=>void;
  issue = "";
  conflict = false;
  busy = 0;

  constructor(path:string, file:FileData, io:StorageIO, replace:(text:string)=>void) {
    this.path = path;
    this.text = this.baseline = readable(file);
    this.revision = file.revision;
    this.io = io;
    this.replace = replace;
    if (!this.revision?.trim()) this.issue = "Dateiversion fehlt. Speichern gesperrt.";
  }

  get dirty() { return this.text !== this.baseline; }
  get savedRevision() {
    return this.dirty || this.busy || this.conflict || this.issue ? undefined : this.revision;
  }

  // External deletion can invalidate a buffer without changing Monaco's version.
  get closeToken() {
    return JSON.stringify([this.generation,this.version,this.dirty,this.conflict,this.issue]);
  }

  get draftRevision() { return this.conflict ? undefined : this.revision; }

  restoreDraft(draft:{path:string;revision:string;text:string}) {
    if (this.busy || this.dirty || this.issue || this.conflict ||
        this.path !== draft.path || this.revision !== draft.revision) return false;
    this.edit(draft.text);
    this.replace(this.text);
    return true;
  }

  edit(text:string) {
    this.text = text;
    this.version++;
  }

  invalidate(message = "") {
    this.generation++;
    this.request++;
    this.issue = message;
    this.conflict = !!message;
    this.revision = undefined;
  }

  private run(task:()=>Promise<void>) {
    const generation = this.generation;
    this.busy++;
    this.queue = this.queue.then(async () => {
      if (generation !== this.generation) return;
      try { await task(); }
      catch (error) {
        if (generation !== this.generation) return;
        this.issue = String(error);
        if (this.issue.includes("REVISION_CONFLICT")) {
          this.conflict = true;
          this.issue = "Die Datei wurde außerhalb des Editors geändert.";
        }
      }
    }).finally(() => { this.busy--; });
    return this.queue;
  }

  save(reviewed?:FileData) {
    const version = this.version;
    return this.run(async () => {
      if (!this.dirty || (this.conflict && !reviewed)) return;
      if (reviewed && (version !== this.version || reviewed.text === null)) return;
      const text = this.text, generation = this.generation;
      const result = await this.io.write(this.path, text, revisionOf(reviewed ?? {revision:this.revision}));
      if (generation !== this.generation) return;
      this.revision = revisionOf(result);
      this.baseline = text;
      this.conflict = false;
      this.issue = "";
      this.io.saved(this.path);
    });
  }

  sync(discard = false) {
    const request = ++this.request, version = this.version;
    return this.run(async () => {
      const file = await this.io.read(this.path);
      if (request !== this.request) return;
      const next = readable(file);
      const revision = revisionOf(file);
      if (this.dirty && next !== this.baseline && next !== this.text && !(discard && version === this.version)) {
        this.conflict = true;
        this.issue = "Externe Änderungen. Eigene Fassung sichern oder Datenträgerfassung laden.";
        return;
      }
      this.revision = revision;
      this.conflict = false;
      this.issue = "";
      const reload = !this.dirty || (discard && version === this.version);
      this.baseline = next;
      if (reload && next !== this.text) {
        this.text = next;
        this.replace(next);
      }
    });
  }

  async idle() {
    while (this.busy) await this.queue;
  }
}
