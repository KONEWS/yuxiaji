import type { Anime, MediaType, MediaTab, SortMode, Status, TagEntry, TagPreferences } from "./tracker-types";
import { isCollectionMediaType, normalizeMediaType, tagDisplayName } from "./constants.ts";

const compareTitles = new Intl.Collator("zh-CN").compare;
const sortOptions: { value: SortMode; label: string }[] = [
  { value: "newest", label: "最新添加" },
  { value: "oldest", label: "最早添加" },
  { value: "personal", label: "个人评分从高到低" },
  { value: "global", label: "Bangumi 评分从高到低" },
  { value: "progress", label: "进度从高到低" },
  { value: "title", label: "标题排序" },
];
const gallerySortOptions = sortOptions.filter(
  ({ value }) => value === "newest" || value === "oldest" || value === "title",
);

// Apply the same controls to the toolbar and the results without resetting other tabs.
export function libraryControls(media: MediaTab, sortMode: SortMode, scoreFloor: number) {
  if (media !== "visual") return { sortOptions, sortMode, scoreFloor };
  return {
    sortOptions: gallerySortOptions,
    sortMode: gallerySortOptions.find((option) => option.value === sortMode)?.value ?? "newest",
    scoreFloor: 0,
  };
}

export function mediaInScope(
  items: Anime[],
  media: MediaTab,
  includeStandalone: boolean,
  status: Status | "all",
  collection: string,
) {
  const byStatus = (media === "all" ? !includeStandalone : isCollectionMediaType(media)) && status !== "all";
  return items.filter((item) => {
    if (byStatus && item.status !== status) return false;
    if (collection !== "all" && item.collection !== collection) return false;
    const type = normalizeMediaType(item.mediaType);
    return media === "all" ? includeStandalone || isCollectionMediaType(type) : type === media;
  });
}

export function countTags(items: Anime[], preferences: TagPreferences): TagEntry[] {
  const groups = new Map<string, { rawTags: Set<string>; count: number }>();
  const pinned = new Set(preferences.pinned);
  const hidden = new Set(preferences.hidden);
  for (const item of items) {
    if (!item.tags.length) continue;
    // Aliases on the same item count once, but the manager needs every raw tag.
    const counted = new Set<string>();
    for (const tag of item.tags) {
      const label = tagDisplayName(tag, preferences);
      let group = groups.get(label);
      if (!group) {
        group = { rawTags: new Set(), count: 0 };
        groups.set(label, group);
      }
      group.rawTags.add(tag);
      if (!counted.has(label)) group.count++;
      counted.add(label);
    }
  }
  return Array.from(groups, ([label, group]) => {
    const rawTags = [...group.rawTags];
    return {
      label,
      rawTags,
      count: group.count,
      pinned: rawTags.some((tag) => pinned.has(tag)),
      hidden: rawTags.every((tag) => hidden.has(tag)),
    };
  }).sort((a, b) => b.count - a.count || compareTitles(a.label, b.label));
}

export function hiddenTagLabels(preferences: TagPreferences) {
  const hidden = new Set(preferences.hidden);
  for (const [raw, display] of Object.entries(preferences.aliases)) {
    if (hidden.has(raw)) hidden.add(display);
  }
  return hidden;
}

export function hasHiddenTag(item: Anime, hidden: ReadonlySet<string>, preferences: TagPreferences) {
  return hidden.size > 0 && item.tags.some((tag) => hidden.has(tag) || hidden.has(tagDisplayName(tag, preferences)));
}

export function mediaSearchIndex(items: Anime[]) {
  const index = new Map<number, string>();
  for (const item of items) {
    index.set(
      item.id,
      `${item.title} ${item.jp} ${item.tags.join(" ")} ${(item.characterTags || []).join(" ")} ${item.author || ""} ${item.pixivPid || ""} ${item.musicAlbum || ""} ${item.musicArtist || ""} ${item.lyricist || ""} ${item.composer || ""} ${item.sourceUrl || ""} ${item.twitterSource || ""} ${item.storageLinks?.map((link) => [link.provider, link.path].join(" ")).join(" ") || ""}`.toLowerCase(),
    );
  }
  return index;
}

export function mediaSearchGroups(
  items: Anime[],
  index: ReadonlyMap<number, string> | null,
  query: string,
  hidden: ReadonlySet<string>,
  preferences: TagPreferences,
) {
  const counts = new Map<MediaType, number>();
  if (!index) return counts;
  for (const item of items) {
    if (!index.get(item.id)?.includes(query) || hasHiddenTag(item, hidden, preferences)) continue;
    const type = normalizeMediaType(item.mediaType);
    counts.set(type, (counts.get(type) ?? 0) + 1);
  }
  return counts;
}

export function compareMedia(a: Anime, b: Anime, sortMode: SortMode) {
  if (sortMode === "oldest") return a.id - b.id;
  if (sortMode === "personal") return (b.score || 0) - (a.score || 0);
  if (sortMode === "global") return (b.globalScore || 0) - (a.globalScore || 0);
  if (sortMode === "progress") return b.progress / Math.max(b.total, 1) - a.progress / Math.max(a.total, 1);
  if (sortMode === "title") return compareTitles(a.title, b.title);
  // user_subjects.id is AUTOINCREMENT. Unlike updatedAt it stays fixed after edits.
  return b.id - a.id;
}
