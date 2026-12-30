import assert from "node:assert/strict";
import { test } from "node:test";
import { ZOOM_STEPS, createWheelSteps, createZoomQueue, nextZoom, savedZoom, zoomKey } from "../src/zoom-steps.ts";

const press = (key: string, changes: Partial<Parameters<typeof zoomKey>[0]> = {}) => ({
  key,
  ctrlKey: true,
  altKey: false,
  metaKey: false,
  ...changes,
});

test("geht Stufe für Stufe hoch und runter und bleibt an den Grenzen stehen", () => {
  for (const [index, step] of ZOOM_STEPS.entries()) {
    assert.equal(nextZoom(step, "in"), ZOOM_STEPS[index + 1] ?? 200);
    assert.equal(nextZoom(step, "out"), ZOOM_STEPS[index - 1] ?? 50);
    assert.equal(nextZoom(step, "reset"), 100);
  }
});

test("ungültige gespeicherte Werte gelten als 100 %", () => {
  for (const step of ZOOM_STEPS) assert.equal(savedZoom(String(step)), step);
  for (const value of [null, "", "abc", "0", "-50", "101", "1000", "NaN", "Infinity", "125 %"]) {
    assert.equal(savedZoom(value), 100, String(value));
  }
});

test("erkennt die Tasten nur mit Strg und nie mit AltGr", () => {
  assert.equal(zoomKey(press("+")), "in");
  assert.equal(zoomKey(press("=")), "in");
  assert.equal(zoomKey(press("-")), "out");
  assert.equal(zoomKey(press("0")), "reset");
  for (const key of ["n", "k", "1", "Insert", "Control", "ö"]) assert.equal(zoomKey(press(key)), null, key);
  for (const key of ["+", "=", "-", "0"]) {
    assert.equal(zoomKey(press(key, { ctrlKey: false })), null, key);
    assert.equal(zoomKey(press(key, { altKey: true })), null, key);
    assert.equal(zoomKey(press(key, { metaKey: true })), null, key);
  }
});

test("jede Raste am Mausrad ist eine Stufe, auch schnell hintereinander", () => {
  const wheel = createWheelSteps();
  assert.deepEqual(
    [wheel(-100, 0), wheel(-100, 10), wheel(100, 20), wheel(300, 30)],
    ["in", "in", "out", "out"],
  );
});

test("ein Wisch auf dem Touchpad geht nur wenige Stufen weit", () => {
  const wheel = createWheelSteps();
  let steps = 0;
  // Eine halbe Sekunde lang alle 10 ms ein kleiner Schritt, zusammen 1000 Pixel.
  for (let time = 0; time < 500; time += 10) if (wheel(-20, time)) steps++;
  assert.ok(steps >= 2 && steps <= 4, `${steps} Stufen`);
});

test("kleine Schritte zählen nach Pause oder Richtungswechsel neu", () => {
  const wheel = createWheelSteps();
  assert.equal(wheel(-50, 0), null);
  assert.equal(wheel(-50, 1000), null);
  assert.equal(wheel(50, 1010), null);
  assert.equal(wheel(20, 1020), "out");
  assert.equal(wheel(0, 1030), null);
});

/** Stellt den Zoom erst ein, wenn der Test es erlaubt. */
function setup() {
  const calls: number[] = [];
  const applied: number[] = [];
  const errors: unknown[] = [];
  const waiting: { resolve: () => void; reject: (err: unknown) => void }[] = [];
  const queue = createZoomQueue({
    apply: (percent) => {
      calls.push(percent);
      return new Promise<void>((resolve, reject) => waiting.push({ resolve, reject }));
    },
    onApplied: (percent) => applied.push(percent),
    onError: (err) => errors.push(err),
  });
  const settle = async (err?: unknown) => {
    const next = waiting.shift()!;
    if (err) next.reject(err);
    else next.resolve();
    await new Promise((resolve) => setImmediate(resolve));
  };
  return { queue, calls, applied, errors, settle };
}

test("stellt den Zoom nacheinander ein, der letzte Wunsch gewinnt", async () => {
  const { queue, calls, applied, settle } = setup();
  void queue.step("in");
  void queue.step("in");
  void queue.step("in");
  assert.deepEqual(calls, [110]);
  await settle();
  assert.deepEqual(calls, [110, 150]);
  await settle();
  assert.deepEqual(applied, [110, 150]);
  void queue.step("out");
  assert.deepEqual(calls, [110, 150, 125]);
});

test("nach einem Fehler geht es beim alten Stand weiter", async () => {
  const { queue, calls, applied, errors, settle } = setup();
  void queue.request(125);
  await settle();
  void queue.step("in");
  await settle("kaputt");
  assert.deepEqual(errors, ["kaputt"]);
  assert.deepEqual(applied, [125]);
  void queue.step("in");
  assert.deepEqual(calls, [125, 150, 150]);
});

test("ein Fehler verwirft keinen neueren Wunsch", async () => {
  const { queue, calls, applied, settle } = setup();
  void queue.request(110);
  void queue.request(80);
  await settle("kaputt");
  await settle();
  assert.deepEqual(calls, [110, 80]);
  assert.deepEqual(applied, [80]);
});
