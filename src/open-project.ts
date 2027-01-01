import { invoke } from "@tauri-apps/api/core";

/** Nur dieses Fenster darf den beim Start angegebenen Ordner abholen. */
export function takeProjectToOpen(): Promise<string | null> {
  return invoke("take_project_to_open");
}
