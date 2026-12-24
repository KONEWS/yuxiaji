export function parseTags(value: unknown) {
  const normalize = (tag: unknown) =>
    typeof tag === "string" || typeof tag === "number" ? String(tag).trim() : "";
  const unique = (items: unknown[]) => Array.from(new Set(items.map(normalize).filter(Boolean)));
  if (Array.isArray(value)) return unique(value);
  if (typeof value !== "string") return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? unique(parsed) : [];
  } catch {
    return unique(value.split(/[,，、]/));
  }
}

// `character_tags` predates the unified personal-tag field. Keep the column
// for compatibility. Read the entire union before validating a replacement.
export function mergeTags(...values: unknown[]) {
  return parseTags(values.flatMap((value) => parseTags(value)));
}

export class TagInputError extends Error {
  constructor() {
    super("每条收藏最多保存 30 个标签，每个标签最多 80 个字符。");
  }
}

export function validateTagList(tags: string[]) {
  if (tags.length > 30 || tags.some((tag) => tag.length > 80)) throw new TagInputError();
  return tags;
}
