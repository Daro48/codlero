import type { Row } from "./control.ts";

export function groups(rows: Row[]) {
  const result: Record<"Index" | "Arbeitsbaum" | "Unverfolgt" | "Konflikte", Row[]> =
    { Index: [], Arbeitsbaum: [], Unverfolgt: [], Konflikte: [] };
  for (const row of rows) {
    const { code } = row;
    if (code === "??") result.Unverfolgt.push(row);
    else if (/U|^AA$|^DD$/.test(code)) result.Konflikte.push(row);
    else {
      if (code[0] !== " ") result.Index.push(row);
      if (code[1] !== " ") result.Arbeitsbaum.push(row);
    }
  }
  return result;
}

export function cleanEditors(rootId: string, paths: string[]) {
  let answered = false;
  let safe = true;
  const respond = (dirty: string[]) => {
    answered = true;
    safe &&= Array.isArray(dirty) && dirty.length === 0;
  };
  window.dispatchEvent(new CustomEvent("codlero:dirty-query", { detail: { rootId, paths, respond } }));
  return answered && safe;
}

export function paired(lines: string[]) {
  const rows: [string, string][] = [];
  let i = 0;
  while (i < lines.length) {
    const start = i;
    while (lines[i]?.startsWith("-")) i++;
    const mid = i;
    while (lines[i]?.startsWith("+")) i++;
    if (start === i) {
      rows.push([lines[i], lines[i]]);
      i++;
    } else {
      for (let j = 0; j < Math.max(mid - start, i - mid); j++)
        rows.push([start + j < mid ? lines[start + j] : "", mid + j < i ? lines[mid + j] : ""]);
    }
  }
  return rows;
}

export function authors(raw: string) {
  let hash = "", author = "";
  const lines: string[] = [];
  for (const line of raw.split("\n")) {
    if (/^[0-9a-f]{40,64} /.test(line)) hash = line.slice(0, 9);
    if (line.startsWith("author ")) author = line.slice(7);
    if (line.startsWith("\t")) lines.push(hash + "  " + author + "  " + (lines.length + 1) + line);
  }
  return lines;
}
