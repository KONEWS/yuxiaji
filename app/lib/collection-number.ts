import type { View } from "./tracker-types";

// Media and devices have independent autoincrement sequences. A gallery's
// number belongs to the work, regardless of which photo is on screen.
export function collectionNumber(id: number, view: View = "acg") {
  if (!Number.isSafeInteger(id) || id < 1) return "";
  return view === "devices" ? `#D${id}` : `#${id}`;
}

export function collectionQuery(value: string, currentView: View) {
  const text = value.trim().toLowerCase();
  // Normalize full-width input only for number recognition. Keep existing
  // keyword searches (including numeric titles and Pixiv PIDs) intact.
  const normalized = text.normalize("NFKC");
  const match = /^(?:(?:收藏编号|编号|id|no\.?)(?:\s*:)?\s*)?(#\s*)?(d\s*)?(\d+)$/i.exec(normalized);
  const id = Number(match?.[3]);
  // NO.6 can be a title and D850 a camera model. Keep these as keywords
  // in the current library unless the user supplied an explicit number.
  const exact = Boolean(match?.[1]) || normalized.includes("编号") || normalized.includes(":");
  if (!match || !Number.isSafeInteger(id) || id < 1 || (match[2] && !exact && currentView === "acg")) {
    return { view: currentView, text, id: undefined, exact: false };
  }
  const view: View = match[2] ? "devices" : match[1] ? "acg" : currentView;
  return { view, text: exact ? "" : text, id, exact };
}

// Look up an exact number in the whole library before pagination. Only the
// additional keyword matches are subject to the user's current filters.
export function collectionResults<T extends { id: number }>(
  all: readonly T[], query: ReturnType<typeof collectionQuery>, filtered: () => T[],
) {
  const hit = query.id === undefined ? undefined : all.find(item => item.id === query.id);
  if (query.exact) return { items: hit ? [hit] : [], byNumber: true };
  const items = filtered();
  if (!hit) return { items, byNumber: false };
  return { items: [hit, ...items.filter(item => item.id !== hit.id)], byNumber: true };
}
