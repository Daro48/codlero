import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/** Öffnet Projekte, die im Terminal mit `codlero .` aufgerufen werden, auch das vom Start der App. */
export async function listenForProjects(open: (path: string) => Promise<unknown>): Promise<void> {
  let last = Promise.resolve();
  // Erst wenn ein Projekt fertig geöffnet ist, kommt das nächste dran.
  const openNext = () => {
    last = last
      .then(async () => {
        const path = await invoke<string | null>("take_project_to_open");
        if (path) await open(path);
      })
      .catch((err) => console.error(err));
    return last;
  };

  // Zuerst zuhören, sonst ginge ein Aufruf zwischen Abfrage und Anmeldung verloren.
  await listen("open-project", () => void openNext()).catch((err) => console.error(err));
  await openNext();
}
