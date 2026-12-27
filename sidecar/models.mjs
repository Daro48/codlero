// @ts-check

/**
 * Kürzt einen Katalogeintrag auf das, was die Oberfläche braucht. Ohne `params` würde Cursor
 * jeweils den ersten erlaubten Wert nehmen, deshalb wird die Standardvariante übernommen.
 *
 * @param {{ id: string, displayName?: string, variants?: { isDefault?: boolean, params: { id: string, value: string }[] }[] }} item
 */
export function toModel(item) {
  const standard = item.variants?.find((variant) => variant.isDefault);
  return { id: item.id, name: item.displayName || item.id, params: standard?.params ?? [] };
}
