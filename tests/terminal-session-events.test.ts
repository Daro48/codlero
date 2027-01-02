import test from "node:test";
import assert from "node:assert/strict";
import { sessionEvents } from "../src/terminal-session-events.ts";
import { fileLinks, linkFiles } from "../src/terminal-session-links.ts";

import { Diagnostics, location } from "../src/language-core.ts";
import { TerminalDiagnostics, type TerminalEvent } from "../src/problem-diagnostics-terminal.ts";

const bytes = (s: string) => new TextEncoder().encode(s);

test("Abgebrochene Starts und späte PTY-Nachrichten erzeugen keine weiteren Ereignisse", () => {
  for (let i = 0; i < 50; i++) {
    const events: TerminalEvent[] = [];
    const session = sessionEvents("/work", String(i), event => events.push(event));
    session.focus();
    if (i % 2) {
      session.open("test.ts");
      session.open("duplicate.ts");
      session.focus();
      session.write(bytes("last\r"));
    }
    session.close(null);
    session.close(1, true);
    session.focus();
    session.open();
    session.write(bytes("late"));
    assert.deepEqual(events.map(e => e.kind), i % 2
      ? ["opened", "command", "focused", "output", "output", "exit", "closed"] : []);
    if (i % 2) {
      assert.equal(events.map(e => e.text).join(""), "last\n");
      assert.equal(events[5].runId, events[1].runId);
      assert.equal(events[6].runId, null);
    }
  }
});

test("Fensterereignisse liefern Problems und Ask denselben Lauf bis zum Prozessende", t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  const bus = new EventTarget();
  Object.assign(globalThis, { window: bus });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  });
  const store = new Diagnostics();
  store.select("/work");
  const problems = new TerminalDiagnostics(store);
  const asks: unknown[] = [];
  bus.addEventListener("codlero:terminal-event", e => problems.accept((e as CustomEvent<TerminalEvent>).detail));
  bus.addEventListener("codlero:terminal-ask", e => asks.push((e as CustomEvent).detail));
  const session = sessionEvents("/work", "a");
  session.open("tsc");
  session.focus();
  session.write(bytes("src/a.ts:3:7 - er"));
  session.write(bytes("ror TS2322: Wrong type"));
  session.close(2, true);
  const [[path, [item]]] = store.files;
  assert.deepEqual(location(store.project, path, item),
    { projectPath: "/work", path: "src/a.ts", line: 3, column: 7 });
  assert.ok(item.runId);
  assert.ok(session.ask(""));
  assert.deepEqual(asks, [{ version: 1, projectPath: "/work", sessionId: "a",
    runId: item.runId, text: "src/a.ts:3:7 - error TS2322: Wrong type" }]);
});
function setup(path = "A", id = "one") {
  const events: any[] = [];
  const session = sessionEvents(path, id, d => events.push(d));
  session.open();
  return { session, events };
}

test("UTF-8, ANSI, OSC, DCS und CRLF an jeder Bytegrenze", () => {
  const data = bytes("ä🌍\x1b[31m赤\x1b[m\r\n\x1b]0;title\x1b\\\x1bPabc\x1b\\end\r");
  for (let i = 0; i <= data.length; i++) {
    const { session, events } = setup();
    session.write(data.slice(0, i));
    session.write(data.slice(i));
    session.close(0, true);
    assert.equal(events.map(e => e.text).join(""), "ä🌍赤\nend\n");
    assert.equal(events.at(-2).exitCode, 0);
  }
});

test("Nur Shell-Marker liefern Befehle, keine Eingabe oder fremden Marker", () => {
  const { session, events } = setup();
  const marker = (kind: string, value: string) => "\x1b]633;one;" + kind + ";" + btoa(value) + "\x07";
  const data = bytes("input\r\n" + marker("C", "false").replace("one", "other") +
    marker("C", "pwd") + "output" + marker("D", "B") + marker("C", "pwd"));
  for (const byte of data) session.write(Uint8Array.of(byte));
  session.close(null);
  session.close(null);
  session.write(bytes("late"));
  const commands = events.filter(e => e.kind === "command");
  assert.deepEqual(commands.map(e => [e.command, e.cwd]), [["pwd", "A"], ["pwd", "B"]]);
  assert.notEqual(commands[0].runId, commands[1].runId);
  assert.deepEqual(events.filter(e => e.kind === "exit").map(e => e.exitCode), [null, null]);
  assert.equal(events.filter(e => e.kind === "closed").length, 1);
  assert.equal(events.at(-1).kind, "closed");
});

test("Nur der letzte offene Lauf erhält den Exit-Code der Shell", () => {
  const { session, events } = setup();
  const marker = (kind: string, value: string) => `\x1b]633;one;${kind};${btoa(value)}\x07`;
  session.write(bytes(marker("C", "cmd /c exit 37") + marker("D", "A") + marker("C", "exit 19")));
  session.close(19, true);
  const runs = events.filter(e => e.kind === "command");
  assert.deepEqual(events.filter(e => e.kind === "exit").map(e => [e.runId, e.exitCode]),
    [[runs[0].runId, null], [runs[1].runId, 19]]);
});

test("Projektwechsel trennt Sequenzen, Fokus und Prozessende", () => {
  const a = setup(), b = setup("B", "two");
  a.session.focus();
  b.session.focus();
  a.session.write(bytes("A"));
  b.session.close(7, true);
  a.session.focus();
  for (const [group, path, id] of [[a, "A", "one"], [b, "B", "two"]] as const) {
    group.events.forEach((e, i) => {
      assert.equal(e.seq, i + 1);
      assert.equal(e.projectPath, path);
      assert.equal(e.sessionId, id);
      assert.equal(e.version, 1);
      assert.ok(e.timestamp > 1e12);
    });
  }
  assert.equal(b.events.at(-2).exitCode, 7);
  assert.equal(a.events.at(-1).kind, "focused");
});

test("Dateipfade mit Zeilen und Spalten", () => {
  for (const [input, path, row, col] of [
    ["C:\\My App\\a.ts(2, 4)", "C:\\My App\\a.ts", 2, 4],
    ["src/foo.rs:5:9", "src/foo.rs", 5, 9],
    ['File "/tmp/a.py", line 7', "/tmp/a.py", 7, 1],
    ["x.js:0:0", "x.js", 1, 1],
  ] as const) {
    const link = fileLinks(input)[0];
    assert.deepEqual([link.path, link.line, link.column], [path, row, col]);
  }
});

test("Umgebrochener Link und Ask senden nur die vereinbarten Details", () => {
  const bus = new EventTarget();
  Object.assign(globalThis, { window: bus });
  const result: any[] = [];
  for (const name of ["codlero:open-file", "codlero:terminal-ask"])
    bus.addEventListener(name, e => result.push((e as CustomEvent).detail));
  const rows = ["src/", "a.ts", ":2:3"];
  linkFiles({
    cols: 4, buffer: { active: { getLine: (y: number) => rows[y] && ({
      isWrapped: y > 0, getCell: (x: number) => ({ getWidth: () => 1, getChars: () => rows[y][x] })
    }) } },
    registerLinkProvider(provider: any) {
      provider.provideLinks(2, (links: any[]) => {
        assert.deepEqual(links[0].range.end, { x: 4, y: 3 });
        links[0].activate();
      });
    }
  } as any, "A");
  const { session } = setup();
  assert.equal(session.ask(""), false);
  session.ask("markiert");
  assert.deepEqual(result, [
    { projectPath: "A", path: "src/a.ts", line: 2, column: 3 },
    { version: 1, projectPath: "A", sessionId: "one", runId: null, text: "markiert" }
  ]);
});
