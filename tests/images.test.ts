import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_IMAGES, imageTypeOf, pickImages, shrunkSize } from "../src/chat.ts";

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

test("erkennt das Format an den Daten statt an der Endung", () => {
  const base64 = (bytes: number[]) => Buffer.from(bytes).toString("base64");
  assert.equal(imageTypeOf(base64([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])), "image/png");
  assert.equal(imageTypeOf(base64([0xff, 0xd8, 0xff, 0xe0])), "image/jpeg");
  assert.equal(imageTypeOf(Buffer.from("GIF89a..").toString("base64")), "image/gif");
  assert.equal(imageTypeOf(Buffer.from("RIFF....WEBP").toString("base64")), "image/webp");
  assert.equal(imageTypeOf(Buffer.from("BM......").toString("base64")), null);
  assert.equal(imageTypeOf(""), null);
});
