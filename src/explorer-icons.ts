type Icon = (name: string, size?: number) => SVGSVGElement;
// In isolierten Worktrees kann das zentrale Symbolmodul noch fehlen.
const shared = import.meta.env
  ? import.meta.glob<{ icon: Icon }>("./ui-icons.ts", { eager: true })["./ui-icons.ts"]?.icon
  : undefined;

const paths = {
  save: "M4 3h13l4 4v14H3V3h1M8 3v6h8V3M7 21v-8h10v8",
  "save-all": "M3 7v14h14M7 3h10l4 4v10H7ZM11 3v5h5V3M11 17v-5h6v5",
  undo: "M9 5 3 11l6 6M3 11h11q7 0 7 8",
  columns: "M3 4h18v16H3ZM12 4v16",
  rows: "M3 4h18v16H3ZM3 12h18",
  square: "M4 4h16v16H4Z",
  play: "M6 4v16l14-8Z",
  pin: "M14 3l7 7-4 1-4 5v4l-9-9h4l5-4ZM9 15l-6 6",
  close: "M6 6l12 12M6 18 18 6",
  "chevron-right": "M9 5l7 7-7 7",
  "more-horizontal": "M5 12h.2M12 12h.2M19 12h.2",
  file: "M5 3h9l5 5v13H5ZM14 3v6h5",
};

function draw(d: string) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  for (const [key,value] of Object.entries({
    viewBox:"0 0 24 24", width:"16", height:"16", fill:"none", stroke:"currentColor",
    "stroke-width":"1.75", "stroke-linecap":"round", "stroke-linejoin":"round", "aria-hidden":"true",
  })) svg.setAttribute(key,value);
  const path = document.createElementNS(ns,"path");
  path.setAttribute("d",d);
  svg.append(path);
  return svg;
}

export function uiIcon(name: keyof typeof paths) {
  return shared?.(name,16) ?? draw(paths[name]);
}

export function panelIcon(name: string) {
  return shared?.(name,16);
}

const kinds = [
  [/\.tsx?$/i, "ts", "M2 6h10M7 6v12M21 7q-7-3-7 2c0 4 7 2 7 6q0 5-7 2"],
  [/\.[cm]?jsx?$/i, "js", "M9 6v9q0 6-6 2M21 7q-7-3-7 2c0 4 7 2 7 6q0 5-7 2"],
  [/\.(jsonc?|toml|ya?ml)$/i, "data", "M9 3Q6 3 6 6v3q0 3-3 3 3 0 3 3v3q0 3 3 3M15 3q3 0 3 3v3q0 3 3 3-3 0-3 3v3q0 3-3 3"],
  [/\.(s?css|less)$/i, "style", "M10 3 6 21M18 3l-4 18M4 9h17M3 15h17"],
  [/\.(png|svg|jpe?g|gif|webp)$/i, "image", "M3 4h18v16H3ZM3 17l6-6 5 5 3-3 4 4M16 8h1"],
  [/\.mdx?$/i, "docs", "M2 18V6l5 7 5-7v12M18 6v12m-3-4 3 4 4-4"],
  [/\.(html?|vue|svelte|rs|py|go|java|cpp|c|cs|php|sh|ps1)$/i, "code", "M7 7l-5 5 5 5M17 7l5 5-5 5M14 4l-4 16"],
] as const;

export function fileKind(name: string) {
  return kinds.find(([pattern]) => pattern.test(name));
}

export function fileIcon(name: string) {
  const kind = fileKind(name);
  const svg = kind ? draw(kind[2]) : uiIcon("file");
  svg.classList.add("files-icon");
  if (kind) svg.dataset.kind = kind[1];
  return svg;
}
