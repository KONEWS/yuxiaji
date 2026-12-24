import type { sanitizeSubject } from "../api/media/route";

export class TagInputError extends Error {
  constructor() { super("每条收藏最多保存 30 个标签，每个标签最多 80 个字符。"); }
}

export function validateTagList(tags: string[]) {
  if (tags.length > 30 || tags.some(tag => tag.length > 80)) throw new TagInputError();
  return tags;
}

/** Only persist input fields and their dependent values. Re-normalizing
 * unrelated historical columns can destroy data even on a title-only edit. */
export function mediaPatch(next: ReturnType<typeof sanitizeSubject>, previousType: string, body: Record<string, unknown>) {
  if (previousType !== next.type) return next;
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
  return Object.fromEntries(Object.entries(next).filter(([key]) => fields.has(key)));
}
