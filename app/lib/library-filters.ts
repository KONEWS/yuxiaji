import type { Anime, MediaTab, SortMode, Status, TagEntry, TagPreferences } from "./tracker-types";
// @ts-expect-error Node's native TypeScript tests require the explicit extension.
import { isCollectionMediaType, normalizeMediaType, tagDisplayName } from "./constants.ts";

const sortOptions: { value: SortMode; label: string }[] = [
  { value: "newest", label: "最新添加" },
  { value: "oldest", label: "最早添加" },
  { value: "personal", label: "个人评分从高到低" },
  { value: "global", label: "Bangumi 评分从高到低" },
  { value: "progress", label: "进度从高到低" },
  { value: "title", label: "标题排序" },
];
const gallerySortOptions = sortOptions.filter(({ value }) => value === "newest" || value === "oldest" || value === "title");

// Apply the same controls to the toolbar and the results without resetting other tabs.
export function libraryControls(media: MediaTab, sortMode: SortMode, scoreFloor: number) {
  if (media !== "visual") return { sortOptions, sortMode, scoreFloor };
  return {
    sortOptions: gallerySortOptions,
    sortMode: gallerySortOptions.find(option => option.value === sortMode)?.value ?? "newest",
    scoreFloor: 0,
  };
}

export function mediaInScope(items: Anime[], media: MediaTab, includeStandalone: boolean, status: Status | "all", collection: string) {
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
    return { label, rawTags, count: group.count, pinned: rawTags.some((tag) => pinned.has(tag)), hidden: rawTags.every((tag) => hidden.has(tag)) };
  }).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, "zh-CN"));
}
