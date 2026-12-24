import type { Anime, Status } from "./tracker-types";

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
        const tags = [...original.tags, ...[...new Set(additions)].filter(tag => !original.tags.includes(tag))];
        if (tags.length > 30 || tags.some(tag => tag.length > 80)) { skipped++; continue; }
        if (tags.length === original.tags.length) continue;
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
