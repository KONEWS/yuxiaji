import { useState } from "react";
import { highResCoverUrl } from "../../../lib/client/catalog";
import { normalizeMediaMetadata } from "../../../lib/constants";
import { scoreLabels } from "../../../lib/tracker-data";
import {
  calendarSourceTokens,
  calendarEntryMatches,
  isTrackedCalendarEntry,
  setCalendarTracking,
} from "../../../lib/calendar-tracking";
import type { Anime, CalendarDay, CalendarEntry } from "../../../lib/tracker-types";
import type { Notify } from "./use-toast";
import type { LibraryData } from "./use-library-data";
import type { Navigation } from "./use-library-navigation";
import type { DialogState } from "./use-dialog-state";
import type { MediaWrites } from "./use-media-writes";

export type MediaActions = ReturnType<typeof useMediaActions>;

export function useMediaActions(
  library: LibraryData,
  dialogs: DialogState,
  { saveInBackground }: MediaWrites,
  { setActiveStatus }: Navigation,
  setToast: Notify,
) {
  const { anime, setAnime, stateLoaded, mediaLoadError } = library;
  const { completionId, setCompletionId, setModal, closeSecondary } = dialogs;
  const [calendarDay, setCalendarDay] = useState<CalendarDay>("五");

  const openCalendar = (day: CalendarDay = "all") => {
    // Keep the old interaction: the weekly schedule opens as a secondary
    // window over the library instead of navigating away from the page.
    setCalendarDay(day);
    setModal("calendar");
  };

  const rateAnime = (id: number, score: number, now: number) => {
    if (!stateLoaded || mediaLoadError) {
      setToast("待收藏核对完成后再修改");
      return;
    }
    const current = anime.find((item) => item.id === id);
    if (!current || current.mediaType === "visual") return;
    saveInBackground({ ...current, score, updatedAt: now }, `已评分 ${score} · ${scoreLabels[score]}`);
    setAnime((items) => items.map((item) => (item.id === id ? { ...item, score, updatedAt: now } : item)));
  };

  const adjust = (id: number, delta: number, now: number) => {
    if (!stateLoaded || mediaLoadError) {
      setToast("待收藏核对完成后再修改");
      return;
    }
    const current = anime.find((item) => item.id === id);
    const nextProgress = current ? Math.min(current.total, Math.max(0, current.progress + delta)) : 0;
    if (current)
      saveInBackground(
        {
          ...current,
          progress: nextProgress,
          status: current.status === "wish" && nextProgress > 0 ? "watching" : current.status,
          updatedAt: now,
        },
        delta > 0 ? "已记录一集" : "已撤销一集",
      );
    setAnime((items) =>
      items.map((item) =>
        item.id === id
          ? {
              ...item,
              progress: nextProgress,
              status: item.status === "wish" && nextProgress > 0 ? "watching" : item.status,
              updatedAt: now,
            }
          : item,
      ),
    );
    if (current && delta > 0 && current.status !== "finished" && nextProgress >= current.total) {
      setCompletionId(id);
      setModal("complete");
      return;
    }
  };
  const completeAnime = (now: number) => {
    if (completionId === null) return;
    const current = anime.find((item) => item.id === completionId);
    if (current)
      saveInBackground(
        { ...current, progress: current.total, status: "finished", updatedAt: now },
        "已标记为已完成",
      );
    setAnime((items) =>
      items.map((item) =>
        item.id === completionId ? { ...item, progress: item.total, status: "finished", updatedAt: now } : item,
      ),
    );
    closeSecondary(() => setActiveStatus("finished"));
  };

  const toggleCalendarTracking = (entry: CalendarEntry, now: number) => {
    const existing = anime.find((item) => calendarEntryMatches(item, entry));
    if (existing) {
      const tracked = !isTrackedCalendarEntry(entry, [existing]);
      const updated = setCalendarTracking(
        { ...existing, metadata: normalizeMediaMetadata(existing.metadata) },
        tracked,
      );
      setAnime((items) => items.map((item) => (item.id === existing.id ? updated : item)));
      saveInBackground(updated, tracked ? "已恢复追更，原收藏内容已保留" : "已取消追更，收藏和进度已保留");
      return;
    }
    const providers = calendarSourceTokens(entry.source);
    const sourceIds = { ...(entry.sourceIds || {}) };
    if (entry.subjectId && providers.includes("bangumi")) sourceIds.bangumi ||= String(entry.subjectId);
    const primaryProvider = providers[0] || "manual";
    const source =
      primaryProvider === "bangumi" || primaryProvider === "anilist" || primaryProvider === "animeschedule"
        ? primaryProvider
        : "manual";
    const newItem: Anime = {
      // An optimistic calendar item has no searchable number until the server confirms it.
      id: -now,
      title: entry.title,
      jp: entry.jp,
      subjectId: source === "bangumi" ? entry.subjectId : undefined,
      note: `从星期${entry.day}放送表加入`,
      progress: 0,
      total: 12,
      status: "watching",
      kind: "coral",
      image: entry.coverUrl || highResCoverUrl(entry.coverQuery),
      next: entry.meta,
      mediaType: "anime",
      unit: "集",
      source,
      collection: "",
      tags: ["放送追更"],
      metadata: normalizeMediaMetadata({ sources: sourceIds, calendarTracking: true }),
      updatedAt: now,
    };
    setAnime((items) => [...items, newItem]);
    saveInBackground(newItem, "已加入追番并保存到合集");
  };

  return {
    calendarDay,
    openCalendar,
    onAdjust: (id: number, delta: number) => adjust(id, delta, Date.now()),
    onRate: (id: number, score: number) => rateAnime(id, score, Date.now()),
    toggleCalendarTracking: (entry: CalendarEntry) => toggleCalendarTracking(entry, Date.now()),
    confirmCompletion: () => completeAnime(Date.now()),
  };
}
