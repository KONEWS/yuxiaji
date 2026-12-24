import type { Anime, Status } from "./tracker-types";

/** Stored tags are already separate values. Delimiters only apply to new input. */
export function mediaTags(item: Pick<Anime, "tags" | "characterTags">) {
  return [...new Set([...item.tags, ...(item.characterTags ?? [])])];
}

export type Organization = { field: "tags" | "collection" | "status"; value: string };

export function planOrganization(selected: Anime[], change: Organization) {
  const updates: { original: Anime; next: Anime }[] = [];
  let skipped = 0;
  const value = change.value.trim();
  const additions = value.split(/[,，、\n]/).map(tag => tag.trim()).filter(Boolean);
  for (const original of selected) {
    if (!value || !original.revision) { skipped++; continue; }
    let next: Anime;
    switch (change.field) {
      case "tags": {
        const current = mediaTags(original);
        const tags = [...new Set([...current, ...additions])];
        if (tags.length > 30 || tags.some(tag => tag.length > 80)) { skipped++; continue; }
        if (tags.length === current.length) continue;
        next = { ...original, tags };
        break;
      }
      case "collection":
        if (original.collection === value) continue;
        if (original.collection) { skipped++; continue; }
        next = { ...original, collection: value };
        break;
      case "status":
        if (original.status === value) continue;
        if (!["watching", "wish", "finished", "library", "dropped"].includes(value)
          || ["music", "visual", "video"].includes(original.mediaType || "")) { skipped++; continue; }
        next = { ...original, status: value as Status };
        break;
    }
    updates.push({ original, next });
  }
  return { updates, skipped };
}

export type BatchAccess = { busy: boolean; begin: () => (() => void) | undefined };

/** Check cancellation before dispatching the next row, never detach an
 * in-flight save whose result may already have committed on the server. */
export async function saveOrganization(
  updates: ReturnType<typeof planOrganization>["updates"], signal: AbortSignal,
  save: (next: Anime, original: Anime) => Promise<unknown>, onSaved: () => void,
) {
  for (const { original, next } of updates) {
    if (signal.aborted) return;
    await save(next, original);
    onSaved();
  }
}
