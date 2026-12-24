import type { SyncSettings } from "../constants";
import { readJson } from "./http.ts";

export async function searchRemoteAnime<T>(query: string, mediaType = "anime", signal?: AbortSignal) {
  const response = await fetch(
    `/api/search?q=${encodeURIComponent(query)}&type=${encodeURIComponent(mediaType)}`,
    { signal, headers: { accept: "application/json" } },
  );
  const payload = await readJson<{ results: T[] }>(response);
  return Array.isArray(payload.results) ? payload.results : [];
}

export type SubjectDetailOptions = {
  provider?: "bangumi" | "vndb" | "tmdb" | "anilist" | "mangadex" | "google_books" | "open_library" | "ndl";
  externalId?: string;
  signal?: AbortSignal;
};

export async function fetchSubjectDetail<T>(
  subjectId?: number,
  query?: string,
  mediaType = "anime",
  options: SubjectDetailOptions = {},
) {
  const params = new URLSearchParams();
  if (subjectId) params.set("id", String(subjectId));
  else if (query) params.set("q", query);
  params.set("type", mediaType);
  if (options.provider) params.set("provider", options.provider);
  if (options.externalId) params.set(options.provider === "vndb" ? "vndbId" : "externalId", options.externalId);
  const response = await fetch(`/api/subject?${params.toString()}`, {
    signal: options.signal,
    headers: { accept: "application/json" },
  });
  return readJson<T>(response);
}

export type BangumiSyncResult = {
  ok: boolean;
  provider: "bangumi";
  authMode: "public" | "user_token";
  requested: number;
  synced: number;
  failed: number;
  updates: Array<{
    mediaId: number;
    subjectId: number;
    jp?: string;
    total?: number;
    image?: string;
    globalScore?: number;
    updatedAt?: number;
  }>;
  errors: Array<{ mediaId: number; subjectId: number; error: string }>;
  mode?: "refresh" | "import";
};

export async function syncBangumi(payload: {
  types: string[];
  userToken?: string;
  subjectIds?: number[];
  mode?: "refresh" | "import";
  username?: string;
  syncSettings?: SyncSettings;
}) {
  const response = await fetch("/api/bangumi/sync", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(payload),
  });
  return readJson<BangumiSyncResult>(response);
}

export function highResCoverUrl(query: string) {
  return `/api/cover?q=${encodeURIComponent(query)}`;
}
