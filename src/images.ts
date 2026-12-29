/// <reference types="vite/client" />
import { invoke } from "@tauri-apps/api/core";
import "./images.css";
import { MAX_IMAGE_BYTES, imageTypeOf, newId, pickImages, shrunkSize } from "./chat.ts";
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

/** Zeigt ein Bild groß. Ein Klick irgendwohin oder Escape schließt es wieder. */
function showLarge(url: string, label: string) {
  const dialog = make("dialog", "image-dialog");
  dialog.setAttribute("aria-label", label);
  const close = make("button", "image-close", "×");
  close.type = "button";
  close.title = "Schließen (Escape)";
  close.setAttribute("aria-label", "Bild schließen");
  const image = make("img");
  image.src = url;
  image.alt = label;
  dialog.append(image, close);

  // Escape soll nur das Bild schließen und nicht auch noch den Bereich dahinter.
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    finish();
  };
  // Das Ereignis close kommt verzögert, bis dahin würde das nächste Escape noch hier landen.
  const finish = () => {
    window.removeEventListener("keydown", onKey, true);
    dialog.close();
    dialog.remove();
  };
  window.addEventListener("keydown", onKey, true);
  dialog.addEventListener("click", finish);
  dialog.addEventListener("close", finish);
  document.body.append(dialog);
  dialog.showModal();
}

function thumbnail(url: string, label: string, onError?: () => void): HTMLElement {
  const node = button("", "image-thumb", () => showLarge(url, label));
  node.title = "Groß anzeigen";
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
  images.forEach(({ id }, index) => {
    const slot = make("div", "image-slot");
    const missing = () => slot.replaceChildren(make("span", "image-missing", "Bild nicht gefunden"));
    invoke<NewImage>("load_image", { chatId, id }).then(
      (image) => slot.replaceChildren(thumbnail(urlOf(image), `Bild ${index + 1} von ${images.length}`, missing)),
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
    const items = draft.images.map((image, index) => {
      const label = `Bild ${index + 1}`;
      const remove = button("×", "image-remove", () => {
        draft.images = draft.images.filter((other) => other !== image);
        draft.hint = "";
        refresh();
        message.focus();
      });
      remove.title = `${label} entfernen`;
      remove.setAttribute("aria-label", remove.title);
      const item = make("div", "image-slot");
      item.append(thumbnail(urlOf(image), label), remove);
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
