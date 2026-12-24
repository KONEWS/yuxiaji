import { useEffect, useMemo, useState } from "react";
import {
  isCollectionMediaType,
  normalizeMediaType,
  normalizeTagPreferences,
  tagDisplayName,
  type TagPreferences,
} from "../../../lib/constants";
import { queueClientCache } from "../../../lib/client-cache";
import { parseTagAliases } from "../../../lib/tag-aliases";
import {
  countTags,
  libraryControls,
  mediaInScope,
  hasHiddenTag,
  hiddenTagLabels,
  mediaSearchIndex,
  mediaSearchGroups,
  compareMedia,
} from "../../../lib/library-filters";
import { collectionResults } from "../../../lib/collection-number";
import type { Anime, MediaType } from "../../../lib/tracker-types";
import type { Navigation } from "./use-library-navigation";
import type { Preferences } from "./use-preferences";

const TAG_PREFERENCES_KEY = "yuexiaji:tag-preferences:v1";

function readClientCache<T>(key: string): T | null {
  if (typeof window === "undefined") return null;
  try {
    const value = window.localStorage.getItem(key);
    return value ? (JSON.parse(value) as T) : null;
  } catch {
    return null;
  }
}

export function useMediaFilters(anime: Anime[], navigation: Navigation, preferences: Preferences) {
  const { activeMedia, activeStatus, activeCollection, includeStandaloneMedia, selectedSort, search } = navigation;
  const [minimumScore, setScoreFloor] = useState(0);
  const { sortMode, scoreFloor, sortOptions } = libraryControls(activeMedia, selectedSort, minimumScore);
  const [ratingScope, setRatingScope] = useState<"all" | "personal" | "global">("personal");
  const [activeTags, setActiveTags] = useState<string[]>([]);
  const [musicAlbum, setMusicAlbum] = useState("all");
  const [musicArtist, setMusicArtist] = useState("all");
  const [musicLyricist, setMusicLyricist] = useState("all");
  const [animeSongsOnly, setAnimeSongsOnly] = useState(false);
  const [visualSubtype, setVisualSubtype] = useState("all");
  const [videoSubtype, setVideoSubtype] = useState("all");
  const [hideDropped, setHideDropped] = useState(false);
  const [local] = useState(() => {
    const cached = readClientCache<{ aliases?: unknown }>(TAG_PREFERENCES_KEY);
    const aliases = cached?.aliases ?? {};
    return { initial: normalizeTagPreferences(cached), aliases, invalid: !parseTagAliases(aliases) };
  });
  const [localTags, setTagPreferences] = useState<TagPreferences>(local.initial);
  useEffect(() => {
    // Preserve the original local-only list, even if it is too large to
    // migrate. Never mirror a confirmed account's aliases to unscoped storage.
    if (localTags !== local.initial) queueClientCache(TAG_PREFERENCES_KEY, { ...localTags, aliases: local.aliases });
  }, [localTags, local]);
  const cloud = preferences.cloudAliases?.tagAliases;
  // V1 storage was not scoped to a session. Only a confirmed "never saved"
  // may opt this browser into the old display names, never a failed read.
  const useLocalAliases = preferences.preferencesReady && cloud === null;
  const tagPreferences = useMemo(() => useLocalAliases ? localTags : { ...localTags, aliases: cloud ?? {} },
    [localTags, cloud, useLocalAliases]);
  const invalidLocal = useLocalAliases && local.invalid;
  const scopedAnime = useMemo(
    () => mediaInScope(anime, activeMedia, includeStandaloneMedia, activeStatus, activeCollection),
    [anime, activeMedia, includeStandaloneMedia, activeStatus, activeCollection],
  );
  const tagCounts = useMemo(() => countTags(scopedAnime, tagPreferences), [scopedAnime, tagPreferences]);
  const mediaTags = useMemo(() => new Set(tagCounts.map((entry) => entry.label)), [tagCounts]);
  const hiddenTagSet = useMemo(() => hiddenTagLabels(tagPreferences), [tagPreferences]);
  useEffect(() => {
    if (activeTags.every((tag) => mediaTags.has(tag))) return;
    const timer = window.setTimeout(() => {
      setActiveTags((current) => current.filter((tag) => mediaTags.has(tag)));
    }, 0);
    return () => window.clearTimeout(timer);
  }, [activeTags, mediaTags]);
  const taggedAnime = useMemo(() => {
    if (!activeTags.length && !hiddenTagSet.size) return scopedAnime;
    return scopedAnime.filter((item) => {
      if (hasHiddenTag(item, hiddenTagSet, tagPreferences)) return false;
      if (!activeTags.length) return true;
      const labels = new Set(item.tags.map((tag) => tagDisplayName(tag, tagPreferences)));
      return activeTags.every((tag) => labels.has(tag));
    });
  }, [scopedAnime, activeTags, hiddenTagSet, tagPreferences]);
  const normalizedListQuery = search.text;
  const searchingLibrary = Boolean(normalizedListQuery);
  const searchIndex = useMemo(
    () => (searchingLibrary ? mediaSearchIndex(anime) : null),
    [anime, searchingLibrary],
  );
  const searchGroups = useMemo(
    () => mediaSearchGroups(anime, searchIndex, normalizedListQuery, hiddenTagSet, tagPreferences),
    [anime, searchIndex, normalizedListQuery, hiddenTagSet, tagPreferences],
  );
  const mediaResults = useMemo(
    () =>
      collectionResults(anime, search, () =>
        taggedAnime
          .filter((item) => {
            const inSearch =
              !normalizedListQuery || Boolean(searchIndex?.get(item.id)?.includes(normalizedListQuery));
            const inMusicFacet =
              activeMedia !== "music" ||
              ((musicAlbum === "all" || item.musicAlbum === musicAlbum) &&
                (musicArtist === "all" || item.musicArtist === musicArtist) &&
                (musicLyricist === "all" || item.lyricist === musicLyricist) &&
                (!animeSongsOnly || item.animeSong));
            const inVisualFacet =
              activeMedia !== "visual" || visualSubtype === "all" || item.visualSubtype === visualSubtype;
            const inVideoFacet =
              activeMedia !== "video" || videoSubtype === "all" || item.videoSubtype === videoSubtype;
            const passesDroppedFilter = !(
              (activeMedia === "all" || isCollectionMediaType(activeMedia)) &&
              activeStatus === "all" &&
              hideDropped &&
              item.status === "dropped"
            );
            const score =
              ratingScope === "personal"
                ? item.score || 0
                : ratingScope === "global"
                  ? item.globalScore || 0
                  : Math.max(item.score || 0, item.globalScore || 0);
            return (
              inSearch &&
              inMusicFacet &&
              inVisualFacet &&
              inVideoFacet &&
              passesDroppedFilter &&
              score >= scoreFloor
            );
          })
          .sort((a, b) => compareMedia(a, b, sortMode)),
      ),
    [
      anime,
      search,
      taggedAnime,
      activeStatus,
      activeMedia,
      normalizedListQuery,
      searchIndex,
      musicAlbum,
      musicArtist,
      musicLyricist,
      animeSongsOnly,
      visualSubtype,
      videoSubtype,
      hideDropped,
      scoreFloor,
      ratingScope,
      sortMode,
    ],
  );
  const { statusCounts, activeMediaCounts } = useMemo(() => {
    const statusCounts = { watching: 0, wish: 0, finished: 0, library: 0, dropped: 0, all: anime.length };
    const activeMediaCounts: Record<MediaType, number> = {
      anime: 0,
      movie: 0,
      tv: 0,
      game: 0,
      light_novel: 0,
      manga: 0,
      music: 0,
      visual: 0,
      video: 0,
    };
    for (const item of anime) {
      const type = normalizeMediaType(item.mediaType);
      if (isCollectionMediaType(type)) {
        statusCounts[item.status]++;
        if (item.status !== "watching") continue;
      }
      activeMediaCounts[type]++;
    }
    return { statusCounts, activeMediaCounts };
  }, [anime]);
  const visibleAnime = mediaResults.items;

  // Use the matched work's own layout without changing the user's filters.
  const resultMedia = !mediaResults.byNumber
    ? activeMedia
    : visibleAnime.length && visibleAnime.every((item) => item.mediaType === visibleAnime[0].mediaType)
      ? normalizeMediaType(visibleAnime[0].mediaType)
      : "all";

  return {
    byNumber: mediaResults.byNumber,
    activeMediaCounts,
    searchingLibrary,
    controls: {
      pageSignature: JSON.stringify([
        activeMedia, activeStatus, activeCollection, includeStandaloneMedia, search, sortMode,
        activeTags, tagPreferences.hidden, hideDropped, ratingScope, scoreFloor,
        musicAlbum, musicArtist, musicLyricist, animeSongsOnly, visualSubtype, videoSubtype,
      ]),
      visibleAnime,
      activeMedia: resultMedia,
      statusCounts,
      searchGroups,
      ratingScope,
      setRatingScope,
      scoreFloor,
      setScoreFloor,
      activeTags,
      setActiveTags,
      tagCounts,
      setTagPreferences,
      aliasControls: {
        values: tagPreferences.aliases,
        localOnly: useLocalAliases && Object.keys(localTags.aliases).length > 0,
        invalidLocal,
        save: invalidLocal ? undefined : preferences.saveAliases,
      },
      hideDropped,
      setHideDropped,
      sortOptions,
      sortMode,
      musicAlbum,
      setMusicAlbum,
      musicArtist,
      setMusicArtist,
      musicLyricist,
      setMusicLyricist,
      animeSongsOnly,
      setAnimeSongsOnly,
      visualSubtype,
      setVisualSubtype,
      videoSubtype,
      setVideoSubtype,
    },
  };
}
