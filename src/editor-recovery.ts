import { validPath } from "./editor-tabs.ts";

const key = "codlero.editor.drafts.v1";
const limit = 512 * 1024;
type Draft = {root:string; path:string; revision:string; text:string};

function projectKey(root:string) {
  // Avoid merging case-sensitive NTFS directories or unrelated UNC shares.
  return root.replaceAll("\\","/").replace(/^\/\/\?\/UNC\//i,"//")
    .replace(/^\/\/\?\/([a-z]:\/)/i,"$1").replace(/^[A-Z]:/,s=>s.toLowerCase());
}

function allowed(path:string) {
  return validPath(path) && !/(^|\/)(\.env|\.git|\.ssh|\.aws|\.npmrc|\.netrc|id_rsa|id_ed25519)|secret|credential|password|\.(pem|key|pfx|p12)$/i.test(path);
}

function valid(d:Draft) {
  return d && typeof d.root === "string" && !!d.root && allowed(d.path)
    && typeof d.revision === "string" && !!d.revision.trim()
    && typeof d.text === "string" && d.text.length <= 131072;
}

// One atomic Storage write. Never evict another unsaved document to make room.
export function recovery(storage:Pick<Storage,"getItem"|"setItem">) {
  function read() {
    const raw = storage.getItem(key) ?? "[]";
    if (raw.length <= limit) {
      const data:Draft[] = JSON.parse(raw);
      if (Array.isArray(data) && data.length <= 16 && data.every(valid)) return data;
    }
    throw new Error("Lokale Entwürfe nicht lesbar");
  }
  function list(root:string) {
    return read().filter(d=>d.root === projectKey(root));
  }
  function update(root:string,path:string,previous:Draft|undefined,value?:Pick<Draft,"revision"|"text">) {
    const data = read();
    const id = projectKey(root);
    const matches = data.filter(d=>d.root === id && d.path === path);
    if (matches.length > 1 || JSON.stringify(matches[0]) !== JSON.stringify(previous))
      throw new Error("Entwurf wurde geändert");
    const next = data.filter(d=>d !== matches[0]);
    const draft = value && {root:id,path,revision:value.revision,text:value.text};
    if (draft) {
      if (!valid(draft) || /-----BEGIN [^\n]*PRIVATE KEY-----|(?:password|api[_-]?key|token)\s*["']?\s*[:=]/i.test(draft.text))
        throw new Error("Sensible oder zu große Datei");
      next.push(draft);
    }
    const raw = JSON.stringify(next);
    if (next.length > 16 || raw.length > limit) throw new Error("Entwurfsspeicher voll");
    storage.setItem(key,raw);
    return draft;
  }
  return {list,update};
}
