import type { MediaTab, SortMode, Status, View } from "./tracker-types";

function choice<T extends string>(value: string | null, options: readonly T[], fallback: T): T {
  return options.find(option => option === value) ?? fallback;
}

export function libraryLocation(search: string) {
  const params = new URLSearchParams(search);
  return {
    view: choice<View>(params.get("view"), ["acg", "devices"], "acg"),
    media: choice<MediaTab>(params.get("media"), ["all","anime","movie","tv","game","light_novel","manga","music","visual","video"], "all"),
    status: choice<Status | "all">(params.get("status"), ["all","watching","wish","finished","library","dropped"], "watching"),
    sort: choice<SortMode>(params.get("sort"), ["newest","oldest","personal","global","progress","title"], "newest"),
    collection: params.get("collection")?.slice(0, 120) || "all",
    standalone: params.get("standalone") === "1",
    page: Math.max(0, Math.min(100000, Math.floor(Number(params.get("page")) || 1) - 1)),
  };
}

export function setPageLocation(page: number) {
  const url = new URL(location.href);
  if (!page) url.searchParams.delete("page");
  else url.searchParams.set("page", String(page + 1));
  if (url.href !== location.href) history.replaceState(history.state, "", url);
}
