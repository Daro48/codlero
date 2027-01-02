// @ts-check

/**
 * Übersetzt SDK-Fehler in eine Meldung, die direkt in der Oberfläche stehen kann.
 *
 * @param {Record<string, any>} sdk
 * @param {unknown} err
 * @returns {{ kind: string, message: string }}
 */
export function describeError(sdk, err) {
  // SDK-Fehler können Anfrageinhalte und Zugangsdaten enthalten.

  if (err instanceof sdk.AuthenticationError) {
    return { kind: "auth", message: "Der API-Schlüssel wurde abgelehnt. Bitte trage ihn neu ein." };
  }
  if (err instanceof sdk.RateLimitError) {
    return { kind: "limit", message: "Limit bei Cursor erreicht. Bitte versuche es später erneut." };
  }
  if (err instanceof sdk.NetworkError) {
    return { kind: "network", message: "Keine Verbindung zu Cursor. Prüfe deine Internetverbindung." };
  }
  if (err instanceof sdk.ConfigurationError) {
    return { kind: "config", message: "Cursor hat die Anfrage abgelehnt. Prüfe die Konfiguration." };
  }
  return { kind: "unknown", message: "Unbekannter Fehler" };
}
