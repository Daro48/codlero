/** Native Modalität sperrt die IDE hinter dem Dialog auch für Tastaturaktionen. */
export function createDialog(panel: HTMLElement, trigger: HTMLButtonElement, title: string) {
  const dialog = document.createElement("dialog");
  dialog.dataset.testid = "ui-dialog";
  dialog.className = "settings-dialog";
  const header = document.createElement("header");
  const heading = document.createElement("h2");
  heading.id = panel.id + "-title";
  heading.textContent = title;
  dialog.setAttribute("aria-labelledby", heading.id);
  trigger.setAttribute("aria-haspopup", "dialog");
  const close = document.createElement("button");
  close.type = "button";
  close.textContent = "Schließen";
  close.title = "Schließen (Esc)";
  close.autofocus = true;
  header.append(heading, close);
  panel.before(dialog);
  dialog.append(header, panel);

  let previous: HTMLElement | null = null;
  function show(visible: boolean) {
    if (visible === dialog.open) return;
    if (visible) {
      const current = document.activeElement;
      previous = current instanceof HTMLElement && current !== document.body ? current : trigger;
      panel.hidden = false;
      dialog.showModal();
      panel.scrollTop = 0;
    } else {
      dialog.close();
      panel.hidden = true;
      if (!document.querySelector("dialog[open]")) {
        previous?.focus({ preventScroll: true });
        if (document.activeElement === document.body) trigger.focus();
      }
      previous = null;
    }
  }

  // Ein gestarteter Kontovorgang deaktiviert den auslösenden Knopf.
  panel.addEventListener("focusout", event => {
    const target = event.target;
    if (!(target instanceof HTMLElement) || !target.matches(":disabled")) return;
    queueMicrotask(() => {
      if (dialog.open && document.activeElement === document.body) close.focus();
    });
  });
  close.addEventListener("click", () => show(false));
  dialog.addEventListener("cancel", event => {
    event.preventDefault();
    show(false);
  });
  dialog.addEventListener("keydown", event => {
    event.stopPropagation();
    if (event.isComposing || event.defaultPrevented) return;
    if (event.key === "Escape") {
      event.preventDefault();
      show(false);
    } else if (event.key === "Tab") {
      const controls = [...dialog.querySelectorAll<HTMLElement>("button:enabled, input:enabled, a[href]")]
        .filter(control => control.getClientRects().length);
      const last = controls.at(-1) ?? close;
      if (document.activeElement === (event.shiftKey ? close : last)) {
        event.preventDefault();
        (event.shiftKey ? last : close).focus();
      }
    }
  });
  return show;
}
