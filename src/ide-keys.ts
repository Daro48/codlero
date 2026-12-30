export function bindIdeKeys(signal: AbortSignal, search?: (replace: boolean) => void, saveAll?: () => void) {
  window.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.metaKey ||
        !event.ctrlKey || !event.shiftKey || document.querySelector("dialog[open]") ||
        (event.target instanceof Element && event.target.closest("#terminal-panel"))) return;
    const key = event.key.toLowerCase();
    const action = key === "s" ? saveAll :
      search && (key === "f" || key === "h") ? () => search(key === "h") : undefined;
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) action();
  }, { capture: true, signal });
}
