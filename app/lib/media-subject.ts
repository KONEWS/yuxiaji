import type { userSubjects } from "../../db/schema";
import { normalizeMediaSource } from "./media-source";
import { normalizeMediaMetadata, normalizeMediaSubtype, normalizeMediaType } from "./constants";
import {
  galleryImageAddress,
  hasGalleryCoverInput,
  presentGalleryImage,
  presentLegacyGalleryImage,
  type GalleryImageRow,
} from "./gallery-images";
import { validateTagList, mergeTags } from "./media-tags";

export const MEDIA_STATUSES = ["watching", "wish", "finished", "library", "dropped"] as const;

function parseText(value: unknown, max: number) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

export function parseMetadata(value: unknown) {
  if (typeof value === "string") {
    try {
      return normalizeMediaMetadata(JSON.parse(value));
    } catch {
      return normalizeMediaMetadata();
    }
  }
  return normalizeMediaMetadata(value);
}

export function parseMetadataPatch(value: unknown): Record<string, unknown> {
  const candidate =
    typeof value === "string"
      ? (() => {
          try {
            return JSON.parse(value);
          } catch {
            return {};
          }
        })()
      : value;
  return candidate && typeof candidate === "object" && !Array.isArray(candidate)
    ? (candidate as Record<string, unknown>)
    : {};
}

function subjectThumbnail(type: string, body: Record<string, unknown>, patch: Record<string, unknown>) {
  if (type !== "visual" && type !== "video") return "";
  if (type === "video" || patch.images !== undefined) return parseText(body.thumbnail || body.image, 500);
  // Keep an untouched historical value intact. Otherwise check the selected
  // cover (including the empty-thumbnail fallback) before any truncation.
  if (!hasGalleryCoverInput(patch)) {
    return typeof body.thumbnail === "string" ? body.thumbnail : "";
  }
  const address = body.thumbnail === "" ? body.image : (body.thumbnail ?? body.image);
  return address == null || address === "" ? "" : galleryImageAddress(address);
}

export function sanitizeSubject(body: Record<string, unknown>, patch: Record<string, unknown> = body) {
  const writeTags = patch.tags !== undefined || patch.characterTags !== undefined;
  const tags = writeTags ? validateTagList(mergeTags(body.tags, body.characterTags)) : undefined;
  const type = normalizeMediaType(body.mediaType ?? body.type);
  const total = Number(body.total);
  const progress = Number(body.progress);
  const score = Number(body.score);
  // Empty form values (and explicit null) mean "unset", not a zero score.
  const globalScore =
    body.globalScore === null ||
    body.globalScore === undefined ||
    (typeof body.globalScore === "string" && !body.globalScore.trim())
      ? NaN
      : Number(body.globalScore);
  const safeTotal = ["music", "visual", "movie", "video"].includes(type)
    ? 1
    : Number.isFinite(total) && total > 0
      ? Math.floor(total)
      : type === "game"
        ? 100
        : 12;
  const metadata = normalizeMediaMetadata({
    // Accept both object and legacy JSON-string metadata payloads.
    ...parseMetadata(body.metadata),
    ...(typeof body.platform === "string" ? { platform: body.platform } : {}),
    ...(typeof body.creator === "string" ? { creator: body.creator } : {}),
    ...(typeof body.duration === "string" ? { duration: body.duration } : {}),
  });
  const videoMetadata =
    type === "video" && !metadata.videoSource
      ? normalizeMediaMetadata({
          ...metadata,
          videoSource:
            parseText(body.source, 160) && !["manual", "local", "bangumi"].includes(parseText(body.source, 160))
              ? parseText(body.source, 160)
              : undefined,
        })
      : metadata;
  const subjectId =
    !["music", "visual", "movie", "tv", "video"].includes(type) &&
    Number.isInteger(Number(body.subjectId)) &&
    Number(body.subjectId) > 0
      ? Number(body.subjectId)
      : null;
  return {
    type,
    subjectId,
    title: parseText(body.title, 160) || "未命名条目",
    jp: parseText(body.jp, 160),
    note: parseText(body.note ?? body.description, 2000),
    progress: ["music", "visual", "movie", "video"].includes(type)
      ? 0
      : Number.isFinite(progress) && progress >= 0
        ? Math.min(safeTotal, Math.floor(progress))
        : 0,
    total: safeTotal,
    status: MEDIA_STATUSES.includes(body.status as (typeof MEDIA_STATUSES)[number])
      ? (body.status as string)
      : "watching",
    kind: parseText(body.kind, 30) || "coral",
    // Drizzle skips undefined columns on updates, leaving historical gallery ratings untouched.
    score: type === "visual" ? undefined : Number.isInteger(score) && score >= 1 && score <= 10 ? score : null,
    next: parseText(body.next, 120) || null,
    image: type === "visual" ? null : parseText(body.image ?? body.cover, 500) || null,
    globalScore:
      type === "visual"
        ? undefined
        : Number.isFinite(globalScore) && globalScore >= 0 && globalScore <= 10
          ? globalScore
          : null,
    source: ["visual", "movie", "tv", "video"].includes(type)
      ? type === "visual" && body.source === "local"
        ? "local"
        : "manual"
      : normalizeMediaSource(body.source, subjectId ? "bangumi" : "manual"),
    collection: parseText(body.collection, 120),
    tags: tags && JSON.stringify(tags),
    musicAlbum: parseText(body.musicAlbum, 160),
    musicArtist: parseText(body.musicArtist, 160),
    lyricist: parseText(body.lyricist, 160),
    composer: parseText(body.composer, 160),
    animeSong: Boolean(body.animeSong),
    visualSubtype: normalizeMediaSubtype(body.visualSubtype),
    videoSubtype: normalizeMediaSubtype(body.videoSubtype),
    thumbnail: subjectThumbnail(type, body, patch),
    sourceUrl: parseText(body.sourceUrl, 1000),
    pixivPid: parseText(body.pixivPid, 80),
    author: parseText(body.author, 160),
    twitterSource: parseText(body.twitterSource, 500),
    characterTags: tags && "[]",
    metadata: JSON.stringify(videoMetadata),
    updatedAt: new Date(),
  };
}

export function presentSubject(
  row: typeof userSubjects.$inferSelect,
  imageRows?: GalleryImageRow[],
  storageLinks?: unknown[],
) {
  const metadata = parseMetadata(row.metadata);
  const tags = mergeTags(row.tags, row.characterTags);
  const legacyImage = presentLegacyGalleryImage(row);
  const images =
    row.type === "visual"
      ? imageRows?.length
        ? imageRows.map(presentGalleryImage)
        : legacyImage
          ? [legacyImage]
          : []
      : [];
  return {
    ...row,
    source: ["visual", "movie", "tv", "video"].includes(row.type)
      ? row.type === "visual" && row.source === "local"
        ? "local"
        : "manual"
      : normalizeMediaSource(row.source, row.subjectId ? "bangumi" : "manual"),
    tags,
    characterTags: [],
    mediaType: row.type,
    ...(row.type === "video"
      ? {
          cover: row.image || undefined,
          description: row.note,
          platform: metadata.platform || undefined,
          creator: metadata.creator || undefined,
          duration: metadata.duration || undefined,
        }
      : {}),
    updatedAt: row.updatedAt instanceof Date ? row.updatedAt.getTime() : row.updatedAt,
    visualSubtype: row.visualSubtype,
    videoSubtype: row.videoSubtype,
    thumbnail: row.thumbnail || undefined,
    sourceUrl: row.sourceUrl || undefined,
    pixivPid: row.pixivPid || undefined,
    author: row.author || undefined,
    twitterSource: row.twitterSource || undefined,
    metadata,
    ...(row.type === "visual" ? { images, score: undefined, globalScore: undefined } : {}),
    storageLinks: storageLinks || [],
  };
}

// Opt-in only for the browser's full-library read. The browser already
// normalizes empty optional fields, subtype defaults and missing image
// thumbnails. Preserve numeric zeroes, false flags and all edit revisions.
export function librarySubject(subject: ReturnType<typeof presentSubject> & { revision: string }) {
  const metadata: Record<string, unknown> = {};
  for (const key of Object.keys(subject.metadata) as (keyof typeof subject.metadata)[]) {
    const value = subject.metadata[key];
    if (value === undefined || value === "") continue;
    if (Array.isArray(value) && !value.length) continue;
    if (value && typeof value === "object" && !Array.isArray(value) && !Object.keys(value).length) continue;
    metadata[key] = value;
  }
  return {
    ...subject,
    // These aliases are already represented by mediaType, note and tags.
    type: undefined,
    description: undefined,
    characterTags: undefined,
    userKey: undefined,
    jp: subject.jp || undefined,
    note: subject.note || undefined,
    subjectId: subject.subjectId ?? undefined,
    score: subject.score ?? undefined,
    globalScore: subject.globalScore ?? undefined,
    next: subject.next ?? undefined,
    image: subject.image ?? undefined,
    musicAlbum: subject.musicAlbum || undefined,
    musicArtist: subject.musicArtist || undefined,
    lyricist: subject.lyricist || undefined,
    composer: subject.composer || undefined,
    visualSubtype: subject.visualSubtype === "other" ? undefined : subject.visualSubtype,
    videoSubtype: subject.videoSubtype === "other" ? undefined : subject.videoSubtype,
    storageLinks: subject.storageLinks.length ? subject.storageLinks : undefined,
    metadata,
    images: subject.images?.map(image =>
      image.thumbnail === image.url ? { ...image, thumbnail: undefined } : image,
    ),
  };
}

/**
 * Convert a stored row back to the public write shape before applying a
 * partial update. The browser normally sends a complete record, but keeping
 * omitted fields from the existing row prevents a title/source-ID edit from
 * silently clearing notes, tags, artwork, or provider metadata.
 */
function editableSubject(row: typeof userSubjects.$inferSelect) {
  const metadata = parseMetadata(row.metadata);
  const tags = mergeTags(row.tags, row.characterTags);
  return {
    mediaType: row.type,
    subjectId: row.subjectId ?? undefined,
    title: row.title,
    jp: row.jp,
    note: row.note,
    progress: row.progress,
    total: row.total,
    status: row.status,
    kind: row.kind,
    score: row.type === "visual" ? undefined : row.score,
    next: row.next,
    image: row.image,
    globalScore: row.type === "visual" ? undefined : row.globalScore,
    source: row.source,
    collection: row.collection,
    tags,
    musicAlbum: row.musicAlbum,
    musicArtist: row.musicArtist,
    lyricist: row.lyricist,
    composer: row.composer,
    animeSong: Boolean(row.animeSong),
    visualSubtype: row.visualSubtype,
    videoSubtype: row.videoSubtype,
    thumbnail: row.thumbnail,
    sourceUrl: row.sourceUrl,
    pixivPid: row.pixivPid,
    author: row.author,
    twitterSource: row.twitterSource,
    characterTags: [],
    metadata,
  };
}

/** Agent forms also accept type and cover. The typed asset routes retain historical
 * score fields in their internal write model, while public gallery data omits them. */
export function agentSubjectInput(row: typeof userSubjects.$inferSelect, route: "media" | "asset") {
  const fields = editableSubject(row);
  const hideRating = route === "media" && row.type === "visual";
  return {
    type: row.type,
    ...fields,
    score: hideRating ? undefined : (row.score ?? undefined),
    next: row.next ?? undefined,
    image: row.image || "",
    cover: row.image || "",
    globalScore: hideRating ? undefined : (row.globalScore ?? undefined),
  };
}

export function browserSubjectUpdate(existing: typeof userSubjects.$inferSelect, body: Record<string, unknown>) {
  const merged: Record<string, unknown> = { ...editableSubject(existing), ...body };
  if (body.metadata !== undefined) {
    const previousMetadata = parseMetadata(existing.metadata);
    const patchMetadata = parseMetadataPatch(body.metadata);
    merged.metadata = { ...previousMetadata, ...patchMetadata };
  }
  // Preserve the legacy aliases used by video forms when only one alias
  // is supplied in a partial payload.
  if (body.note === undefined && body.description !== undefined) merged.note = body.description;
  if (body.image === undefined && body.cover !== undefined) merged.image = body.cover;
  return sanitizeSubject(merged, body);
}
