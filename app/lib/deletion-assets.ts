import { assetIdentity } from "./media-storage";

type Fields = Record<string, unknown>;

// Only display objects owned by this user can become cleanup candidates.
// In particular, a URL mentioned in a note is never a deletion instruction.
export function deletedAssets(snapshot: Fields): string[] {
  const subject = snapshot.subject as Fields | undefined;
  const urls = [snapshot.cover_image, snapshot.receipt_image, subject?.image, subject?.thumbnail];
  if (subject && typeof subject.metadata === "string") {
    try { urls.push(JSON.parse(subject.metadata)?.backdropImage); } catch { /* legacy text */ }
  }
  if (Array.isArray(snapshot.images)) for (const image of snapshot.images) urls.push(image?.thumbnail);
  return urls.filter((url): url is string => typeof url === "string" && Boolean(assetIdentity(url)));
}

export function protectMentions(remaining: Map<string, string>, text: string | null) {
  if (!text) return;
  for (const match of text.matchAll(/\/api\/(?:media|device)-assets\?[^\s"'<>\\)\]]+/g)) {
    remaining.delete(assetIdentity(match[0]) ?? "");
  }
}
