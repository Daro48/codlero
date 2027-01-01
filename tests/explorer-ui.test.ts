import assert from "node:assert/strict";
import { test } from "node:test";
import { fileKind } from "../src/explorer-icons.ts";

test("Explorer und Tabs erkennen die letzte Dateiendung unabhängig von Großschreibung", () => {
  for (const [path,kind] of Object.entries({
    "src/view.TSX":"ts", "types.d.ts":"ts", "main.mjs":"js", "a.ts/theme.scss":"style",
    "foto.SVG":"image", "config.json":"data", "README.md":"docs", "src/main.rs":"code",
  })) {
    const icon = fileKind(path);
    assert.equal(icon?.[1],kind);
    assert.match(icon![2],/^M/);
  }
  assert.equal(fileKind("src.ts/README"),undefined);
  assert.equal(fileKind("datei.ts.bak"),undefined);
});
