/** Ein Stück einer Agentenantwort. Hier wird nur zerlegt, die Knoten baut `view.ts`. */
export type Block =
  | { kind: "text"; text: string }
  | { kind: "code"; language: string; text: string }
  | { kind: "heading"; level: number; text: string }
  | { kind: "list"; ordered: boolean; start: number; items: Block[][] }
  | { kind: "quote"; blocks: Block[] }
  | { kind: "rule" }
  | { kind: "table"; align: Align[]; head: string[]; rows: string[][] };

export type Align = "" | "left" | "center" | "right";

export type Inline =
  | { kind: "text"; text: string }
  | { kind: "code"; text: string }
  | { kind: "strong" | "em" | "del"; parts: Inline[] }
  | { kind: "link"; url: string; parts: Inline[] };

type Fence = { indent: RegExp; marker: string; language: string };

const FENCE = /^(\s*)(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/;
const HEADING = /^ {0,3}(#{1,6})\s+(\S.*?)(?:\s+#+)?\s*$/;
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^ {0,3}> ?/;
/** Einrückung, Zeichen, Abstand und Inhalt eines Listenpunkts. */
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])(?:(\s+)(.*))?$/;
const ITEM_SIGNS = /^(?:\s*(?:[-*+]|\d{1,9}[.)])\s+)+/;
/** Senkrechte Striche in einer Tabellenzeile. In Code und mit \ davor trennen sie keine Zellen. */
const CELL_END = /(?<!`)(`+)(?!`).+?(?<!`)\1(?!`)|\\\||\|/g;
/** Tiefer verschachtelt niemand. Die Grenze schützt vor Zeilen wie >>>>>>>>. */
const MAX_DEPTH = 12;

/**
 * Zerlegt eine Antwort in Blöcke. Fehlt das Ende eines Codeblocks, weil der Agent noch schreibt,
 * gehört der Rest zum Code. Ein Codeblock ohne Inhalt erscheint erst mit seiner ersten Zeile.
 */
export function splitBlocks(text: string): Block[] {
  return parse(text.split(/\r?\n/), 0);
}

function parse(lines: string[], depth: number, inItem = false): Block[] {
  const blocks: Block[] = [];
  let at = 0;
  while (at < lines.length) {
    const line = lines[at];
    if (!line.trim()) {
      at++;
      continue;
    }

    const fence = openFence(line);
    if (fence) {
      const body: string[] = [];
      for (at++; at < lines.length && !closesFence(fence, lines[at]); at++) {
        body.push(lines[at].replace(fence.indent, ""));
      }
      at++;
      const code = body.join("\n");
      if (code) blocks.push({ kind: "code", language: fence.language, text: code });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({ kind: "heading", level: heading[1].length, text: heading[2] });
      at++;
      continue;
    }

    if (RULE.test(line)) {
      blocks.push({ kind: "rule" });
      at++;
      continue;
    }

    if (QUOTE.test(line) && depth < MAX_DEPTH) {
      const body: string[] = [];
      for (; at < lines.length && QUOTE.test(lines[at]); at++) body.push(lines[at].replace(QUOTE, ""));
      blocks.push({ kind: "quote", blocks: parse(body, depth + 1) });
      continue;
    }

    // Ein Zeichen ohne Inhalt beginnt noch keine Liste, es kann auch der Anfang von **fett** sein.
    const first = ITEM.exec(line);
    if (first?.[4] && depth < MAX_DEPTH) {
      const ordered = isOrdered(first);
      const items: Block[][] = [];
      while (at < lines.length) {
        const item = ITEM.exec(lines[at]);
        if (!item || isOrdered(item) !== ordered || RULE.test(lines[at])) break;
        const { body, next } = readItem(lines, at, item);
        items.push(parse(body, depth + 1, true));
        at = next;
      }
      blocks.push({ kind: "list", ordered, start: ordered ? parseInt(first[2], 10) : 1, items });
      continue;
    }

    if (startsTable(lines, at)) {
      const head = splitCells(line);
      const align = splitCells(lines[at + 1]).map(alignOf);
      const rows: string[][] = [];
      for (at += 2; at < lines.length && lines[at].includes("|") && !startsBlock(lines[at]); at++) {
        const cells = splitCells(lines[at]);
        // Überzählige Zellen bleiben in der letzten Spalte lesbar.
        rows.push(head.map((_, i) => (i < head.length - 1 ? (cells[i] ?? "") : cells.slice(i).join(" | "))));
      }
      blocks.push({ kind: "table", align, head, rows });
      continue;
    }

    const body = [line];
    for (at++; at < lines.length && lines[at].trim(); at++) {
      if (startsBlock(lines[at], inItem) || startsTable(lines, at)) break;
      body.push(lines[at]);
    }
    blocks.push({ kind: "text", text: body.join("\n").trimEnd() });
  }
  return blocks;
}

function openFence(line: string): Fence | null {
  const start = FENCE.exec(line);
  if (!start) return null;
  // Ist der Block eingerückt, ist der Code genauso weit eingerückt.
  return { indent: new RegExp(`^\\s{0,${start[1].length}}`), marker: start[2], language: start[3] };
}

function closesFence({ marker }: Fence, line: string): boolean {
  const end = line.trim();
  return end.startsWith(marker) && end === marker[0].repeat(end.length);
}

const isOrdered = (item: RegExpExecArray) => /\d/.test(item[2]);

/** Ob diese Zeile einen Absatz beendet, auch ohne Leerzeile davor. Tabellen prüft `startsTable`. */
function startsBlock(line: string, inItem = false): boolean {
  if (openFence(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line)) return true;
  const item = ITEM.exec(line);
  // Mitten im Absatz ist „2024. Das Jahr“ eher ein umbrochener Satz als eine Liste.
  return Boolean(item?.[4]) && (inItem || !isOrdered(item!) || parseInt(item![2], 10) === 1);
}

/** Sammelt die Zeilen eines Listenpunkts ohne ihre Einrückung. */
function readItem(lines: string[], at: number, [, lead, sign, gap = "", rest = ""]: RegExpExecArray) {
  const indent = indentOf(lead);
  const inner = indent + sign.length + (gap.length > 4 ? 1 : gap.length);
  const body = [rest];
  // Agenten rücken oft nur zwei Zeichen ein, auch unter „1. “. Dann gilt die Einrückung der ersten Folgezeile.
  let strip: number | undefined;
  let fence = openFence(rest.replace(ITEM_SIGNS, ""));
  /** Ob eine Zeile ohne Einrückung noch zum Absatz davor gehört. */
  let inText = !fence;
  let next = at + 1;
  for (; next < lines.length; next++) {
    const line = lines[next];
    if (fence) {
      body.push(dedent(line, strip ?? inner));
      if (closesFence(fence, line)) {
        fence = null;
        inText = false;
      }
      continue;
    }
    if (!line.trim()) {
      body.push("");
      inText = false;
      continue;
    }
    if (indentOf(line) >= indent + 2) strip ??= Math.min(inner, indentOf(line));
    else if (!inText || ITEM.test(line) || startsBlock(line) || startsTable(lines, next)) break;
    const text = dedent(line, strip ?? inner);
    body.push(text);
    fence = openFence(text.replace(ITEM_SIGNS, ""));
    inText = !fence;
  }
  return { body, next };
}

/** Breite der Einrückung in Spalten. Ein Tabulator reicht bis zur nächsten durch vier teilbaren Spalte. */
function indentOf(line: string): number {
  let column = 0;
  for (const char of line) {
    if (char === " ") column++;
    else if (char === "\t") column += 4 - (column % 4);
    else break;
  }
  return column;
}

/** Entfernt höchstens so viele Spalten Einrückung. Ein angeschnittener Tabulator fällt ganz weg. */
function dedent(line: string, columns: number): string {
  let length = 0;
  while (/[ \t]/.test(line[length] ?? "") && indentOf(line.slice(0, length)) < columns) length++;
  return line.slice(length);
}

/** Erst die Trennzeile macht aus einer Zeile mit Strichen eine Tabelle. */
function startsTable(lines: string[], at: number): boolean {
  const divider = lines[at + 1] ?? "";
  if (!lines[at].includes("|") || !divider.includes("|") || !/^[\s|:-]+$/.test(divider)) return false;
  const cells = splitCells(divider);
  return cells.every((cell) => /^:?-+:?$/.test(cell)) && cells.length === splitCells(lines[at]).length;
}

function splitCells(line: string): string[] {
  const row = line.trim().replace(/^\|/, "");
  const cells: string[] = [];
  let start = 0;
  for (const match of row.matchAll(CELL_END)) {
    if (match[0] !== "|") continue;
    cells.push(row.slice(start, match.index));
    start = match.index + 1;
  }
  if (start < row.length || !cells.length) cells.push(row.slice(start));
  return cells.map((cell) => cell.trim().replaceAll("\\|", "|"));
}

function alignOf(cell: string): Align {
  if (cell.endsWith(":")) return cell.startsWith(":") ? "center" : "right";
  return cell.startsWith(":") ? "left" : "";
}

// --- Auszeichnungen innerhalb eines Absatzes ---

/** Ein Zeichen wie **, das noch auf sein Gegenstück wartet. Bleibt es allein, ist es Text. */
type Mark = { kind: "mark"; text: string };

const TOKEN = new RegExp(
  [
    /(?<!`)(?<ticks>`+)(?!`)(?<code>.+?)(?<!`)\k<ticks>(?!`)/,
    /\[(?<label>(?:[^[\]\n]|\[[^[\]\n]*\])+)\]\((?<target>[^\s()<>]*(?:\([^\s()<>]*\)[^\s()<>]*)*)(?:\s+"[^"\n]*")?\s*\)/,
    /(?<![\p{L}\p{N}])(?<bare>https?:\/\/(?:(?!\]\()[^\s<>"`|*\\„“”‚‘’«»])+)/u,
    /(?<mark>\*+|~+)/,
  ]
    .map(({ source }) => source)
    .join("|"),
  "giu",
);

/** Trennt Code, Auszeichnungen und Links vom übrigen Text. Was nicht geschlossen ist, bleibt Text. */
export function splitInline(text: string, links = true): Inline[] {
  const parts: (Inline | Mark)[] = [];
  const token = new RegExp(TOKEN);
  let end = 0;
  for (let match = token.exec(text); match; match = token.exec(text)) {
    const { code, label, target, bare, mark } = match.groups!;
    let found: Inline | null = null;
    if (code) {
      found = { kind: "code", text: code.replace(/^ (.*\S.*) $/, "$1") };
    } else if (label) {
      const url = links ? webUrl(target) : "";
      if (!url) {
        // Kein Link, aber in den Klammern kann noch Code oder Fettdruck stehen.
        token.lastIndex = match.index + 1;
        continue;
      }
      found = { kind: "link", url, parts: splitInline(label, false) };
    } else if (bare) {
      const address = trimUrl(bare);
      const url = links ? webUrl(address) : "";
      if (!url) continue;
      token.lastIndex = match.index + address.length;
      found = { kind: "link", url, parts: [{ kind: "text", text: address }] };
    }
    if (match.index > end) parts.push({ kind: "text", text: text.slice(end, match.index) });
    // Der / am Ende einer Adresse ist kein Teil eines Musters wie src/**.
    const before = parts.at(-1)?.kind === "link" ? ")" : (text[match.index - 1] ?? "");
    end = token.lastIndex;
    if (found) parts.push(found);
    else addMark(parts, mark, before, text[end] ?? "");
  }
  if (end < text.length) parts.push({ kind: "text", text: text.slice(end) });
  return settle(parts);
}

/** Schließt mit diesem Zeichen eine offene Auszeichnung oder merkt es als Anfang einer neuen. */
function addMark(parts: (Inline | Mark)[], mark: string, before: string, after: string) {
  const known = mark[0] === "*" ? mark.length <= 3 : mark.length === 2;
  let rest = mark;
  while (rest && known && canClose(mark, before, after)) {
    // ** und * passen nicht zusammen, nur *** enthält beide.
    const at = parts.findLastIndex(
      (part) =>
        part.kind === "mark" &&
        part.text[0] === rest[0] &&
        (part.text.length === rest.length || part.text.length === 3 || rest.length === 3),
    );
    if (at < 0) break;
    const inner = settle(parts.splice(at + 1));
    const open = (parts.pop() as Mark).text;
    const size = Math.min(open.length, rest.length);
    if (open.length > size) parts.push({ kind: "mark", text: open.slice(size) });
    if (rest[0] === "~") parts.push({ kind: "del", parts: inner });
    else if (size === 1) parts.push({ kind: "em", parts: inner });
    else if (size === 2) parts.push({ kind: "strong", parts: inner });
    else parts.push({ kind: "em", parts: [{ kind: "strong", parts: inner }] });
    rest = rest.slice(size);
  }
  if (!rest) return;
  const opens = known && rest === mark && canOpen(mark, before, after);
  parts.push({ kind: opens ? "mark" : "text", text: rest });
}

// Strenger als Markdown, damit Muster wie src/**/*.ts, *.ts oder 2*3*4 keine Auszeichnung ergeben.

function canOpen(mark: string, before: string, after: string): boolean {
  if (!after || /\s/.test(after) || before === "\\") return false;
  if (mark === "*") return /^$|[\s([{"'„“‚‘«»<>–—~]/.test(before) && !/[.,;:!?)\]}/]/.test(after);
  return before === "/" ? /[\p{L}\p{N}`]/u.test(after) : !/[\p{L}\p{N}]/u.test(before);
}

function canClose(mark: string, before: string, after: string): boolean {
  if (!before || /[\s/\\([{]/.test(before)) return false;
  // Fettdruck mitten im Wort kommt vor, etwa bei **Datei**en.
  return mark === "*" ? !/[\p{L}\p{N}/]/u.test(after) : !/\p{N}/u.test(after);
}

/** Macht übrig gebliebene Zeichen zu Text und fasst benachbarten Text zusammen. */
function settle(parts: (Inline | Mark)[]): Inline[] {
  const settled: Inline[] = [];
  for (const part of parts) {
    const last = settled.at(-1);
    if (part.kind !== "mark" && part.kind !== "text") settled.push(part);
    else if (last?.kind === "text") last.text += part.text;
    else settled.push({ kind: "text", text: part.text });
  }
  return settled;
}

/** Liefert die Adresse so, wie sie geöffnet wird. Alles außer http und https ergibt einen leeren Text. */
function webUrl(address: string): string {
  if (!/^https?:\/\/[^/]/i.test(address)) return "";
  try {
    return new URL(address).href;
  } catch {
    return "";
  }
}

/** Satzzeichen am Ende gehören zum Satz. Eine Klammer bleibt, wenn sie in der Adresse geöffnet wurde. */
function trimUrl(address: string): string {
  let url = address;
  for (;;) {
    const last = url.at(-1)!;
    const opening = { ")": "(", "]": "[" }[last];
    const extra = opening ? url.split(last).length > url.split(opening).length : /[.,;:!?'…~]/.test(last);
    if (!extra) return url;
    url = url.slice(0, -1);
  }
}
