import type { Anime, BangumiDetail } from "../tracker-types";
import { normalizeMediaMetadata, normalizeMediaSubtype, type SourceSyncSettings } from "../constants.ts";
import { defaultCoverFraming } from "../cover-framing.ts";
import { normalizeEditableProgress } from "../media-progress.ts";
import { normalizeMediaSource } from "../media-source.ts";

export const DETAIL_SOURCE_PROVIDERS = ["anilist", "mangadex", "ndl", "google_books", "open_library"] as const;
export type DetailSourceProvider = (typeof DETAIL_SOURCE_PROVIDERS)[number];
export const DETAIL_SOURCE_LABELS: Record<DetailSourceProvider, string> = {
  anilist: "AniList",
  mangadex: "MangaDex",
  ndl: "NDL",
  google_books: "Google Books",
  open_library: "Open Library",
};

export function supplementalSourceUrl(provider: DetailSourceProvider, id: string, mediaType: Anime["mediaType"]) {
  const value = encodeURIComponent(id);
  switch (provider) {
    case "anilist": return `https://anilist.co/${mediaType === "anime" ? "anime" : "manga"}/${value}`;
    case "mangadex": return `https://mangadex.org/title/${value}`;
    case "google_books": return `https://books.google.com/books?id=${value}`;
    case "open_library": return `https://openlibrary.org/works/${value}`;
    case "ndl": return `https://ndlsearch.ndl.go.jp/books/${value}`;
  }
}

export function primarySupplementalProvider(
  item: Pick<Anime, "source" | "subjectId" | "metadata">,
): DetailSourceProvider | undefined {
  const explicit = DETAIL_SOURCE_PROVIDERS.find(
    (provider) => item.source === provider && item.metadata?.sources?.[provider],
  );
  if (explicit) return explicit;
  const hasPrimarySource =
    (item.source === "bangumi" && Boolean(item.subjectId)) ||
    (item.source === "vndb" && Boolean(item.metadata?.vndbId || item.subjectId));
  return hasPrimarySource
    ? undefined
    : DETAIL_SOURCE_PROVIDERS.find((provider) => item.metadata?.sources?.[provider]);
}

export function editableSourceIds(item: Anime) {
  return Object.fromEntries(
    Object.entries(item.metadata?.sources || {}).filter(([provider]) =>
      DETAIL_SOURCE_PROVIDERS.includes(provider as DetailSourceProvider),
    ),
  );
}

export type ExternalDetail = BangumiDetail & { overview?: string; coverImage?: string };

type CatalogMatch = {
  isVndb: boolean;
  targetVndbId: string;
  targetSubjectId?: number;
  changedSupplementalProvider?: DetailSourceProvider;
  targetSupplementalId: string;
};

/** Apply only the fields enabled for this source. The draft owns personal fields. */
export function mergeCatalogDetail(
  draft: Anime,
  detail: ExternalDetail,
  sourceSyncSettings: SourceSyncSettings,
  { isVndb, targetVndbId, targetSubjectId, changedSupplementalProvider, targetSupplementalId }: CatalogMatch,
): Anime {
  const detailOverview = detail.overview || detail.summary || "";
  const detailTitle = sourceSyncSettings.title ? detail.title || draft.title : draft.title;
  const detailOriginalTitle = sourceSyncSettings.title ? detail.originalTitle || detail.jp || draft.jp : draft.jp;
  const detailImage = sourceSyncSettings.cover ? detail.image || detail.coverImage || "" : draft.image || "";
  const metadata = normalizeMediaMetadata({
    ...draft.metadata,
    ...(detail.metadata || {}),
    ...(detailImage !== (draft.image || "") ? defaultCoverFraming : {}),
    sources: {
      ...(draft.metadata?.sources || {}),
      ...(detail.metadata?.sources || {}),
      ...(changedSupplementalProvider
        ? { [changedSupplementalProvider]: detail.externalId || targetSupplementalId }
        : {}),
    },
    overview: sourceSyncSettings.overview ? detailOverview : draft.metadata?.overview || "",
    overviewOverride: sourceSyncSettings.overview ? false : draft.metadata?.overviewOverride,
    originalTitle: detailOriginalTitle,
    genres: detail.genres || detail.tags || [],
    ...(isVndb
      ? {
          vndbId: detail.externalId || targetVndbId,
          vndbUrl: `https://vndb.org/${detail.externalId || targetVndbId}`,
          provider: "vndb",
        }
      : {
          vndbId: "",
          vndbUrl: "",
          provider: undefined,
        }),
  });
  return {
    ...draft,
    title: detailTitle,
    jp: detailOriginalTitle,
    image: detailImage,
    total: detail.total || draft.total,
    globalScore: sourceSyncSettings.score ? detail.score || 0 : draft.globalScore,
    subjectId: isVndb
      ? Number((detail.externalId || targetVndbId).slice(1))
      : changedSupplementalProvider
        ? undefined
        : targetSubjectId,
    source: isVndb ? "vndb" : changedSupplementalProvider || "bangumi",
    metadata,
  };
}

/** Produce the record for a revision-checked detail edit, without touching the open draft. */
export function mediaFromDetail(
  draft: Anime,
  {
    sourceIdDrafts,
    detailVndbId,
    previewTags,
    now,
  }: {
    sourceIdDrafts: Record<string, string>;
    detailVndbId: string;
    previewTags: string[];
    now: number;
  },
): Anime {
  const mediaType = draft.mediaType || "anime";
  const isVisual = mediaType === "visual";
  const isVideo = mediaType === "video";
  const isFilm = mediaType === "movie" || mediaType === "tv";
  const isVndb = draft.source === "vndb" || Boolean(draft.metadata?.vndbId);
  const subjectId = draft.subjectId;
  const { total, progress } = normalizeEditableProgress(mediaType, draft.total, draft.progress);
  const metadata = normalizeMediaMetadata({
    ...draft.metadata,
    sources: { ...(draft.metadata?.sources || {}), ...sourceIdDrafts },
    ...(isVndb && detailVndbId
      ? { vndbId: detailVndbId, vndbUrl: `https://vndb.org/${detailVndbId}`, provider: "vndb" }
      : {}),
    videoSource: isVideo ? draft.metadata?.videoSource || draft.source || "" : draft.metadata?.videoSource,
  });
  return {
    ...draft,
    image: isVisual ? undefined : draft.image,
    subjectId:
      isVisual || isFilm || isVideo
        ? undefined
        : isVndb
          ? detailVndbId
            ? Number(detailVndbId.slice(1))
            : undefined
          : subjectId,
    source: isVideo
      ? "manual"
      : normalizeMediaSource(
          draft.source,
          isVisual || isFilm ? "manual" : isVndb ? "vndb" : subjectId ? "bangumi" : "manual",
        ),
    videoSubtype: isVideo ? normalizeMediaSubtype(draft.videoSubtype) : "other",
    metadata,
    tags: previewTags,
    characterTags: [],
    progress,
    status: draft.status === "wish" && progress > 0 ? "watching" : draft.status,
    total,
    updatedAt: now,
  };
}
