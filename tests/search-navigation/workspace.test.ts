import test from "node:test";
import assert from "node:assert/strict";
import { clean, emit, historyStack, openPlace, score, workspaceEvents } from "../../src/navigation/history.ts";

test("Synchronous workspace reply, isolated roots, location and file changes", () => {
  const target = new EventTarget();
  const controller = new AbortController();
  const roots = [{ id: "a", path: "C:/a", name: "same" }, { id: "b", path: "/b", name: "same" }];
  const place = { rootId: "b", path: "src/ä.ts", line: 2, column: 3 };
  const received: unknown[] = [];
  target.addEventListener("codlero:workspace-request", () => {
    emit(target, "workspace-changed", { version: 1, roots, activeRootId: "b" });
    emit(target, "location-changed", place);
    emit(target, "files-changed", { rootId: "a", changes: [{kind:"modified", path: place.path}] });
  });
  workspaceEvents(target, controller.signal, {
    workspace: (r, id) => received.push(r, id),
    location: p => received.push(p),
    files: (id, changes) => received.push(id, changes[0].path),
  });
  emit(target, "location-changed", { ...place, path: "../unsafe" });
  emit(target, "location-changed", { ...place, column: 0 });
  target.addEventListener("codlero:open-location", e => received.push((e as CustomEvent).detail));
  target.addEventListener("codlero:open-file", () => received.push("legacy"));
  openPlace(target, place, false);
  controller.abort();
  emit(target, "location-changed", place);
  assert.deepEqual(received, [roots, "b", place, "a", place.path, place]);
});

test("Missing, dirty and ambiguous replies block replacement", () => {
  const target = new EventTarget();
  assert.equal(clean(target, "a", "x"), false);
  target.addEventListener("codlero:dirty-query", e => {
    const d = (e as CustomEvent).detail;
    d.respond(d.rootId === "a" ? d.paths : []);
  });
  assert.equal(clean(target, "a", "x"), false);
  assert.equal(clean(target, "b", "x"), true);
  target.addEventListener("codlero:dirty-query", e => (e as CustomEvent).detail.respond([]));
  assert.equal(clean(target, "b", "x"), false);
});

test("Cursor updates, back, forward, branch, rename and deletion", () => {
  const history = historyStack(3);
  const a = { rootId: "a", path: "src/x", line: 1 };
  const b = { ...a, rootId: "b" };
  history.record(a);
  history.record({ ...a, line: 4 }, true);
  history.record(b);
  assert.equal(history.move(-1)?.line, 4);
  history.record(history.current);
  assert.deepEqual(history.move(1), b);
  history.move(-1);
  history.record({ ...a, line: 8 });
  assert.equal(history.can(1), false);
  history.change("a", "lib", "src");
  assert.equal(history.current.path, "lib/x");
  history.change("a", "lib");
  assert.equal(history.current, undefined);
});

test("Fuzzy matching favors filename, contiguous and Unicode matches", () => {
  assert.ok(score("lib/abc", "ABC") > score("abc/lib", "abc"));
  assert.ok(score("abc.ts", "abc") > score("axbxc.ts", "abc"));
  assert.ok(Number.isFinite(score("src/🚀Ä.ts", "🚀ä")));
  assert.equal(score("src/x", "xz"), -Infinity);
});
