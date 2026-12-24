import type { MediaRecordPayload, SavedMediaRecord } from "./media";
import { normalizeMediaMetadata, normalizeMediaType, normalizeMediaSubtype } from "../constants.ts";
import { mediaSettings, sanitizeCollectionName, splitTags } from "../tracker-data.ts";
import { mediaTags } from "../organize-media.ts";
import { normalizeMediaSource } from "../media-source.ts";
import { mediaImageUrl, normalizeMediaImages, type Anime } from "../tracker-types.ts";

function parseLoadedMetadata(value: unknown) {
  if (typeof value !== "string") return normalizeMediaMetadata(value);
  try {
    return normalizeMediaMetadata(JSON.parse(value));
  } catch {
    return normalizeMediaMetadata();
  }
}

function normalizeLoadedTags(value: unknown) {
  let values: unknown[] = [];
  if (Array.isArray(value)) values = value;
  else if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      values = Array.isArray(parsed) ? parsed : splitTags(value);
    } catch {
      values = splitTags(value);
    }
  }
  if (!values.length) return [];
  return Array.from(new Set(values.map((tag) => String(tag).trim()).filter(Boolean)));
}

export function normalizeLoadedAnime(item: SavedMediaRecord, index = 0): Anime {
  const mediaType = normalizeMediaType(
    typeof item.mediaType === "string" ? item.mediaType : typeof item.type === "string" ? item.type : "anime",
  );
  const kind =
    item.kind === "coral" || item.kind === "yellow" || item.kind === "girls" || item.kind === "escape"
      ? item.kind
      : "coral";
  const rawSubjectId = Number(item.subjectId);
  const subjectId =
    ["visual", "movie", "tv", "video"].includes(mediaType) ||
    !Number.isSafeInteger(rawSubjectId) ||
    rawSubjectId <= 0
      ? undefined
      : rawSubjectId;
  const tracksProgress = !["music", "visual", "movie", "video"].includes(mediaType);
  const defaultTotal = mediaType === "game" ? 100 : 12;
  const rawTotal = Number(item.total);
  const total =
    tracksProgress && Number.isFinite(rawTotal) && rawTotal > 0
      ? Math.floor(rawTotal)
      : tracksProgress
        ? defaultTotal
        : 1;
  const rawProgress = Number(item.progress);
  const progress =
    tracksProgress && Number.isFinite(rawProgress) ? Math.min(total, Math.max(0, Math.floor(rawProgress))) : 0;
  const rawId = Number(item.id);
  const score = Number(item.score);
  const globalScore = Number(item.globalScore);
  const loadedTags = normalizeLoadedTags(item.tags);
  const loadedCharacterTags = normalizeLoadedTags(item.characterTags);
  const personalTags = loadedCharacterTags.length
    ? Array.from(new Set([...loadedTags, ...loadedCharacterTags]))
    : loadedTags;
  const storedImage =
    mediaType === "visual"
      ? undefined
      : typeof (item.image ?? item.cover) === "string"
        ? String(item.image ?? item.cover)
        : undefined;
  const image = !subjectId && storedImage?.startsWith("/api/cover?") ? undefined : storedImage;
  const thumbnail =
    typeof item.thumbnail === "string"
      ? item.thumbnail
      : ["visual", "video"].includes(mediaType) && typeof item.image === "string"
        ? item.image
        : undefined;
  return {
    id: Number.isSafeInteger(rawId) && rawId > 0 ? rawId : -(Date.now() + index),
    revision: typeof item.revision === "string" ? item.revision : undefined,
    title: typeof item.title === "string" && item.title.trim() ? item.title : "未命名番剧",
    jp: typeof item.jp === "string" ? item.jp : "",
    note: typeof item.note === "string" ? item.note : typeof item.description === "string" ? item.description : "",
    progress,
    total,
    status:
      item.status === "wish" ||
      item.status === "finished" ||
      item.status === "library" ||
      item.status === "dropped"
        ? item.status
        : "watching",
    kind,
    score: mediaType !== "visual" && Number.isInteger(score) && score >= 1 && score <= 10 ? score : undefined,
    next: typeof item.next === "string" ? item.next : undefined,
    image,
    cover: typeof item.cover === "string" ? item.cover : undefined,
    thumbnail,
    images: normalizeMediaImages(item.images, mediaType === "visual" ? thumbnail : ""),
    subjectId,
    mediaType,
    unit: typeof item.unit === "string" ? item.unit : mediaSettings[mediaType].unit,
    globalScore:
      mediaType !== "visual" && Number.isFinite(globalScore) && globalScore > 0 && globalScore <= 10
        ? globalScore
        : undefined,
    source: ["visual", "movie", "tv", "video"].includes(mediaType)
      ? mediaType === "visual" && item.source === "local"
        ? "local"
        : "manual"
      : normalizeMediaSource(
          typeof item.source === "string" ? item.source : undefined,
          subjectId ? "bangumi" : "manual",
        ),
    collection: sanitizeCollectionName(typeof item.collection === "string" ? item.collection : ""),
    tags: personalTags,
    musicAlbum: typeof item.musicAlbum === "string" ? item.musicAlbum : "",
    musicArtist: typeof item.musicArtist === "string" ? item.musicArtist : "",
    lyricist: typeof item.lyricist === "string" ? item.lyricist : "",
    composer: typeof item.composer === "string" ? item.composer : "",
    animeSong: Boolean(item.animeSong),
    visualSubtype: normalizeMediaSubtype(item.visualSubtype),
    videoSubtype: normalizeMediaSubtype(item.videoSubtype),
    sourceUrl: typeof item.sourceUrl === "string" ? item.sourceUrl : "",
    pixivPid: typeof item.pixivPid === "string" ? item.pixivPid : "",
    author: typeof item.author === "string" ? item.author : "",
    twitterSource: typeof item.twitterSource === "string" ? item.twitterSource : "",
    characterTags: [],
    metadata: parseLoadedMetadata(item.metadata),
    platform: typeof item.platform === "string" ? item.platform : undefined,
    creator: typeof item.creator === "string" ? item.creator : undefined,
    duration: typeof item.duration === "string" ? item.duration : undefined,
    storageLinks: Array.isArray(item.storageLinks) ? item.storageLinks : [],
    updatedAt:
      typeof item.updatedAt === "number" && Number.isFinite(item.updatedAt) && item.updatedAt >= 0
        ? item.updatedAt
        : 0,
  };
}

export function mediaPayload(item: Anime, id?: number): MediaRecordPayload {
  const tags = mediaTags(item);
  return {
    ...(id ? { id } : {}),
    mediaType: item.mediaType || "anime",
    subjectId: item.subjectId ?? null,
    title: item.title,
    jp: item.jp,
    note: item.note,
    progress: item.progress,
    total: item.total,
    status: item.status,
    kind: item.kind,
    ...(item.mediaType === "visual" ? {} : { score: item.score ?? null, globalScore: item.globalScore ?? null }),
    next: item.next ?? null,
    image: item.image || "",
    cover: item.cover,
    thumbnail: item.thumbnail || "",
    ...(item.mediaType === "visual"
      ? {
          images: (item.images || []).map((image) => ({
            ...image,
            url: mediaImageUrl(image),
            thumbnail: image.thumbnail || mediaImageUrl(image),
          })),
        }
      : {}),
    source: item.source,
    collection: item.collection,
    tags,
    musicAlbum: item.musicAlbum,
    musicArtist: item.musicArtist,
    lyricist: item.lyricist,
    composer: item.composer,
    animeSong: item.animeSong,
    visualSubtype: item.visualSubtype,
    videoSubtype: item.videoSubtype,
    sourceUrl: item.sourceUrl,
    pixivPid: item.pixivPid,
    author: item.author,
    twitterSource: item.twitterSource,
    characterTags: [],
    metadata: item.metadata,
    platform: item.platform,
    creator: item.creator,
    duration: item.duration,
  };
}
