import assert from "node:assert/strict";
import { test } from "node:test";
import { observeTheme } from "../src/editor-theme.ts";

test("Beide Monaco-Ansichten teilen die Theme-Beobachtung bis zum letzten dispose", () => {
  const themes = new Map();
  let update, active, stopped = 0;
  const root = {dataset:{theme:"light"}};
  Object.assign(globalThis, {
    document:{documentElement:root},
    MutationObserver:class {
      constructor(fn) { update = fn; }
      observe() {}
      disconnect() { stopped++; }
    },
  });
  const monaco = {editor:{
    defineTheme(name,config) { themes.set(name,config); },
    setTheme(name) { active = name; },
  }};
  try {
    const a = observeTheme(monaco), b = observeTheme(monaco);
    assert.equal(a.name,"codlero-light");
    assert.equal(themes.size,2);
    for (const {rules,colors} of themes.values()) {
      assert.ok(rules.some(rule => rule.token === "keyword"));
      assert.notEqual(colors["editorLineNumber.foreground"],colors["editorLineNumber.activeForeground"]);
      assert.notEqual(colors["editor.selectionBackground"],colors["editor.inactiveSelectionBackground"]);
    }
    a.dispose();
    assert.equal(stopped,0);
    root.dataset.theme = "dark";
    update();
    assert.equal(active,"codlero-dark");
    b.dispose();
    assert.equal(stopped,1);
  } finally {
    Reflect.deleteProperty(globalThis,"document");
    Reflect.deleteProperty(globalThis,"MutationObserver");
  }
});
