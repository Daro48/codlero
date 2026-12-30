/// <reference types="vite/client" />
import { invoke } from "@tauri-apps/api/core";
import "./images.css";
import {
  MAX_IMAGE_BYTES,
  exceeds,
  imageTypeOf,
  newId,
  nextImage,
  pickImages,
  scrollToKeep,
  shrunkSize,
} from "./chat.ts";
import type { ImageRef } from "./types.ts";
import { button, make } from "./view.ts";

/** Ein Bild mit seinen Daten als Base64. */
export type NewImage = ImageRef & { data: string };

/** Was in einem Chat noch nicht gesendet ist. */
type Draft = { images: NewImage[]; loading: number; hint: string };

// Die CSP erlaubt data:, aber kein blob:.
const urlOf = ({ mimeType, data }: Pick<NewImage, "mimeType" | "data">) => `data:${mimeType};base64,${data}`;

// --- Bilder vorbereiten ---

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function shrink(bitmap: ImageBitmap, size: { width: number; height: number }, type: string): Promise<Blob | null> {
  const canvas = Object.assign(make("canvas"), size);
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, 0, 0, size.width, size.height);
  const encode = (as: string) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, as, 0.9));
  // GIF kann der Canvas nicht schreiben, daraus wird ein PNG. Fotos sind als PNG oft zu groß, dann hilft WebP.
  const blob = await encode(type);
  return blob && blob.size > MAX_IMAGE_BYTES ? encode("image/webp") : blob;
}

async function prepare(file: File): Promise<NewImage> {
  const unreadable = `„${file.name}“ lässt sich nicht als Bild lesen.`;
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) throw new Error(unreadable);
  const size = shrunkSize(bitmap.width, bitmap.height);
  const blob = size ? await shrink(bitmap, size, file.type) : file;
  bitmap.close();
  if (!blob) throw new Error(unreadable);
  if (blob.size > MAX_IMAGE_BYTES) throw new Error(`„${file.name}“ ist größer als 5 MB.`);
  const data = await toBase64(blob);
  const mimeType = imageTypeOf(data);
  if (!mimeType) throw new Error(unreadable);
  return { id: newId(), mimeType, data };
}

export async function saveImages(chatId: string, images: NewImage[]) {
  await Promise.all(images.map(({ id, mimeType, data }) => invoke("save_image", { chatId, id, mimeType, data })));
}

// --- Anzeige ---

type Slide = { url: string; label: string };

/** Bilder, zwischen denen man groß blättern kann. `null` steht für eins, das noch lädt oder fehlt. */
type Album = {
  slides: (Slide | null)[];
  /** Ist gesetzt, solange die große Ansicht offen ist, und zeigt ihr nachgeladene Bilder an. */
  changed?: () => void;
};

/** Ab so vielen Pixeln gilt eine Bewegung mit gedrückter Maus als Ziehen und nicht mehr als Klick. */
const DRAG_START = 4;

/**
 * Zeigt ein Bild groß. Ein Klick darauf wechselt zwischen eingepasst und Originalgröße, ein Klick daneben
 * oder Escape schließt die Ansicht. Danach bekommt `opener` den Fokus zurück.
 */
function showLarge(album: Album, start: number, opener: HTMLElement) {
  let current = start;
  const dialog = make("dialog", "image-dialog");
  const stage = make("div", "image-stage");
  const image = make("img");
  image.draggable = false;
  stage.append(image);

  const control = (text: string, className: string, label: string, key: string, onClick: () => void) => {
    const node = button(text, `image-control ${className}`, onClick);
    node.title = `${label} (${key})`;
    node.setAttribute("aria-label", label);
    return node;
  };
  const close = control("×", "image-close", "Bild schließen", "Escape", () => finish());
  close.autofocus = true;
  const previous = control("‹", "image-previous", "Vorheriges Bild", "Pfeil links", () => browse(-1));
  const next = control("›", "image-next", "Nächstes Bild", "Pfeil rechts", () => browse(1));
  const count = make("div", "image-count");
  // Vorleseprogramme sagen damit beim Blättern an, welches Bild zu sehen ist.
  count.setAttribute("role", "status");
  dialog.append(stage, close, previous, next, count);

  const canBrowse = () => album.slides.filter(Boolean).length > 1;

  function updateBrowsing() {
    for (const node of [previous, next, count]) node.hidden = !canBrowse();
    count.textContent = `${current + 1} von ${album.slides.length}`;
  }

  /** Prüft, ob es etwas umzuschalten gibt. Das ändert sich mit dem Bild, dem Fenster und dem Zoom der App. */
  function updateSize() {
    const natural = { width: image.naturalWidth, height: image.naturalHeight };
    const larger = exceeds(natural, { width: stage.offsetWidth, height: stage.offsetHeight });
    dialog.classList.toggle("image-zoomable", larger);
    if (!larger) dialog.classList.remove("image-original");
  }

  function show(index: number) {
    const slide = album.slides[index];
    if (!slide) return;
    current = index;
    dialog.classList.remove("image-original");
    dialog.setAttribute("aria-label", slide.label);
    image.src = slide.url;
    image.alt = slide.label;
    updateBrowsing();
  }

  function browse(step: 1 | -1) {
    const index = nextImage(album.slides.map(Boolean), current, step);
    if (index !== current) show(index);
  }

  function toggleSize(point: { x: number; y: number }) {
    if (!dialog.classList.contains("image-zoomable")) return;
    const before = image.getBoundingClientRect();
    dialog.classList.toggle("image-original");
    const { x, y } = scrollToKeep(point, before, image.getBoundingClientRect());
    stage.scrollBy(x, y);
  }

  /** Wo die Maus zuletzt gedrückt wurde. `null` heißt, auf einem Knopf oder mit einer anderen Taste. */
  let press: { x: number; y: number; left: number; top: number; pans: boolean; moved: boolean } | null = null;

  dialog.addEventListener("pointerdown", (event) => {
    const { target, clientX: x, clientY: y } = event;
    const onImage = target === image;
    press = null;
    if (event.button !== 0 || (!onImage && target !== stage && target !== dialog)) return;
    // Mit dem Finger verschiebt der Browser den Ausschnitt selbst.
    const pans = onImage && event.pointerType !== "touch";
    press = { x, y, left: stage.scrollLeft, top: stage.scrollTop, pans, moved: false };
  });
  dialog.addEventListener("pointermove", (event) => {
    if (!press || !(event.buttons & 1)) return;
    const x = event.clientX - press.x;
    const y = event.clientY - press.y;
    if (!press.moved && Math.hypot(x, y) < DRAG_START) return;
    // So geht das Ziehen auch weiter, wenn die Maus das Bild oder das Fenster verlässt.
    if (!press.moved && press.pans) image.setPointerCapture(event.pointerId);
    press.moved = true;
    if (press.pans) stage.scrollTo(press.left - x, press.top - y);
  });
  dialog.addEventListener("click", (event) => {
    // Nach dem Ziehen kommt auch noch ein Klick, der nichts auslösen soll.
    if (!press || press.moved) return;
    if (event.target === image) toggleSize({ x: event.clientX, y: event.clientY });
    else if (event.target === stage || event.target === dialog) finish();
  });

  const onKey = (event: KeyboardEvent) => {
    const plain = !event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey;
    const step = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : null;
    if (step && plain && canBrowse()) {
      event.preventDefault();
      event.stopPropagation();
      browse(step);
      return;
    }
    // Escape soll nur das Bild schließen und nicht auch noch den Bereich dahinter.
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    finish();
  };
  const resized = new ResizeObserver(updateSize);
  // Das Ereignis close kommt verzögert, bis dahin würde das nächste Escape noch hier landen.
  const finish = () => {
    window.removeEventListener("keydown", onKey, true);
    dialog.removeEventListener("close", finish);
    resized.disconnect();
    album.changed = undefined;
    dialog.close();
    dialog.remove();
    if (opener.isConnected) opener.focus();
  };
  window.addEventListener("keydown", onKey, true);
  dialog.addEventListener("close", finish);
  image.addEventListener("load", updateSize);
  resized.observe(stage);
  album.changed = updateBrowsing;
  show(start);
  document.body.append(dialog);
  dialog.showModal();
}

function thumbnail(album: Album, index: number, { url, label }: Slide, onError?: () => void): HTMLElement {
  const node = button("", "image-thumb", () => showLarge(album, index, node));
  node.title = "Groß anzeigen";
  node.setAttribute("aria-label", `${label} groß anzeigen`);
  const image = make("img");
  image.src = url;
  image.alt = label;
  image.draggable = false;
  if (onError) image.addEventListener("error", onError);
  node.append(image);
  return node;
}

/** Die Bilder einer gesendeten Nachricht. Sie haben eine feste Größe, damit beim Laden nichts springt. */
export function imageGallery(chatId: string, images: ImageRef[]): HTMLElement {
  const root = make("div", "image-gallery");
  const album: Album = { slides: images.map(() => null) };
  images.forEach(({ id }, index) => {
    const slot = make("div", "image-slot");
    const put = (slide: Slide | null) => {
      album.slides[index] = slide;
      album.changed?.();
    };
    const missing = () => {
      put(null);
      slot.replaceChildren(make("span", "image-missing", "Bild nicht gefunden"));
    };
    invoke<NewImage>("load_image", { chatId, id }).then(
      (image) => {
        const slide = { url: urlOf(image), label: `Bild ${index + 1} von ${images.length}` };
        put(slide);
        slot.replaceChildren(thumbnail(album, index, slide, missing));
      },
      (err) => {
        console.error(err);
        missing();
      },
    );
    root.append(slot);
  });
  return root;
}

// --- Eingabe ---

type Parts = {
  message: HTMLTextAreaElement;
  previews: HTMLElement;
  hint: HTMLElement;
  addButton: HTMLButtonElement;
  picker: HTMLInputElement;
  /** Hier lassen sich Bilder ablegen, `dropMark` zeigt das beim Ziehen an. */
  dropArea: HTMLElement;
  dropMark: HTMLElement;
};

/** Noch nicht gesendete Bilder je Chat. Alle Eingabefelder teilen sie sich, denn ein Chat kann den Bereich wechseln. */
const drafts = new Map<string, Draft>();
const inputs = new Set<{ chatId: () => string; refresh: () => void }>();

function draftOf(chatId: string): Draft {
  const draft = drafts.get(chatId) ?? { images: [], loading: 0, hint: "" };
  drafts.set(chatId, draft);
  return draft;
}

/** Zeichnet die Vorschau dort neu, wo der Chat gerade offen ist. */
function redraw(chatId: string) {
  for (const input of inputs) if (input.chatId() === chatId) input.refresh();
}

/** Legt Bilder nach einem Fehler wieder in ihren Chat zurück. */
export function putBackImages(chatId: string, images: NewImage[]) {
  draftOf(chatId).images.unshift(...images);
  redraw(chatId);
}

export const forgetImages = (chatId: string) => void drafts.delete(chatId);

const hasFiles = (event: DragEvent) => Boolean(event.dataTransfer?.types.includes("Files"));

/** Fängt Dateien ab, die neben einem Chat landen. Sonst ersetzt eine davon die ganze Oberfläche. */
export function blockStrayDrops() {
  window.addEventListener("dragover", (event) => {
    if (!hasFiles(event) || event.defaultPrevented) return;
    event.preventDefault();
    event.dataTransfer!.dropEffect = "none";
  });
  window.addEventListener("drop", (event) => {
    if (hasFiles(event)) event.preventDefault();
  });
}

/** Nimmt Bilder aus Zwischenablage, Dateiauswahl und Hineinziehen an, für jeden Chat getrennt. */
export function createImageInput(parts: Parts, context: { chatId: () => string }) {
  const { message, previews, hint, addButton, picker, dropArea, dropMark } = parts;

  const currentDraft = () => draftOf(context.chatId());

  /** Zeichnet die Vorschau des offenen Chats. */
  function refresh() {
    const draft = currentDraft();
    const slides = draft.images.map((image, index) => ({ url: urlOf(image), label: `Bild ${index + 1}` }));
    const album: Album = { slides };
    const items = draft.images.map((image, index) => {
      const { label } = slides[index];
      const remove = button("×", "image-remove", () => {
        draft.images = draft.images.filter((other) => other !== image);
        draft.hint = "";
        refresh();
        message.focus();
      });
      remove.title = `${label} entfernen`;
      remove.setAttribute("aria-label", remove.title);
      const item = make("div", "image-slot");
      item.append(thumbnail(album, index, slides[index]), remove);
      return item;
    });
    for (let i = 0; i < draft.loading; i++) items.push(make("div", "image-slot image-loading", "Lädt …"));
    previews.replaceChildren(...items);
    previews.hidden = items.length === 0;
    hint.textContent = draft.hint;
    hint.hidden = !draft.hint;
  }

  async function add(files: File[]) {
    // Bis die Bilder fertig sind, kann hier ein anderer Chat offen sein. Sie gehören trotzdem zu diesem.
    const chatId = context.chatId();
    const draft = draftOf(chatId);
    const picked = pickImages(files, draft.images.length + draft.loading);
    draft.hint = picked.hint;
    draft.loading += picked.accepted.length;
    refresh();
    for (const result of await Promise.allSettled(picked.accepted.map(prepare))) {
      draft.loading--;
      if (result.status === "fulfilled") draft.images.push(result.value);
      else draft.hint = `${draft.hint} ${result.reason instanceof Error ? result.reason.message : result.reason}`.trim();
    }
    redraw(chatId);
  }

  message.addEventListener("paste", (event) => {
    const files = [...(event.clipboardData?.files ?? [])];
    // Office legt zu kopiertem Text auch ein Bild davon ab, gemeint ist dann der Text.
    if (files.length === 0 || event.clipboardData?.getData("text/plain")) return;
    event.preventDefault();
    void add(files);
  });

  addButton.addEventListener("click", () => picker.click());
  picker.addEventListener("change", () => {
    const files = [...(picker.files ?? [])];
    // Sonst meldet der Browser dieselbe Datei beim nächsten Mal nicht mehr.
    picker.value = "";
    message.focus();
    void add(files);
  });

  dropArea.addEventListener("dragover", (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dropMark.hidden = false;
    event.dataTransfer!.dropEffect = "copy";
  });
  dropArea.addEventListener("dragleave", (event) => {
    // Kommt auch beim Wechsel zwischen Elementen im Bereich.
    if (!dropArea.contains(event.relatedTarget as Node | null)) dropMark.hidden = true;
  });
  dropArea.addEventListener("drop", (event) => {
    dropMark.hidden = true;
    if (!hasFiles(event)) return;
    event.preventDefault();
    message.focus();
    void add([...event.dataTransfer!.files]);
  });

  const input = { chatId: context.chatId, refresh };
  inputs.add(input);

  return {
    refresh,
    detach: () => void inputs.delete(input),
    /** Ob im offenen Chat Bilder auf das Senden warten. */
    hasImages: () => currentDraft().images.length + currentDraft().loading > 0,
    /** Ob alle Bilder fertig vorbereitet sind. Wenn nicht, steht das danach am Eingabefeld. */
    ready(): boolean {
      const draft = currentDraft();
      if (draft.loading === 0) return true;
      draft.hint = "Die Bilder werden noch vorbereitet. Bitte sende gleich noch einmal.";
      refresh();
      return false;
    },
    /** Holt die Bilder des offenen Chats zum Senden ab. */
    take(): NewImage[] {
      const { images } = currentDraft();
      drafts.delete(context.chatId());
      refresh();
      return images;
    },
  };
}
