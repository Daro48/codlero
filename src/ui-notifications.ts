let timer: number | undefined;
let region: HTMLElement | undefined;

export function notify(text: string, error = false) {
  if (!region) {
    region = document.createElement("div");
    region.className = "settings-notice";
    region.dataset.testid = "ui-notification";
    region.setAttribute("role", "status");
    region.setAttribute("aria-atomic", "true");
    document.body.append(region);
  }
  window.clearTimeout(timer);
  region.classList.toggle("error", error);
  region.textContent = text;
  timer = window.setTimeout(() => region?.replaceChildren(), error ? 14000 : 5000);
}
