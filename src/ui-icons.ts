const paths = new Map<string, string>([
  ["arrow-up", "M12 21V3l-7 7m7-7 7 7"],
  ["replace", "M3 8h18l-5-5m5 13H3l5 5"],
  ["plus", "M5 12h14M12 5v14"],
  ["close", "M6 6l12 12M6 18L18 6"],
  ["search", "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6"],
  ["settings", "M10 2h4l1 3 2 1 3-.5 2 3.5-2 2v2l2 2-2 3.5-3-.5-2 1-1 3h-4l-1-3-2-1-3 .5L2 15l2-2v-2L2 9l2-3.5 3 .5 2-1zM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0"],
  ["files", "M8 3h8l5 5v9H8zM3 7v14h13M15 3v6h6"],
  ["folder", "M2 5h8l2 2h10v12H2z"],
  ["folder-open", "M3 19V5h7l2 2h8v3M3 19l3-9h16l-3 9z"],
  ["file", "M5 2h9l5 5v15H5zM14 2v6h5"],
  ["git", "M6 8a3 3 0 1 0 0-6 3 3 0 1 0 0 6v8m0 0a3 3 0 1 0 0 6 3 3 0 1 0 0-6M9 18q9 0 9-9m0 0a3 3 0 1 0 0-6 3 3 0 1 0 0 6"],
  ["terminal", "M3 6l6 6-6 6M12 18h9"],
  ["chat", "M3 4h18v13H9l-6 4z"],
  ["bot", "M4 7h16v13H4zM12 7V3h-2M9 12v2m6-2v2M2 12v3m20-3v3"],
  ["send", "M2 3l20 9-20 9 4-9zM6 12h16"],
  ["stop", "M5 5h14v14H5z"],
  ["play", "M6 3l15 9-15 9z"],
  ["copy", "M9 9h12v12H9zM15 6V3H3v12h3"],
  ["check", "M4 12l5 5L20 6"],
  ["chevron-down", "M6 9l6 6 6-6"],
  ["chevron-up", "M6 15l6-6 6 6"],
  ["chevron-right", "M9 6l6 6-6 6"],
  ["more", "M5 12h.2M12 12h.2M19 12h.2"],
  ["trash", "M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"],
  ["edit", "M3 21l1-5L17 3l4 4L8 20zM14 6l4 4"],
  ["refresh", "M20 4v6h-6M20 10a8 8 0 1 0 0 5"],
  ["warning", "M12 3l10 18H2zM12 10v4m0 3v.2"],
  ["error", "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M9 9l6 6m0-6-6 6"],
  ["info", "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 11v6m0-10v.2"],
  ["panel-left", "M2 4h20v16H2zM9 4v16"],
  ["panel-right", "M2 4h20v16H2zM15 4v16"],
  ["split", "M2 4h20v16H2zM12 4v16"],
  ["rows", "M2 4h20v16H2zM2 12h20"],
  ["sun", "M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1"],
  ["moon", "M20 15A9 9 0 0 1 9 3a9.3 9.3 0 1 0 11 12z"],
  ["image", "M3 3h18v18H3zM3 17l6-6 5 5 3-3 4 4M16 8h.2"],
  ["lock", "M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3"],
  ["user", "M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21a8 7 0 0 1 16 0"],
  ["pin", "M11 3h9v9l-3-1-5 5v4l-8-8h4l5-5zM8 16l-5 5"],
  ["key", "M12 12a6 6 0 1 1 2 2l-7 7H3v-4h3v-3h4zM17 7h.2"],
  ["eye", "M2 12Q12-4 22 12 12 28 2 12zM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0"],
  ["eye-off", "M3 3l18 18M9 5q7-2 13 7l-3 4M5 8l-3 4q6 9 14 6"],
  ["log-out", "M10 3H3v18h7M9 12h12l-5-5m5 5-5 5"],
  ["loader", "M21 12a9 9 0 1 1-9-9"],
  ["clock", "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 6v6l4 2"],
  ["tool", "M21 7a6 6 0 0 1-8 7l-7 7-3-3 7-7a6 6 0 0 1 7-8l-4 4 4 4z"],
  ["paperclip", "M21 11l-9 9a6 6 0 1 1-8-9l8-8a4 4 0 1 1 6 6l-9 9a2 2 0 0 1-3-3l9-9"],
  ["save", "M3 3h14l4 4v14H3zM8 3v6h8V3M7 21v-8h10v8"],
  ["save-all", "M7 2h11l4 4v11H7zM11 2v6h6V2M2 7v15h15"],
  ["undo", "M4 5v7h7M4 12q14-12 17 6"],
  ["file-plus", "M5 2h9l5 5v15H5zM9 14h6m-3-3v6"],
  ["folder-plus", "M2 5h8l2 2h10v12H2zM9 13h6m-3-3v6"],
  ["link", "M9 14l6-6M8 10l-4 4a4 4 0 0 0 6 6l4-4M10 8l4-4a4 4 0 0 1 6 6l-4 4"],
]);

const aliases = new Map<string, string>([
  ["x", "close"],
  ["circle-x", "error"],
  ["triangle-alert", "warning"],
  ["refresh-cw", "refresh"],
  ["pencil", "edit"],
  ["more-horizontal", "more"],
  ["agent", "bot"],
  ["alert", "warning"],
  ["message", "chat"],
  ["approve", "check"],
  ["reject", "close"],
  ["square", "stop"],
  ["columns", "split"],
]);

/** Dekoratives Symbol. Der umgebende Button trägt den zugänglichen Namen. */
export function icon(name: string, size = 16): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  const side = String(Number.isFinite(size) && size > 0 ? size : 16);
  for (const [key, value] of Object.entries({
    class: "codlero-icon", width: side, height: side, viewBox: "0 0 24 24",
    fill: "none", stroke: "currentColor", "stroke-width": "1.75",
    "stroke-linecap": "round", "stroke-linejoin": "round",
    "aria-hidden": "true", focusable: "false",
  })) svg.setAttribute(key, value);

  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", paths.get(aliases.get(name) ?? name) ?? paths.get("info")!);
  svg.append(path);
  return svg;
}
