import type { sanitizeSubject } from "./media-subject";
import type { userSubjects } from "../../db/schema";

/** Only persist input fields and their dependent values. Re-normalizing
 * unrelated historical columns can destroy data even on a title-only edit. */
export function mediaPatch(next: ReturnType<typeof sanitizeSubject>, existing: typeof userSubjects.$inferSelect, body: Record<string, unknown>) {
  if (existing.type !== next.type) return next;
  const fields = new Set([...Object.keys(body), "updatedAt"]);
  if (fields.has("tags") || fields.has("characterTags")) {
    fields.add("tags");
    fields.add("characterTags");
  }
  if (fields.has("total")) fields.add("progress");
  if (fields.has("description")) fields.add("note");
  if (fields.has("cover") || fields.has("coverImage")) fields.add("image");
  if (fields.has("thumbnailUrl")) fields.add("thumbnail");
  if (fields.has("url")) fields.add("sourceUrl");
  if (fields.has("subtype")) fields.add("videoSubtype");
  if (["platform", "creator", "duration"].some(key => fields.has(key)) || (next.type === "video" && fields.has("source"))) fields.add("metadata");
  // SQLite maintains each index touched by SET, even for equal values.
  // Keep the edit timestamp while omitting unchanged indexed fields.
  return Object.fromEntries(Object.entries(next).filter(([key, value]) =>
    fields.has(key) && (key === "updatedAt" || value !== existing[key as keyof typeof next])));
}
