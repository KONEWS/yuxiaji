import type { Anime } from "../../../lib/tracker-types";

export const DETAIL_SOURCE_PROVIDERS = ["anilist", "mangadex", "ndl", "google_books", "open_library"] as const;
export type DetailSourceProvider = (typeof DETAIL_SOURCE_PROVIDERS)[number];
export const DETAIL_SOURCE_LABELS: Record<DetailSourceProvider, string> = {
  anilist: "AniList",
  mangadex: "MangaDex",
  ndl: "NDL",
  google_books: "Google Books",
  open_library: "Open Library",
};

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
