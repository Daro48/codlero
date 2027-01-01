import test from "node:test";
import assert from "node:assert/strict";
import { createDialog } from "../src/ui-dialogs.ts";

test("Kontenfenster isoliert Tasten, begrenzt Tab und gibt Fokus zurück", () => {
  const handlers = new Map();
  const doc = { activeElement: null, querySelector: () => null, createElement: control };
  function control() {
    return {
      open: false, hidden: true, dataset: {},
      setAttribute() {}, append() {}, before() {},
      getClientRects: () => [1],
      focus() { doc.activeElement = this; },
      showModal() { this.open = true; },
      close() { this.open = false; },
      addEventListener(type, fn) { handlers.set(type, fn); },
      querySelectorAll: () => [first, last],
    };
  }
  const trigger = control(), panel = control(), first = control(), last = control();
  const original = globalThis.document;
  try {
    globalThis.document = doc;
    globalThis.HTMLElement = Object;
    trigger.focus();
    const show = createDialog(panel, trigger, "Konten");
    show(true);
    assert.equal(panel.hidden, false);
    last.focus();
    show(true);
    function press(key, shiftKey = false) {
      let stopped = false, prevented = false;
      handlers.get("keydown")({ key, shiftKey, stopPropagation() { stopped = true; }, preventDefault() { prevented = true; } });
      assert.ok(stopped);
      return prevented;
    }
    assert.equal(press("Enter"), false);
    assert.ok(press("Tab"));
    assert.notEqual(doc.activeElement, last);
    assert.ok(press("Tab", true));
    assert.equal(doc.activeElement, last);
    assert.ok(press("Escape"));
    assert.equal(panel.hidden, true);
    assert.equal(doc.activeElement, trigger);
  } finally {
    delete globalThis.HTMLElement;
    if (original) globalThis.document = original;
    else delete globalThis.document;
  }
});
