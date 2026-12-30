import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAX_IMAGES,
  exceeds,
  imageTypeOf,
  nextImage,
  pickImages,
  scrollToKeep,
  shrunkSize,
} from "../src/chat.ts";

const file = (name: string, type = "image/png") => ({ name, type });

test("nimmt nur erlaubte Bildformate an und nennt die anderen", () => {
  const files = [file("a.png"), file("b.jpg", "image/jpeg"), file("c.webp", "image/webp"), file("d.gif", "image/gif")];
  assert.deepEqual(pickImages(files, 0), { accepted: files, hint: "" });

  const { accepted, hint } = pickImages([file("a.png"), file("e.svg", "image/svg+xml"), file("Ordner", "")], 0);
  assert.deepEqual(accepted, [file("a.png")]);
  assert.match(hint, /„e\.svg“, „Ordner“.*PNG, JPEG, WebP oder GIF/);
});

test("begrenzt die Bilder pro Nachricht und zählt vorhandene mit", () => {
  const files = [file("a.png"), file("b.png"), file("c.png")];
  assert.equal(pickImages(files, MAX_IMAGES - 3).hint, "");

  const some = pickImages(files, MAX_IMAGES - 2);
  assert.deepEqual(some.accepted, files.slice(0, 2));
  assert.match(some.hint, /Mehr als 5 Bilder/);
  // Nach einem Fehler beim Senden können es kurz mehr als erlaubt sein.
  assert.deepEqual(pickImages(files, MAX_IMAGES + 1).accepted, []);
});

test("verkleinert nur Bilder über 2000 Pixel und behält das Seitenverhältnis", () => {
  assert.equal(shrunkSize(2000, 1000), null);
  assert.equal(shrunkSize(1, 1), null);
  assert.deepEqual(shrunkSize(4000, 3000), { width: 2000, height: 1500 });
  assert.deepEqual(shrunkSize(1000, 2500), { width: 800, height: 2000 });
  assert.deepEqual(shrunkSize(1, 30000), { width: 1, height: 2000 });
});

test("schaltet nur Bilder um, die nicht ganz auf die Fläche passen", () => {
  const area = { width: 500, height: 400 };
  assert.equal(exceeds({ width: 500, height: 400 }, area), false);
  assert.equal(exceeds({ width: 501, height: 10 }, area), true);
  assert.equal(exceeds({ width: 10, height: 401 }, area), true);
  // Solange das Bild lädt, hat es noch keine Größe.
  assert.equal(exceeds({ width: 0, height: 0 }, area), false);
});

test("blättert an den Enden herum und überspringt Bilder, die fehlen", () => {
  const all = [true, true, true];
  assert.equal(nextImage(all, 0, 1), 1);
  assert.equal(nextImage(all, 2, 1), 0);
  assert.equal(nextImage(all, 0, -1), 2);

  const some = [false, true, false, true, false];
  assert.equal(nextImage(some, 1, 1), 3);
  assert.equal(nextImage(some, 3, 1), 1);
  assert.equal(nextImage(some, 1, -1), 3);
});

test("bleibt beim Blättern stehen, wenn es kein anderes Bild gibt", () => {
  for (const step of [1, -1] as const) {
    assert.equal(nextImage([true], 0, step), 0);
    assert.equal(nextImage([false, true, false], 1, step), 1);
    assert.equal(nextImage([], 0, step), 0);
  }
});

test("hält beim Umschalten den Bildpunkt unter der Maus fest", () => {
  const fitted = { left: 100, top: 50, width: 400, height: 200 };
  const original = { left: 20, top: 20, width: 2000, height: 1000 };
  // Ein Viertel von links und die Mitte von oben liegen im Original bei 520 und 520.
  assert.deepEqual(scrollToKeep({ x: 200, y: 150 }, fitted, original), { x: 320, y: 370 });
  assert.deepEqual(scrollToKeep({ x: 100, y: 50 }, fitted, original), { x: -80, y: -30 });
  assert.deepEqual(scrollToKeep({ x: 500, y: 250 }, fitted, original), { x: 1520, y: 770 });
  assert.deepEqual(scrollToKeep({ x: 200, y: 150 }, fitted, fitted), { x: 0, y: 0 });
});

test("rechnet auch neben dem Bild und ohne Größe mit gültigen Werten", () => {
  const box = { left: 100, top: 100, width: 100, height: 100 };
  const large = { left: 0, top: 0, width: 1000, height: 1000 };
  assert.deepEqual(scrollToKeep({ x: 0, y: 900 }, box, large), { x: 0, y: 100 });
  assert.deepEqual(scrollToKeep({ x: 10, y: 10 }, { ...box, width: 0, height: 0 }, large), { x: 490, y: 490 });
});

test("erkennt das Format an den Daten statt an der Endung", () => {
  const base64 = (bytes: number[]) => Buffer.from(bytes).toString("base64");
  assert.equal(imageTypeOf(base64([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])), "image/png");
  assert.equal(imageTypeOf(base64([0xff, 0xd8, 0xff, 0xe0])), "image/jpeg");
  assert.equal(imageTypeOf(Buffer.from("GIF89a..").toString("base64")), "image/gif");
  assert.equal(imageTypeOf(Buffer.from("RIFF....WEBP").toString("base64")), "image/webp");
  assert.equal(imageTypeOf(Buffer.from("BM......").toString("base64")), null);
  assert.equal(imageTypeOf(""), null);
});
