import assert from "node:assert/strict";
import { test } from "node:test";
import { type Block, type Inline, splitBlocks, splitInline } from "../src/ui-code.ts";

const text = (value: string): Block => ({ kind: "text", text: value });
const code = (value: string, language = ""): Block => ({ kind: "code", language, text: value });
const bullets = (...items: Block[][]): Block => ({ kind: "list", ordered: false, start: 1, items });
const numbers = (start: number, ...items: Block[][]): Block => ({ kind: "list", ordered: true, start, items });
const blocks = (...lines: string[]) => splitBlocks(lines.join("\n"));

/** Schreibt das Ergebnis kurz auf: <b>, <i>, <s>, <code> und <a Adresse>. */
function inline(value: string | Inline[]): string {
  const parts = typeof value === "string" ? splitInline(value) : value;
  return parts
    .map((part) => {
      if (part.kind === "text") return part.text;
      if (part.kind === "code") return `<code>${part.text}</code>`;
      if (part.kind === "link") return `<a ${part.url}>${inline(part.parts)}</a>`;
      const tag = { strong: "b", em: "i", del: "s" }[part.kind];
      return `<${tag}>${inline(part.parts)}</${tag}>`;
    })
    .join("");
}

function staysText(...values: string[]) {
  for (const value of values) assert.deepEqual(splitInline(value), [{ kind: "text", text: value }]);
}

// --- Blöcke ---

test("trennt Absätze und behält einfache Zeilenumbrüche", () => {
  assert.deepEqual(blocks("", "eins", "zwei", "", "", "drei  ", ""), [text("eins\nzwei"), text("drei")]);
  assert.deepEqual(splitBlocks("a\r\nb"), [text("a\nb")]);
  assert.deepEqual(splitBlocks(" \n"), []);
});

test("erkennt Überschriften nur mit Leerzeichen und Inhalt", () => {
  assert.deepEqual(blocks("# Eins", "Text", "###### Sechs ##"), [
    { kind: "heading", level: 1, text: "Eins" },
    text("Text"),
    { kind: "heading", level: 6, text: "Sechs" },
  ]);
  assert.deepEqual(blocks("## Neu in C#"), [{ kind: "heading", level: 2, text: "Neu in C#" }]);
  for (const line of ["#tag", "##", "####### sieben"]) assert.deepEqual(blocks(line), [text(line)]);
});

test("Codeblöcke bleiben unverändert, auch unfertige", () => {
  assert.deepEqual(blocks("Vorher", "```ts", "# kein Titel", "", "- a", "```", "Nachher"), [
    text("Vorher"),
    code("# kein Titel\n\n- a", "ts"),
    text("Nachher"),
  ]);
  assert.deepEqual(blocks("~~~", "```", "~~~"), [code("```")]);
  assert.deepEqual(blocks("````md", "```", "x", "```", "````"), [code("```\nx\n```", "md")]);
  assert.deepEqual(blocks("```js", "let a"), [code("let a", "js")]);
  assert.deepEqual(blocks("Text", "```js"), [text("Text")]);
});

test("verschachtelt Listen", () => {
  assert.deepEqual(blocks("- a", "  - b", "    - c", "  - d", "* e"), [
    bullets([text("a"), bullets([text("b"), bullets([text("c")])], [text("d")])], [text("e")]),
  ]);
  assert.deepEqual(blocks("3. a", "   5. b", "   6. c", "4. d"), [
    numbers(3, [text("a"), numbers(5, [text("b")], [text("c")])], [text("d")]),
  ]);
  // Unter einer Nummer reichen zwei Leerzeichen, vier oder ein Tabulator gehen auch.
  for (const indent of ["  ", "   ", "    ", "\t"]) {
    assert.deepEqual(blocks("1. a", `${indent}- b`, `${indent}- c`, "2. d"), [
      numbers(1, [text("a"), bullets([text("b")], [text("c")])], [text("d")]),
    ]);
  }
});

test("Listen behalten Startnummer, Folgezeilen und Absätze", () => {
  assert.deepEqual(blocks("4. a", "5) b"), [numbers(4, [text("a")], [text("b")])]);
  assert.deepEqual(blocks("- a", "  weiter", "", "  Absatz", "", "- b", "", "Ende"), [
    bullets([text("a\nweiter"), text("Absatz")], [text("b")]),
    text("Ende"),
  ]);
  assert.deepEqual(blocks("Text", "- a", "1. b"), [text("Text"), bullets([text("a")]), numbers(1, [text("b")])]);
});

test("macht aus Zahlen und Strichen im Satz keine Liste", () => {
  for (const value of ["Das war im Jahr\n2024. Danach nicht mehr", "-5 Grad", "1.5 Sekunden", "-", "*"]) {
    assert.deepEqual(splitBlocks(value), [text(value)]);
  }
});

test("Codeblöcke in Listen verlieren nur die Einrückung der Liste", () => {
  assert.deepEqual(blocks("1. a", "   ```sh", "   if x", "     y", "   ```", "   danach", "1. b"), [
    numbers(1, [text("a"), code("if x\n  y", "sh"), text("danach")], [text("b")]),
  ]);
  assert.deepEqual(blocks("- ```js", "  x", "  ```", "- b"), [bullets([code("x", "js")], [text("b")])]);
  assert.deepEqual(blocks("- a", "  - ```", "    x", "    ```", "- b"), [
    bullets([text("a"), bullets([code("x")])], [text("b")]),
  ]);
  // Beim Schreiben fehlt das Ende noch.
  assert.deepEqual(blocks("- a", "\t```", "\t\tx"), [bullets([text("a"), code("\tx")])]);
});

test("zählt nach einem Codeblock ohne Einrückung weiter", () => {
  assert.deepEqual(blocks("1. a", "```", "x", "```", "2. b", "3. c"), [
    numbers(1, [text("a")]),
    code("x"),
    numbers(2, [text("b")], [text("c")]),
  ]);
});

test("Zitate enthalten wieder Blöcke", () => {
  assert.deepEqual(blocks("> a", ">", "> - b", ">> c", "danach"), [
    { kind: "quote", blocks: [text("a"), bullets([text("b")]), { kind: "quote", blocks: [text("c")] }] },
    text("danach"),
  ]);
  assert.deepEqual(blocks("> ```", "> x", "y"), [{ kind: "quote", blocks: [code("x")] }, text("y")]);
  assert.doesNotThrow(() => splitBlocks(">".repeat(20_000)));
  assert.doesNotThrow(() => splitBlocks("- ".repeat(20_000)));
});

test("erkennt Trennlinien", () => {
  for (const line of ["---", "***", "___", "- - -", "----------"]) {
    assert.deepEqual(blocks("a", line, "b"), [text("a"), { kind: "rule" }, text("b")]);
  }
  assert.deepEqual(blocks("- a", "---"), [bullets([text("a")]), { kind: "rule" }]);
  assert.deepEqual(blocks("--"), [text("--")]);
});

test("eine Tabelle beginnt erst mit ihrer Trennzeile", () => {
  const head = "| Name | Wert | Zahl |";
  assert.deepEqual(blocks("Text:", head), [text(`Text:\n${head}`)]);
  assert.deepEqual(blocks(head, "|---|"), [text(`${head}\n|---|`)]);
  assert.deepEqual(blocks("Text:", head, "|:---|:-:|--:|", "| a | b", "c | d | e | f", "", "Ende"), [
    text("Text:"),
    {
      kind: "table",
      align: ["left", "center", "right"],
      head: ["Name", "Wert", "Zahl"],
      rows: [
        ["a", "b", ""],
        ["c", "d", "e | f"],
      ],
    },
    text("Ende"),
  ]);
});

test("Striche in Code und mit \\ davor trennen keine Zellen", () => {
  assert.deepEqual(blocks("a | b", "--|--", "`x | y` | 1 \\| 2", "| | leer |"), [
    {
      kind: "table",
      align: ["", ""],
      head: ["a", "b"],
      rows: [
        ["`x | y`", "1 | 2"],
        ["", "leer"],
      ],
    },
  ]);
});

test("fertige Blöcke ändern sich beim Schreiben nicht mehr", () => {
  const answer = [
    "# Titel",
    "",
    "Ein **fetter** Satz.",
    "",
    "1. a",
    "   ```ts",
    "   x",
    "   ```",
    "2. b",
    "",
    "| a | b |",
    "|---|---|",
    "| 1 | 2 |",
    "",
    "> Zitat",
    "",
    "Ende",
  ].join("\n");
  const done = splitBlocks(answer);
  assert.deepEqual(
    done.map(({ kind }) => kind),
    ["heading", "text", "list", "table", "quote", "text"],
  );
  // Nach jeder Zeile darf sich nur noch der letzte Block ändern.
  const lines = answer.split("\n");
  for (let count = 1; count <= lines.length; count++) {
    const now = blocks(...lines.slice(0, count));
    assert.deepEqual(now.slice(0, -1), done.slice(0, now.length - 1));
  }
});

// --- Auszeichnungen ---

test("zeichnet fett, kursiv und durchgestrichen aus", () => {
  assert.equal(inline("**fett**, *kursiv* und ~~weg~~."), "<b>fett</b>, <i>kursiv</i> und <s>weg</s>.");
  assert.equal(inline("***beides***"), "<i><b>beides</b></i>");
  assert.equal(inline("**a *b* c** (*d*)"), "<b>a <i>b</i> c</b> (<i>d</i>)");
  assert.equal(inline("**a *b***"), "<b>a <i>b</i></b>");
  assert.equal(inline("**Hinweis:** Das **Git**-Panel und **Datei**en"), "<b>Hinweis:</b> Das <b>Git</b>-Panel und <b>Datei</b>en");
  assert.equal(inline("„**Ja**“, **/api/users** und **A**/**B**"), "„<b>Ja</b>“, <b>/api/users</b> und <b>A</b>/<b>B</b>");
});

test("wertet in Code nichts aus, Code in Fettdruck geht", () => {
  assert.equal(inline("`**a** https://a.de` und **`b*`**"), "<code>**a** https://a.de</code> und <b><code>b*</code></b>");
  assert.equal(inline("`` a`b `` und **`src/**/*.ts`**"), "<code>a`b</code> und <b><code>src/**/*.ts</code></b>");
});

test("lässt Muster, Rechnungen und Unterstriche in Ruhe", () => {
  staysText(
    "src/**/*.ts und tests/**/*.ts",
    "**/*.ts und **/*.css",
    "src/** und tests/**",
    "*.ts, *.js und *.test.*",
    "{*.ts,*.js}",
    "src/*.ts src/*.css",
    "2 * 3 * 4",
    "2*3*4",
    "2**3**4",
    "f(*args, **kwargs)",
    "snake_case_name und __init__",
    "~5 Minuten, ~10 Dateien",
    "\\*kein Kursiv\\*",
  );
  assert.equal(inline("**/*.ts ist **wichtig**"), "**/*.ts ist <b>wichtig</b>");
});

test("nicht geschlossene Zeichen bleiben Text", () => {
  staysText("**fett", "**fett*", "*kursiv", "~~weg", "~~weg~", "`code", "a ** b", "[Text", "[Text]", "[Text](", "https://");
  assert.equal(inline("**a *b**"), "<b>a *b</b>");
  assert.equal(inline("**offen und `code`"), "**offen und <code>code</code>");
});

// --- Links ---

test("erkennt Links mit Text", () => {
  assert.equal(inline("[Text](https://a.de/b)"), "<a https://a.de/b>Text</a>");
  assert.equal(inline('**[`a[0]`](http://a.de/x_(y) "Titel")**'), "<b><a http://a.de/x_(y)><code>a[0]</code></a></b>");
  // Zeigt der Text eine andere Adresse, zählt nur das Ziel.
  assert.equal(inline("[https://gut.de](https://a.de/)"), "<a https://a.de/>https://gut.de</a>");
});

test("nackte Adressen enden vor dem Satzzeichen", () => {
  for (const end of [".", ",", "!", "?", ":", "...", ").", "“", " und"]) {
    assert.equal(inline(`https://a.de/b?c=1${end}`), `<a https://a.de/b?c=1>https://a.de/b?c=1</a>${end}`);
  }
  assert.equal(inline("(https://a.de/x_(y))"), "(<a https://a.de/x_(y)>https://a.de/x_(y)</a>)");
  assert.equal(inline("**http://localhost:1420/**"), "<b><a http://localhost:1420/>http://localhost:1420/</a></b>");
  assert.equal(inline("https://a.de/snake_case_*"), "<a https://a.de/snake_case_>https://a.de/snake_case_</a>*");
});

test("unsichere und unvollständige Adressen bleiben Text", () => {
  staysText(
    "[Text](javascript:alert(1))",
    "[Text](JavaScript:alert(1))",
    "[Text](file:///C:/Windows)",
    "[Text](data:text/html,x)",
    "[Text](src/view.ts)",
    "[Text](//a.de)",
    "[Text](https:a.de)",
    "javascript:alert(1)",
    "file:///C:/Windows",
    "http://localhost:PORT",
    "xhttps://a.de",
  );
  assert.equal(inline("[`view.ts`](src/view.ts)"), "[<code>view.ts</code>](src/view.ts)");
});
