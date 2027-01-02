import type { Terminal } from "@xterm/xterm";

export function fileLinks(text: string) {
  const pattern = /(?:^|[\s("'=])((?:[a-z]:[\\/]|\\\\|\.{0,2}\/|\.{1,2}\\|[\w@.-]+[\\/])[^<>"|\r\n:()]*?\.[\w-]+|[\w@.-]+\.[a-z][\w-]*)(?:["']?(?::(\d+)(?::(\d+))?|\((\d+)(?:,\s*(\d+))?\)|,\s*line\s+(\d+)))?(?=$|[\s:)"',])/gi;
  return Array.from(text.matchAll(pattern), m => ({
    path: m[1], line: Math.max(1, Number(m[2] ?? m[4] ?? m[6] ?? 1)),
    column: Math.max(1, Number(m[3] ?? m[5] ?? 1)),
    start: m.index + m[0].indexOf(m[1]), end: m.index + m[0].length - 1,
  }));
}

export function linkFiles(term: Terminal, projectPath: string) {
  term.registerLinkProvider({
    provideLinks(y, done) {
      const buffer = term.buffer.active;
      let top = y - 1;
      while (top > 0 && buffer.getLine(top)?.isWrapped && y - top < 128) top--;
      let text = "";
      const cells: { x: number; y: number }[] = [];
      for (let row = top; row < top + 256 && text.length < 16384; row++) {
        const line = buffer.getLine(row);
        if (!line || (row > top && !line.isWrapped)) break;
        for (let x = 0; x < term.cols; x++) {
          const cell = line.getCell(x);
          if (!cell?.getWidth()) continue;
          const chars = cell.getChars() || " ";
          text += chars;
          for (let i = 0; i < chars.length; i++) cells.push({ x: x + 1, y: row + 1 });
        }
      }
      done(fileLinks(text).map(({ start, end, path, line, column }) => ({
        text: text.slice(start, end + 1), range: { start: cells[start], end: cells[end] },
        activate() {
          window.dispatchEvent(new CustomEvent("codlero:open-file", {
            detail: { projectPath, path, line, column },
          }));
        },
      })));
    },
  });
}
