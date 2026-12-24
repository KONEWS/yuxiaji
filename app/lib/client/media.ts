import type { MediaImage } from "../tracker-types";
import type { MediaMetadata } from "../constants";
import { readJson } from "./http.ts";

export async function checkTagAliasChange(
  input: { rawTags: string[]; label: string; revision?: string },
  signal?: AbortSignal,
) {
  const response = await fetch("/api/media/tag-aliases", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(input),
    signal,
  });
  return readJson<{ count: number; revision: string }>(response);
}

export type MediaRecordPayload = {
  id?: number;
  revision?: string;
  mediaType: "anime" | "movie" | "tv" | "game" | "light_novel" | "manga" | "music" | "visual" | "video";
  subjectId?: number | null;
  title: string;
  jp?: string;
  note?: string;
  progress: number;
  total: number;
  status: "watching" | "wish" | "finished" | "library" | "dropped";
  kind?: string;
  score?: number | null;
  next?: string | null;
  image?: string | null;
  cover?: string | null;
  description?: string;
  thumbnail?: string | null;
  /** Gallery-only images. Omit to preserve existing images; pass [] to clear. */
  images?: MediaImage[];
  globalScore?: number | null;
  source?: string;
  collection?: string;
  tags?: string[];
  musicAlbum?: string;
  musicArtist?: string;
  lyricist?: string;
  composer?: string;
  animeSong?: boolean;
  visualSubtype?: string;
  videoSubtype?: string;
  sourceUrl?: string;
  pixivPid?: string;
  author?: string;
  twitterSource?: string;
  characterTags?: string[];
  metadata?: MediaMetadata;
  platform?: string;
  creator?: string;
  duration?: string;
  storageLinks?: MediaStorageLink[];
};

export type StorageLinkState = "linked" | "verified" | "uncertain" | "failed";

export type MediaStorageLink = {
  id?: number;
  mediaId?: number;
  provider: string;
  label?: string;
  url?: string;
  path?: string;
  isPrimary?: boolean;
  state?: StorageLinkState;
  operationKey?: string;
  objectCount?: number | null;
  totalBytes?: number | null;
  manifestSha256?: string;
  verifiedAt?: number | null;
  note?: string;
  createdAt?: number;
  updatedAt?: number;
};

export type SavedMediaRecord = Omit<MediaRecordPayload, "metadata"> & {
  metadata?: Partial<MediaMetadata>;
  id: number;
  updatedAt?: number;
  /** Compatibility with previously saved records. */
  type?: string;
  unit?: string;
};

export type MediaListPayload = {
  subjects: SavedMediaRecord[];
  stats: { count: number; active: number };
};

export async function loadMedia(
  params: { id?: string; type?: string; status?: string; collection?: string; q?: string } = {},
  signal?: AbortSignal,
) {
  const query = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value) query.set(key, value);
  });
  if (!query.size) query.set("view", "library");
  const response = await fetch(`/api/media?${query.toString()}`, {
    signal,
    headers: { accept: "application/json" },
    cache: "no-store",
  });
  return readJson<MediaListPayload>(response);
}

export type MediaUpdatePayload = Omit<Partial<MediaRecordPayload>, "metadata"> & {
  metadata?: Partial<MediaMetadata>;
  expectedRevision?: string;
  idempotencyKey?: string;
};

export async function saveMedia(subject: MediaUpdatePayload) {
  const response = await fetch("/api/media", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(subject),
  });
  return readJson<{ ok: boolean; subject: SavedMediaRecord }>(response);
}

export async function removeMedia(id: number) {
  const response = await fetch(`/api/media?id=${id}`, {
    method: "DELETE",
    headers: { accept: "application/json" },
  });
  return readJson<{ ok: boolean }>(response);
}

export async function saveMediaStorageLink(mediaId: number, link: MediaStorageLink) {
  const response = await fetch("/api/media/storage", {
    method: link.id ? "PATCH" : "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ ...link, mediaId, expectedUpdatedAt: link.id ? link.updatedAt : undefined }),
  });
  return readJson<{
    ok: boolean;
    mediaId: number;
    storageLink: MediaStorageLink;
    storageLinks: MediaStorageLink[];
  }>(response);
}

export async function removeMediaStorageLink(mediaId: number, id: number) {
  const response = await fetch(
    `/api/media/storage?mediaId=${encodeURIComponent(String(mediaId))}&id=${encodeURIComponent(String(id))}`,
    { method: "DELETE", headers: { accept: "application/json" } },
  );
  return readJson<{ ok: boolean; storageLinks: MediaStorageLink[] }>(response);
}
