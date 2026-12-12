import type { Anime } from "./tracker-types";

export type MusicGroupMode = "artist" | "album" | "year";

function musicGroupLabel(item: Anime, mode: MusicGroupMode): string {
  if (mode === "artist") return item.musicArtist || "歌手未记录";
  if (mode === "album") return item.musicAlbum || "单曲";
  return item.metadata?.year ? String(item.metadata.year) : "年份未记录";
}

export function groupMusicBy(items: Anime[], mode: MusicGroupMode) {
  const groups = new Map<string, Anime[]>();
  items.forEach((item) => {
    const label = musicGroupLabel(item, mode);
    const list = groups.get(label);
    if (list) list.push(item);
    else groups.set(label, [item]);
  });
  const entries = Array.from(groups.entries()).map(([label, list]) => ({ label, items: list }));
  if (mode === "year") {
    const yearOf = (label: string) => /^\d{4}$/.test(label) ? Number(label) : -1;
    entries.sort((a, b) => yearOf(b.label) - yearOf(a.label) || b.items.length - a.items.length);
  } else {
    entries.sort((a, b) => b.items.length - a.items.length || a.label.localeCompare(b.label, "zh-CN"));
  }
  return entries;
}

// Group the full result first so page boundaries never change ranking or totals.
export function musicShelfPage(groups: ReturnType<typeof groupMusicBy>, range: { start: number; end: number }) {
  const page = [];
  let offset = 0;
  for (const { label, items } of groups) {
    if (offset >= range.end) break;
    if (offset + items.length > range.start) {
      page.push({ label, total: items.length, items: items.slice(Math.max(0, range.start - offset), range.end - offset) });
    }
    offset += items.length;
  }
  return page;
}
