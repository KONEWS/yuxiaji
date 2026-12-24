export function providerLabel(source: string) {
  return (
    (
      {
        bangumi: "Bangumi",
        anilist: "AniList",
        mangadex: "MangaDex",
        google_books: "Google Books",
        open_library: "Open Library",
        ndl: "NDL",
        vndb: "VNDB",
        tmdb: "TMDB",
      } as Record<string, string>
    )[source] || source
  );
}
