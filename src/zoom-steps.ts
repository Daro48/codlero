/** Reine Logik für den Zoom, ohne DOM und ohne Tauri. Die Bedienung steht in zoom.ts. */

/** Stufen in Prozent. */
export const ZOOM_STEPS = [50, 67, 80, 90, 100, 110, 125, 150, 175, 200];
export const DEFAULT_ZOOM = 100;

export type ZoomAction = "in" | "out" | "reset";

/** Der Wert aus der Ablage. Fehlt er oder ist er keine Stufe, gelten 100 %. */
export function savedZoom(value: string | null): number {
  const percent = Number(value);
  return ZOOM_STEPS.includes(percent) ? percent : DEFAULT_ZOOM;
}

/** Die Stufe nach einer Aktion. An den Grenzen bleibt sie gleich. */
export function nextZoom(percent: number, action: ZoomAction): number {
  if (action === "reset") return DEFAULT_ZOOM;
  if (action === "in") return ZOOM_STEPS.find((step) => step > percent) ?? percent;
  return ZOOM_STEPS.findLast((step) => step < percent) ?? percent;
}

/**
 * Erkennt Strg+Plus, Strg+Minus und Strg+0, auch auf dem Ziffernblock.
 * AltGr meldet sich als Strg+Alt und schreibt Zeichen, deshalb bleibt es frei.
 */
export function zoomKey(press: Pick<KeyboardEvent, "key" | "ctrlKey" | "altKey" | "metaKey">): ZoomAction | null {
  if (!press.ctrlKey || press.altKey || press.metaKey) return null;
  // Auf US-Tastaturen liegt das Plus über dem Gleichheitszeichen.
  if (press.key === "+" || press.key === "=") return "in";
  if (press.key === "-") return "out";
  return press.key === "0" ? "reset" : null;
}

/** So viele Pixel ergeben eine Stufe. Eine Raste am Mausrad liefert rund 100. */
const WHEEL_STEP = 60;
/** Kleine Schritte vom Touchpad ergeben höchstens in diesem Abstand eine Stufe, in Millisekunden. */
const WHEEL_GAP = 120;
/** Nach dieser Pause beginnt ein neuer Wisch. */
const WHEEL_PAUSE = 300;

/**
 * Macht aus Bewegungen am Mausrad einzelne Stufen. Eine Raste der Maus zählt sofort, kleine Schritte
 * vom Touchpad werden gesammelt. So springt ein Wisch nicht durch alle Stufen.
 */
export function createWheelSteps(): (pixels: number, time: number) => ZoomAction | null {
  let sum = 0;
  let lastMove = -Infinity;
  let lastStep = -Infinity;

  return (pixels, time) => {
    if (time - lastMove > WHEEL_PAUSE || sum * pixels < 0) sum = 0;
    lastMove = time;
    const notch = Math.abs(pixels) >= WHEEL_STEP;
    // Was direkt nach einer Stufe noch nachläuft, verfällt.
    if (!notch && time - lastStep < WHEEL_GAP) return null;
    sum += pixels;
    if (Math.abs(sum) < WHEEL_STEP) return null;
    const action = sum < 0 ? "in" : "out";
    sum = 0;
    lastStep = time;
    return action;
  };
}

type QueueOptions = {
  /** Stellt den Zoom wirklich ein. */
  apply: (percent: number) => Promise<void>;
  /** Der neue Zoom gilt. */
  onApplied: (percent: number) => void;
  onError: (err: unknown) => void;
};

/**
 * Stellt den Zoom nacheinander ein. Kommen währenddessen neue Wünsche, zählt nur der letzte.
 * Nach einem Fehler gilt wieder der letzte Stand, der geklappt hat.
 */
export function createZoomQueue({ apply, onApplied, onError }: QueueOptions) {
  let applied = DEFAULT_ZOOM;
  let wanted = DEFAULT_ZOOM;
  let running = false;

  async function request(percent: number): Promise<void> {
    wanted = percent;
    if (running) return;
    running = true;
    try {
      let target: number;
      do {
        target = wanted;
        try {
          await apply(target);
          applied = target;
          onApplied(target);
        } catch (err) {
          onError(err);
          if (wanted === target) target = wanted = applied;
        }
      } while (wanted !== target);
    } finally {
      running = false;
    }
  }

  return {
    request,
    /** Rechnet vom letzten Wunsch aus, damit schnelle Tastendrücke nicht verloren gehen. */
    step: (action: ZoomAction) => request(nextZoom(wanted, action)),
  };
}
