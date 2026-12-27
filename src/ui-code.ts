/** Ein Stück einer Agentenantwort. Hier wird nur zerlegt, die Knoten baut `view.ts`. */
export type Block = { kind: "text"; text: string } | { kind: "code"; language: string; text: string };

export type Inline = { code: boolean; text: string };

const FENCE = /^(\s*)(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/;
const INLINE_CODE = /(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)/g;

/**
 * Trennt Fließtext und Codeblöcke. Fehlt das Ende eines Blocks, weil der Agent noch schreibt,
 * gehört der Rest zum Code. Ein Block ohne Inhalt erscheint erst mit seiner ersten Zeile.
 */
export function splitBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  let lines: string[] = [];
  let fence: { indent: RegExp; marker: string; language: string } | null = null;

  const flush = () => {
    const body = lines.join("\n");
    lines = [];
    if (fence) {
      if (body) blocks.push({ kind: "code", language: fence.language, text: body });
    } else if (body.trim()) {
      blocks.push({ kind: "text", text: body.replace(/^(\s*\n)+/, "").trimEnd() });
    }
  };

  for (const line of text.split(/\r?\n/)) {
    if (fence) {
      const end = line.trim();
      if (end.startsWith(fence.marker) && end === fence.marker[0].repeat(end.length)) {
        flush();
        fence = null;
      } else {
        lines.push(line.replace(fence.indent, ""));
      }
      continue;
    }
    const start = FENCE.exec(line);
    if (start) {
      flush();
      // Steht der Block eingerückt in einer Liste, ist der Code genauso weit eingerückt.
      fence = { indent: new RegExp(`^\\s{0,${start[1].length}}`), marker: start[2], language: start[3] };
    } else {
      lines.push(line);
    }
  }
  flush();
  return blocks;
}

/** Trennt `Code` innerhalb einer Zeile vom übrigen Text. */
export function splitInline(text: string): Inline[] {
  const parts: Inline[] = [];
  let end = 0;
  for (const match of text.matchAll(INLINE_CODE)) {
    if (match.index > end) parts.push({ code: false, text: text.slice(end, match.index) });
    parts.push({ code: true, text: match[2].replace(/^ (.*\S.*) $/, "$1") });
    end = match.index + match[0].length;
  }
  if (end < text.length) parts.push({ code: false, text: text.slice(end) });
  return parts;
}
