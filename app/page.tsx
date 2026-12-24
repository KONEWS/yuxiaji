"use client";

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { ClientApiError, customBackgroundUrl, fetchSubjectDetail, highResCoverUrl, loadAiringSchedules, loadDevices, loadMedia, loadTrackerState, removeDevice, removeMedia, saveDevice, saveMedia, saveTrackerState, searchRemoteAnime, uploadAvatar, uploadCustomBackground, uploadMediaImage, type DevicePayload, type MediaStorageLink, type MediaRecordPayload, type MediaUpdatePayload } from "./lib/client-api";
import { DEFAULT_AVATAR_INITIAL, defaultDeviceCategoryLabels, defaultDeviceSubCategories, defaultSyncSettings, defaultTagPreferences, deviceCategoriesForPreferences, isCollectionMediaType, normalizeDeviceCategoryLabels, normalizeDeviceSubCategories, normalizeMediaMetadata, normalizeMediaType, normalizeSyncSettings, normalizeTagPreferences, normalizeMediaSubtype, normalizeVideoSubtypeLabels, normalizeVisualSubtypeLabels, tagDisplayName, type DeviceCategoryId, type DeviceCategoryLabels, type DeviceSubCategoryMap, type SyncField, type SyncProvider, type SyncSettings, type TagPreferences, type SubtypeLabels, type SubtypeMedia } from "./lib/constants";
import { detailFromHistory, libraryLocation } from "./lib/library-location";
import { CollectionSummary } from "./components/tracker/collection-summary";
import { protectUnsavedChanges } from "./components/tracker/use-dialog-behavior";
import { DeviceLibrary, normalizeDevice } from "./components/tracker/device-library";
import { CoverImage } from "./components/tracker/common";
import { defaultBackgroundTransform, defaultCoverFraming, normalizeBackgroundTransform, type BackgroundTransform } from "./lib/cover-framing";
import { MediaLibrary } from "./components/tracker/media-library";
import { DeviceModal, DeviceSubCategoryModal, ReceiptModal, AddModal, CalendarModal, CollectionManagerModal, CollectionModal, CompletionModal, DetailDrawer, SubtypeModal, ConnectivityModal, SyncMenu, SyncModal } from "./components/tracker/lazy-dialogs";
import { MoonThemeButton } from "./components/tracker/theme";
import { SettingsModal } from "./components/tracker/settings-modal";
import { LazyPanel } from "./components/tracker/lazy-panel";
import { ActionButton } from "./components/tracker/ui";
import { LibraryCache, removeLegacyCache, watchLogout } from "./lib/library-cache";
import { flushClientCache, queueClientCache } from "./lib/client-cache";
import { countTags, libraryControls, mediaInScope } from "./lib/library-filters";
import { collectionNumber, collectionQuery, collectionResults } from "./lib/collection-number";
import { defaultMediaOrder, formatBeijingTime, mediaSettings, normalizeMediaOrder, sanitizeCollectionName, scoreLabels, splitTags } from "./lib/tracker-data";
import { mediaTags } from "./lib/organize-media";
import { changedFields, DeviceDraftWriter, mergePendingChanges, PreferenceWriter, requireMediaTarget } from "./lib/client-save-state";
import { calendarSourceTokens, calendarEntryMatches, isTrackedCalendarEntry, setCalendarTracking } from "./lib/calendar-tracking";
import { refreshBangumiRecords } from "./lib/agent-hikari";
import { normalizeMediaSource } from "./lib/media-source";
import { mediaImageUrl, normalizeMediaImages, type AddForm, type AiringSchedule, type Anime, type CalendarDay, type CalendarEntry, type Device, type DeviceForm, type LayoutMode, type MediaTab, type MediaType, type Modal, type SearchResult, type SortMode, type Status, type SyncTarget, type View } from "./lib/tracker-types";

const TAG_PREFERENCES_KEY = "yuexiaji:tag-preferences:v1";

type CachedTrackerState = {
  collections?: string[];
  bangumiSyncTypes?: MediaType[];
  syncSettings?: SyncSettings;
  mediaOrder?: unknown[];
  deviceSubCategories?: Partial<Record<DeviceCategoryId, string[]>>;
  deviceCategoryLabels?: Partial<Record<DeviceCategoryId, string>>;
  visualSubtypeLabels?: Partial<SubtypeLabels>;
  videoSubtypeLabels?: Partial<SubtypeLabels>;
  avatarImage?: string;
  font?: string;
  softness?: number;
  backgroundVersion?: number;
  backgroundTransform?: BackgroundTransform;
  primaryColor?: string;
  accentColor?: string;
  titleMode?: string;
};

function readClientCache<T>(key: string): T | null {
  if (typeof window === "undefined") return null;
  try {
    const value = window.localStorage.getItem(key);
    return value ? JSON.parse(value) as T : null;
  } catch {
    return null;
  }
}

function parseBangumiSubjectId(value: string) {
  const input = value.trim();
  const match = input.match(/^(?:bangumi|bgm)\s*[:#]?\s*(\d+)$/i) || input.match(/(?:bgm|bangumi)\.tv\/subject\/(\d+)/i) || input.match(/^(\d+)$/);
  const id = match ? Number(match[1]) : NaN;
  return Number.isInteger(id) && id > 0 ? id : undefined;
}

function parseVndbId(value: string) {
  const input = value.trim();
  const match = input.match(/^(?:vndb\s*[:#]?\s*)?(v\d+)$/i) || input.match(/(?:vndb\.org\/)(v\d+)/i);
  return match ? match[1].toLowerCase() : undefined;
}

function detailToSearchResult(detail: SearchResult & { summary?: string; overview?: string; rating?: number; score?: number; coverImage?: string; image?: string; originalTitle?: string; metadata?: ReturnType<typeof normalizeMediaMetadata> }) {
  return {
    id: detail.id,
    title: detail.title,
    jp: detail.originalTitle || detail.jp || "",
    originalTitle: detail.originalTitle || detail.jp || "",
    total: detail.total || 0,
    date: detail.date || "",
    year: detail.year,
    source: detail.source || "bangumi",
    externalId: detail.externalId,
    image: detail.coverImage || detail.image || "",
    coverImage: detail.coverImage || detail.image || "",
    overview: detail.overview || detail.summary || "",
    rating: detail.rating || detail.score || 0,
    genres: detail.genres || [],
    metadata: detail.metadata,
  } satisfies SearchResult;
}

function parseLoadedMetadata(value: unknown) {
  if (typeof value !== "string") return normalizeMediaMetadata(value);
  try { return normalizeMediaMetadata(JSON.parse(value)); } catch { return normalizeMediaMetadata(); }
}

function normalizeLoadedTags(value: unknown) {
  let values: unknown[] = [];
  if (Array.isArray(value)) values = value;
  else if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      values = Array.isArray(parsed) ? parsed : splitTags(value);
    } catch {
      values = splitTags(value);
    }
  }
  return Array.from(new Set(values.map((tag) => String(tag).trim()).filter(Boolean)));
}

function normalizeLoadedAnime(item: Partial<Anime> & Record<string, unknown>, index = 0): Anime {
  const mediaType = normalizeMediaType(typeof item.mediaType === "string" ? item.mediaType : typeof item.type === "string" ? item.type : "anime");
  const kind = item.kind === "coral" || item.kind === "yellow" || item.kind === "girls" || item.kind === "escape" ? item.kind : "coral";
  const rawSubjectId = Number(item.subjectId);
  const subjectId = ["visual", "movie", "tv", "video"].includes(mediaType) || !Number.isSafeInteger(rawSubjectId) || rawSubjectId <= 0 ? undefined : rawSubjectId;
  const tracksProgress = !["music", "visual", "movie", "video"].includes(mediaType);
  const defaultTotal = mediaType === "game" ? 100 : 12;
  const rawTotal = Number(item.total);
  const total = tracksProgress && Number.isFinite(rawTotal) && rawTotal > 0 ? Math.floor(rawTotal) : tracksProgress ? defaultTotal : 1;
  const rawProgress = Number(item.progress);
  const progress = tracksProgress && Number.isFinite(rawProgress) ? Math.min(total, Math.max(0, Math.floor(rawProgress))) : 0;
  const rawId = Number(item.id);
  const score = Number(item.score);
  const globalScore = Number(item.globalScore);
  const loadedTags = normalizeLoadedTags(item.tags);
  const loadedCharacterTags = normalizeLoadedTags(item.characterTags);
  const personalTags = Array.from(new Set([...loadedTags, ...loadedCharacterTags]));
  const storedImage = mediaType === "visual" ? undefined : typeof (item.image ?? item.cover) === "string" ? String(item.image ?? item.cover) : undefined;
  const image = !subjectId && storedImage?.startsWith("/api/cover?") ? undefined : storedImage;
  const thumbnail = typeof item.thumbnail === "string" ? item.thumbnail : ["visual", "video"].includes(mediaType) && typeof item.image === "string" ? item.image : undefined;
  return {
    id: Number.isSafeInteger(rawId) && rawId > 0 ? rawId : -(Date.now() + index),
    revision: typeof item.revision === "string" ? item.revision : undefined,
    title: typeof item.title === "string" && item.title.trim() ? item.title : "未命名番剧",
    jp: typeof item.jp === "string" ? item.jp : "",
    note: typeof item.note === "string" ? item.note : typeof item.description === "string" ? item.description : "",
    progress,
    total,
    status: item.status === "wish" || item.status === "finished" || item.status === "library" || item.status === "dropped" ? item.status : "watching",
    kind,
    score: mediaType !== "visual" && Number.isInteger(score) && score >= 1 && score <= 10 ? score : undefined,
    next: typeof item.next === "string" ? item.next : undefined,
    image,
    cover: typeof item.cover === "string" ? item.cover : undefined,
    thumbnail,
    images: normalizeMediaImages(item.images, mediaType === "visual" ? thumbnail : ""),
    subjectId,
    mediaType,
    unit: typeof item.unit === "string" ? item.unit : mediaSettings[mediaType].unit,
    globalScore: mediaType !== "visual" && Number.isFinite(globalScore) && globalScore > 0 && globalScore <= 10 ? globalScore : undefined,
    source: ["visual", "movie", "tv", "video"].includes(mediaType) ? (mediaType === "visual" && item.source === "local" ? "local" : "manual") : normalizeMediaSource(typeof item.source === "string" ? item.source : undefined, subjectId ? "bangumi" : "manual"),
    collection: sanitizeCollectionName(typeof item.collection === "string" ? item.collection : ""),
    tags: personalTags,
    musicAlbum: typeof item.musicAlbum === "string" ? item.musicAlbum : "",
    musicArtist: typeof item.musicArtist === "string" ? item.musicArtist : "",
    lyricist: typeof item.lyricist === "string" ? item.lyricist : "",
    composer: typeof item.composer === "string" ? item.composer : "",
    animeSong: Boolean(item.animeSong),
    visualSubtype: normalizeMediaSubtype(item.visualSubtype),
    videoSubtype: normalizeMediaSubtype(item.videoSubtype),
    sourceUrl: typeof item.sourceUrl === "string" ? item.sourceUrl : "",
    pixivPid: typeof item.pixivPid === "string" ? item.pixivPid : "",
    author: typeof item.author === "string" ? item.author : "",
    twitterSource: typeof item.twitterSource === "string" ? item.twitterSource : "",
    characterTags: [],
    metadata: parseLoadedMetadata(item.metadata),
    platform: typeof item.platform === "string" ? item.platform : undefined,
    creator: typeof item.creator === "string" ? item.creator : undefined,
    duration: typeof item.duration === "string" ? item.duration : undefined,
    storageLinks: Array.isArray(item.storageLinks) ? item.storageLinks as Anime["storageLinks"] : [],
    updatedAt: typeof item.updatedAt === "number" && Number.isFinite(item.updatedAt) && item.updatedAt >= 0 ? item.updatedAt : 0,
  };
}

function mediaPayload(item: Anime, id?: number): MediaRecordPayload {
  const tags = mediaTags(item);
  return {
    ...(id ? { id } : {}),
    mediaType: item.mediaType || "anime",
    subjectId: item.subjectId ?? null,
    title: item.title,
    jp: item.jp,
    note: item.note,
    progress: item.progress,
    total: item.total,
    status: item.status,
    kind: item.kind,
    ...(item.mediaType === "visual" ? {} : { score: item.score ?? null, globalScore: item.globalScore ?? null }),
    next: item.next ?? null,
    image: item.image || "",
    cover: item.cover,
    thumbnail: item.thumbnail || "",
    ...(item.mediaType === "visual" ? { images: (item.images || []).map((image) => ({ ...image, url: mediaImageUrl(image), thumbnail: image.thumbnail || mediaImageUrl(image) })) } : {}),
    source: item.source,
    collection: item.collection,
    tags,
    musicAlbum: item.musicAlbum,
    musicArtist: item.musicArtist,
    lyricist: item.lyricist,
    composer: item.composer,
    animeSong: item.animeSong,
    visualSubtype: item.visualSubtype,
    videoSubtype: item.videoSubtype,
    sourceUrl: item.sourceUrl,
    pixivPid: item.pixivPid,
    author: item.author,
    twitterSource: item.twitterSource,
    characterTags: [],
    metadata: item.metadata,
    platform: item.platform,
    creator: item.creator,
    duration: item.duration,
  };
}




function emptyAddForm(): AddForm {
  return {
    title: "", jp: "", total: 12, status: "watching", note: "", image: "", thumbnail: "", images: [],
    mediaType: "anime", collection: "", tags: "", musicAlbum: "", musicArtist: "", lyricist: "", composer: "",
    source: "", animeSong: false, visualSubtype: "other", videoSubtype: "other", sourceUrl: "", pixivPid: "",
    author: "", twitterSource: "", characterTags: "", metadata: normalizeMediaMetadata(),
  };
}

// The Worker decides on each request whether the administrator can enter.
export const dynamic = "force-dynamic";

export default function Home() {
  const [anime, setAnime] = useState<Anime[]>([]);
  const [modal, setModal] = useState<Modal>(null);
  const [securityAutoOpen, setSecurityAutoOpen] = useState(false);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("security") !== "1" && !params.has("baidu")) return;
    const timer = window.setTimeout(() => {
      setSecurityAutoOpen(true);
      setModal("settings");
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);
  const [closingModal, setClosingModal] = useState<NonNullable<Modal> | null>(null);
  const [calendarDay, setCalendarDay] = useState<CalendarDay>("五");
  const [activeStatus, setActiveStatus] = useState<Status | "all">("watching");
  const [activeMedia, setActiveMedia] = useState<MediaType | "all">("all");
  const [includeStandaloneMedia, setIncludeStandaloneMedia] = useState(false);
  const [mediaOrder, setMediaOrder] = useState<MediaTab[]>(defaultMediaOrder);
  const [selectedSort, setSortMode] = useState<SortMode>("newest");
  const [minimumScore, setScoreFloor] = useState(0);
  const { sortMode, scoreFloor, sortOptions } = libraryControls(activeMedia, selectedSort, minimumScore);
  const [ratingScope, setRatingScope] = useState<"all" | "personal" | "global">("personal");
  const [collections, setCollections] = useState<string[]>([]);
  const [activeCollection, setActiveCollection] = useState("all");
  const [activeTags, setActiveTags] = useState<string[]>([]);
  const [musicAlbum, setMusicAlbum] = useState("all");
  const [musicArtist, setMusicArtist] = useState("all");
  const [musicLyricist, setMusicLyricist] = useState("all");
  const [animeSongsOnly, setAnimeSongsOnly] = useState(false);
  const [visualSubtype, setVisualSubtype] = useState("all");
  const [visualSubtypeLabels, setVisualSubtypeLabels] = useState<SubtypeLabels>(normalizeVisualSubtypeLabels);
  const [videoSubtype, setVideoSubtype] = useState("all");
  const [videoSubtypeLabels, setVideoSubtypeLabels] = useState<SubtypeLabels>(normalizeVideoSubtypeLabels);
  const [thumbnailUploading, setThumbnailUploading] = useState(false);
  const [returnToAdd, setReturnToAdd] = useState(false);
  const [collectionName, setCollectionName] = useState("");
  const [hideDropped, setHideDropped] = useState(false);
  const [completionId, setCompletionId] = useState<number | null>(null);
  const [detailId, setDetailId] = useState<number | null>(null);
  const [listQuery, setListQuery] = useState("");
  const deferredListQuery = useDeferredValue(listQuery);
  const [query, setQuery] = useState("");
  const [searchVersion, setSearchVersion] = useState(0);
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [searchAttempted, setSearchAttempted] = useState(false);
  const [font, setFont] = useState("modern");
  const [primaryColor, setPrimaryColor] = useState("#66CCFF");
  const [accentColor, setAccentColor] = useState("#8B8CD8");
  const [softness, setSoftness] = useState(72);
  const [avatarUrl, setAvatarUrl] = useState("");
  const [titleMode, setTitleMode] = useState("cn");
  const [backgroundVersion, setBackgroundVersion] = useState(0);
  const [backgroundTransform, setBackgroundTransform] = useState(defaultBackgroundTransform);
  const [backgroundUploading, setBackgroundUploading] = useState(false);
  const [beijingTime, setBeijingTime] = useState("北京时间");
  const [cloudChanged, setCloudChanged] = useState(false);
  const [stateLoaded, setStateLoaded] = useState(false);
  const [toast, setToast] = useState("");
  const [preferencesReady, setPreferencesReady] = useState(false);
  const [preferencesError, setPreferencesError] = useState("");
  const [preferencesRetry, setPreferencesRetry] = useState(0);
  const [preferencesSaving, setPreferencesSaving] = useState(false);
  const preferenceWriter = useRef(new PreferenceWriter<Record<string, unknown>>());
  const [mediaSaveStates, setMediaSaveStates] = useState<Record<number, string>>({});
  const batchLock = useRef(false);
  const [batchBusy, setBatchBusy] = useState(false);
  const beginBatch = () => {
    if (batchLock.current) return;
    batchLock.current = true;
    setBatchBusy(true);
    return () => { batchLock.current = false; setBatchBusy(false); };
  };
  const confirmedMedia = useRef(new Map<number, Anime>());
  const failedMediaSaves = useRef(new Map<number, { item: Anime; original?: Anime }>());
  const pendingMediaChanges = useRef(new Map<number, Map<number, { patch: MediaUpdatePayload; originalRevision?: string }>>());
  const createRequests = useRef(new Map<number, { key: string; payload: MediaRecordPayload; correctable?: boolean }>());
  const addDraftId = useRef<number | null>(null);
  const detailRequest = useRef(0);
  const selectedDetailRequest = useRef<AbortController | null>(null);
  const deviceDraftWriter = useRef(new DeviceDraftWriter());
  const deviceDeletes = useRef(new Set<number>());
  const [tagPreferences, setTagPreferences] = useState<TagPreferences>(() => normalizeTagPreferences(readClientCache<unknown>(TAG_PREFERENCES_KEY) || defaultTagPreferences()));
  const [bangumiSyncTypes, setBangumiSyncTypes] = useState<MediaType[]>(["anime", "game", "light_novel", "manga", "music"]);
  const [syncSettings, setSyncSettings] = useState<SyncSettings>(() => defaultSyncSettings());
  const [syncing, setSyncing] = useState<SyncTarget | null>(null);
  const [syncDialogTarget, setSyncDialogTarget] = useState<SyncTarget | null>(null);
  const [airingSchedules, setAiringSchedules] = useState<AiringSchedule[]>([]);
  const [addForm, setAddForm] = useState<AddForm>(emptyAddForm);
  const [selectedView, setSelectedView] = useState<View>("acg");
  const search = useMemo(() => collectionQuery(deferredListQuery, selectedView), [deferredListQuery, selectedView]);
  const activeView = search.view;
  const setActiveView = (view: View) => {
    if (search.exact) setListQuery("");
    setSelectedView(view);
  };
  const [locationReady, setLocationReady] = useState(false);
  const detailGuard = useRef<(() => boolean) | null>(null);
  const detailNavigation = useRef<AbortController | null>(null);
  const restoreAfterClose = useRef<number | undefined>(undefined);
  useEffect(() => {
    // A reload mounts the library without a drawer. Preserve the router's other fields.
    if (history.state?.libraryDetail !== undefined) {
      const state = { ...history.state };
      delete state.libraryDetail;
      history.replaceState(state, "", location.href);
    }
    const start = libraryLocation(location.search);
    const timer = setTimeout(() => {
      setSelectedView(start.view);
      setActiveMedia(start.media);
      setActiveStatus(start.status);
      setActiveCollection(start.collection);
      setIncludeStandaloneMedia(start.standalone);
      setSortMode(start.sort);
      setLocationReady(true);
    }, 0);
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => {
    if (!locationReady) return;
    const url = new URL(location.href);
    const params = url.searchParams;
    // Do not put search words, storage paths or private links in browser history.
    const defaults = libraryLocation("");
    const state = { view: selectedView, media: activeMedia, status: activeStatus, collection: activeCollection, sort: selectedSort };
    for (const [name, value] of Object.entries(state)) {
      if (value === defaults[name as keyof typeof state]) params.delete(name);
      else params.set(name, value);
    }
    if (includeStandaloneMedia) params.set("standalone", "1");
    else params.delete("standalone");
    if (url.href !== location.href) {
      params.delete("page");
      history.replaceState(history.state, "", url);
    }
  }, [locationReady, selectedView, activeMedia, activeStatus, activeCollection, selectedSort, includeStandaloneMedia]);
  const [devices, setDevices] = useState<Device[]>([]);
  const [devicesPersistable, setDevicesPersistable] = useState(false);
  const [devicesLoaded, setDevicesLoaded] = useState(false);
  const [mediaLoadError, setMediaLoadError] = useState("");
  const [deviceLoadError, setDeviceLoadError] = useState("");
  const [deviceCategoryTab, setDeviceCategoryTab] = useState<Device["category"] | "all">("all");
  const [deviceSubCategory, setDeviceSubCategory] = useState("all");
  const [deviceSubCategories, setDeviceSubCategories] = useState<DeviceSubCategoryMap>(() => defaultDeviceSubCategories());
  const [deviceCategoryLabels, setDeviceCategoryLabels] = useState<DeviceCategoryLabels>(() => defaultDeviceCategoryLabels());
  const [deviceCategoryManagerTab, setDeviceCategoryManagerTab] = useState<DeviceCategoryId>("audio");
  const [deviceStatusTab, setDeviceStatusTab] = useState<Device["status"] | "all">("all");
  const [deviceDraft, setDeviceDraft] = useState<Device | null>(null);
  const [deviceForm, setDeviceForm] = useState<DeviceForm | null>(null);
  const [receiptPreview, setReceiptPreview] = useState<Device | null>(null);
  const [acgLayout, setAcgLayout] = useState<LayoutMode>("grid");
  const [musicLayout, setMusicLayout] = useState<LayoutMode>("grid");
  const [deviceLayout, setDeviceLayout] = useState<LayoutMode>("grid");
  const mediaDragIndex = useRef<number | null>(null);
  const persistedMediaIds = useRef<Set<number>>(new Set());
  const mediaSaveQueues = useRef<Map<number, Promise<void>>>(new Map());
  const mediaServerIds = useRef<Map<number, number>>(new Map());
  const mediaLocalIds = useRef<Map<number, number>>(new Map());
  const mediaSaveVersions = useRef<Map<number, number>>(new Map());
  const layoutPreferencesLoaded = useRef(false);
  const libraryCache = useRef<LibraryCache | null>(null);
  const loadedDevices = useRef<Device[]>([]);
  const avatarPreferenceLoaded = useRef(false);
  const deviceCategories = useMemo(() => deviceCategoriesForPreferences(deviceCategoryLabels, deviceSubCategories), [deviceCategoryLabels, deviceSubCategories]);

  useEffect(() => {
    const updateClock = () => setBeijingTime(formatBeijingTime());
    updateClock();
    const timer = window.setInterval(updateClock, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const refreshAiringSchedules = async () => {
    const payload = await loadAiringSchedules();
    setAiringSchedules(payload.schedules);
    void libraryCache.current?.save("airing", payload.schedules);
  };

  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        const savedAcgLayout = window.localStorage.getItem("yuexiaji:acg-layout");
        const savedMusicLayout = window.localStorage.getItem("yuexiaji:music-layout");
        const savedDeviceLayout = window.localStorage.getItem("yuexiaji:device-layout");
        if (savedAcgLayout === "grid" || savedAcgLayout === "list") setAcgLayout(savedAcgLayout);
        if (savedMusicLayout === "grid" || savedMusicLayout === "list") setMusicLayout(savedMusicLayout);
        if (savedDeviceLayout === "grid" || savedDeviceLayout === "list") setDeviceLayout(savedDeviceLayout);
      } catch {
        // Local storage can be unavailable in privacy-restricted browsers.
      } finally {
        layoutPreferencesLoaded.current = true;
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!layoutPreferencesLoaded.current) return;
    try { window.localStorage.setItem("yuexiaji:acg-layout", acgLayout); } catch { /* ignore storage errors */ }
  }, [acgLayout]);

  useEffect(() => {
    if (!layoutPreferencesLoaded.current) return;
    try { window.localStorage.setItem("yuexiaji:music-layout", musicLayout); } catch { /* ignore storage errors */ }
  }, [musicLayout]);

  useEffect(() => {
    if (!layoutPreferencesLoaded.current) return;
    try { window.localStorage.setItem("yuexiaji:device-layout", deviceLayout); } catch { /* ignore storage errors */ }
  }, [deviceLayout]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        const savedAvatar = window.localStorage.getItem("yuexiaji:avatar");
        if (savedAvatar?.startsWith("data:image/")) setAvatarUrl(current => current || savedAvatar);
      } catch {
        // Local storage can be unavailable in privacy-restricted browsers.
      } finally {
        avatarPreferenceLoaded.current = true;
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!avatarPreferenceLoaded.current) return;
    try {
      if (avatarUrl) window.localStorage.setItem("yuexiaji:avatar", avatarUrl);
      else window.localStorage.removeItem("yuexiaji:avatar");
    } catch {
      window.setTimeout(() => setToast("头像保存失败，图片可能过大"), 0);
    }
  }, [avatarUrl]);

  const applyState = useCallback((saved: CachedTrackerState) => {
      if (!Object.keys(saved).length) {
        // A restored backup may have no user_state row. Discard any preview.
        saved = {
          collections: [], bangumiSyncTypes: ["anime", "game", "light_novel", "manga", "music"], syncSettings: defaultSyncSettings(),
          mediaOrder: defaultMediaOrder, deviceSubCategories: defaultDeviceSubCategories(), deviceCategoryLabels: defaultDeviceCategoryLabels(),
          visualSubtypeLabels: {}, videoSubtypeLabels: {}, avatarImage: "", font: "modern", softness: 72,
          primaryColor: "#66CCFF", accentColor: "#8B8CD8", titleMode: "cn",
        };
      }
      if (Array.isArray(saved.collections)) setCollections(Array.from(new Set(saved.collections.map(sanitizeCollectionName).filter(Boolean))));
      if (Array.isArray(saved.bangumiSyncTypes)) setBangumiSyncTypes(Array.from(new Set([...saved.bangumiSyncTypes.map((type) => normalizeMediaType(type)).filter((type) => ["anime", "game", "light_novel", "manga", "music"].includes(type)), "music"])) as MediaType[]);
      if (saved.syncSettings) setSyncSettings(normalizeSyncSettings(saved.syncSettings));
      if (Array.isArray(saved.mediaOrder)) setMediaOrder(normalizeMediaOrder(saved.mediaOrder));
      if (saved.deviceSubCategories) setDeviceSubCategories(normalizeDeviceSubCategories(saved.deviceSubCategories));
      if (saved.deviceCategoryLabels) setDeviceCategoryLabels(normalizeDeviceCategoryLabels(saved.deviceCategoryLabels));
      if (saved.visualSubtypeLabels) setVisualSubtypeLabels(normalizeVisualSubtypeLabels(saved.visualSubtypeLabels));
      if (saved.videoSubtypeLabels) setVideoSubtypeLabels(normalizeVideoSubtypeLabels(saved.videoSubtypeLabels));
      if (typeof saved.avatarImage === "string" && (saved.avatarImage.startsWith("/api/avatar") || saved.avatarImage.startsWith("data:image/"))) setAvatarUrl(saved.avatarImage);
      else if (!saved.avatarImage) setAvatarUrl(current => current.startsWith("data:image/") ? current : "");
      if (["modern", "round", "serif"].includes(saved.font || "")) setFont(saved.font!);
      if (typeof saved.softness === "number" && Number.isFinite(saved.softness)) setSoftness(Math.min(94, Math.max(35, saved.softness)));
      setBackgroundTransform(normalizeBackgroundTransform(saved.backgroundTransform));
      setBackgroundVersion(typeof saved.backgroundVersion === "number" && Number.isFinite(saved.backgroundVersion) ? Math.max(0, saved.backgroundVersion) : 0);
      if (typeof saved.primaryColor === "string" && /^#[0-9a-f]{6}$/i.test(saved.primaryColor)) setPrimaryColor(saved.primaryColor.toUpperCase());
      if (typeof saved.accentColor === "string" && /^#[0-9a-f]{6}$/i.test(saved.accentColor)) setAccentColor(saved.accentColor.toUpperCase());
      if (saved.titleMode === "cn" || saved.titleMode === "jp") setTitleMode(saved.titleMode);
  }, [setBangumiSyncTypes, setDeviceSubCategories, setDeviceCategoryLabels]);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    removeLegacyCache();
    const cache = new LibraryCache(controller.signal);
    libraryCache.current = cache;
    const stop = () => { active = false; controller.abort(); };
    const unsubscribe = watchLogout(stop);
    let lastCheck = 0;
    let checking = false;
    const recheck = async () => {
      if (!active || checking || document.hidden || Date.now() - lastCheck < 30000) return;
      checking = true;
      lastCheck = Date.now();
      try {
        if (await cache.changedSinceLoad() && active) setCloudChanged(true);
      } catch { /* Retain drafts when offline, retry on focus. */ }
      finally { checking = false; }
    };
    window.addEventListener("focus", recheck);
    document.addEventListener("visibilitychange", recheck);
    void cache.load("airing", async () => (await loadAiringSchedules({}, controller.signal)).schedules,
      schedules => setAiringSchedules(schedules)).catch(() => { /* retain the last schedule */ });

    void cache.load("preferences", async () => await loadTrackerState<CachedTrackerState>(controller.signal) ?? {}, (saved, confirmed) => {
      applyState(saved);
      if (confirmed) {
        setPreferencesReady(true);
        setPreferencesError("");
      }
    }).catch(() => {
      if (active) setPreferencesError("偏好设置读取失败，已暂停自动保存，请重新读取后再修改设置。");
    });
    void cache.load("media", async () => {
      const payload = await loadMedia({}, controller.signal);
      return payload.subjects.map((item, index) => normalizeLoadedAnime(item as Partial<Anime> & Record<string, unknown>, index));
    }, (loaded, confirmed) => {
      persistedMediaIds.current = new Set(loaded.map(item => item.id));
      setAnime(loaded);
      if (confirmed) {
        confirmedMedia.current = new Map(loaded.map(item => [item.id, item]));
        setMediaLoadError("");
      }
    }).catch(() => {
      if (active) setMediaLoadError("收藏读取失败，当前显示的缓存可能不是最新内容，请重新加载后编辑。");
    }).finally(() => { if (active) setStateLoaded(true); });
    void cache.load("devices", async () => (await loadDevices({}, controller.signal)).devices.map(normalizeDevice), (loaded, confirmed) => {
      loadedDevices.current = loaded;
      setDevices(loaded);
      if (confirmed) {
        setDevicesPersistable(true);
        setDeviceLoadError("");
      }
    }).catch(() => {
      if (active) { setDevicesPersistable(false); setDeviceLoadError("藏品读取失败，暂不能保存或删除，请重新加载。"); }
    }).finally(() => { if (active) setDevicesLoaded(true); });
    return () => {
      stop(); unsubscribe();
      window.removeEventListener("focus", recheck);
      document.removeEventListener("visibilitychange", recheck);
    };
  }, [applyState]);

  useEffect(() => {
    if (!preferencesReady) return;
    const serverState = { collections, bangumiSyncTypes, syncSettings, mediaOrder, deviceSubCategories, deviceCategoryLabels, visualSubtypeLabels, videoSubtypeLabels, avatarImage: avatarUrl.startsWith("/api/avatar") ? avatarUrl : "", font, softness, backgroundVersion, backgroundTransform, primaryColor, accentColor, titleMode };
    if (!preferenceWriter.current.ready) {
      preferenceWriter.current.initialize(serverState);
      return;
    }
    // Protect edits during the debounce as well as during the write.
    const release = protectUnsavedChanges();
    let active = true;
    const timer = window.setTimeout(() => {
      setPreferencesSaving(true);
      void preferenceWriter.current.save(serverState, saveTrackerState).then(changed => {
        if (changed) void libraryCache.current?.save("preferences", serverState);
        setPreferencesError("");
      }).catch((error) => {
        setPreferencesError(error instanceof Error ? error.message : "偏好设置保存失败");
      }).finally(() => {
        release();
        if (active) setPreferencesSaving(false);
      });
    }, 450);
    return () => {
      active = false;
      window.clearTimeout(timer);
      release();
    };
  }, [collections, bangumiSyncTypes, syncSettings, mediaOrder, deviceSubCategories, deviceCategoryLabels, visualSubtypeLabels, videoSubtypeLabels, avatarUrl, font, softness, backgroundVersion, backgroundTransform, primaryColor, accentColor, titleMode, preferencesReady, preferencesRetry]);

  useEffect(() => {
    if (devicesPersistable && loadedDevices.current !== devices) void libraryCache.current?.save("devices", devices);
  }, [devices, devicesPersistable]);

  const mediaCacheTimer = useRef<number | undefined>(undefined);
  const flushMediaCache = useCallback(() => {
    if (mediaCacheTimer.current === undefined) return;
    window.clearTimeout(mediaCacheTimer.current);
    mediaCacheTimer.current = undefined;
    void libraryCache.current?.save("media", Array.from(confirmedMedia.current.values()));
  }, []);
  const cacheConfirmedMedia = () => {
    mediaCacheTimer.current ??= window.setTimeout(flushMediaCache, 200);
  };

  const hasUnconfirmedChanges = backgroundUploading || Boolean(preferencesReady && preferencesError) || Object.keys(mediaSaveStates).length > 0;
  useEffect(() => {
    if (hasUnconfirmedChanges) return protectUnsavedChanges();
  }, [hasUnconfirmedChanges]);

  const persistAnime = (item: Anime, original?: Anime) => {
    const queueId = mediaLocalIds.current.get(item.id) || item.id;
    const base = original || anime.find((current) => current.id === item.id) || confirmedMedia.current.get(item.id);
    const full = mediaPayload(item);
    const patch: MediaUpdatePayload = base ? changedFields(full, mediaPayload(base)) : full;
    if (base && patch.metadata) patch.metadata = changedFields(normalizeMediaMetadata(item.metadata), normalizeMediaMetadata(base.metadata));
    const version = (mediaSaveVersions.current.get(queueId) || 0) + 1;
    mediaSaveVersions.current.set(queueId, version);
    const changes = pendingMediaChanges.current.get(queueId) || new Map<number, { patch: MediaUpdatePayload; originalRevision?: string }>();
    changes.set(version, { patch, originalRevision: original ? original.revision || "" : undefined });
    pendingMediaChanges.current.set(queueId, changes);
    const requiresExisting = Boolean(original || item.revision || persistedMediaIds.current.has(item.id) || mediaServerIds.current.has(queueId));
    const loadedAtEnqueue = !persistedMediaIds.current.has(item.id) || confirmedMedia.current.has(item.id);
    setMediaSaveStates((states) => ({ ...states, [queueId]: "" }));
    const previous = mediaSaveQueues.current.get(queueId) || Promise.resolve();
    const task = previous.catch(() => undefined).then(async () => {
      if (!stateLoaded || mediaLoadError) throw new Error("请等待收藏读取成功后再保存");
      const existingId = mediaServerIds.current.get(queueId)
        || (persistedMediaIds.current.has(item.id) ? item.id : undefined);
      requireMediaTarget(existingId, requiresExisting, original?.id);
      const confirmed = existingId ? confirmedMedia.current.get(existingId) : undefined;
      if (existingId && (!loadedAtEnqueue || !confirmed?.revision)) throw new Error("尚未读取到云端最新收藏，请刷新后重试。");
      const pending = [...(pendingMediaChanges.current.get(queueId)?.entries() || [])].filter(([key]) => key <= version).map(([, change]) => change);
      if (existingId && pending.some((change) => change.originalRevision !== undefined && change.originalRevision !== confirmed!.revision)) {
        throw new ClientApiError("编辑期间收藏已更新，请保留草稿并重新打开最新收藏核对，不能直接覆盖。", 409, "media_conflict");
      }
      const combined = mergePendingChanges(pending.map((change) => change.patch));
      let result;
      if (existingId) {
        result = await saveMedia({ ...combined, id: existingId, expectedRevision: confirmed!.revision });
      } else {
        let creation = createRequests.current.get(queueId);
        if (!creation || creation.correctable) {
          creation = { key: creation?.key ?? crypto.randomUUID(), payload: full };
          createRequests.current.set(queueId, creation);
        }
        try {
          result = await saveMedia({ ...creation.payload, idempotencyKey: creation.key });
        } catch (error) {
          // Only this pre-reservation rejection proves that no create was attempted.
          // Lost replies and ambiguous failures must retry the original payload.
          if (error instanceof ClientApiError && error.status === 400 && error.code === "media_input_invalid") creation.correctable = true;
          throw error;
        }
        const created = normalizeLoadedAnime(result.subject as Partial<Anime> & Record<string, unknown>);
        confirmedMedia.current.set(created.id, created);
        persistedMediaIds.current.add(created.id);
        mediaServerIds.current.set(queueId, created.id);
        mediaLocalIds.current.set(created.id, queueId);
        // A retry may include newer draft edits. Recover the original creation
        // first, then apply those edits as an update instead of creating twice.
        const afterCreate: MediaUpdatePayload = changedFields(full, creation.payload);
        if (Object.keys(afterCreate).length) result = await saveMedia({ ...afterCreate, id: created.id, expectedRevision: created.revision });
      }
      if (!result.subject) throw new Error("服务器未确认保存结果，请核对收藏后重试。");
      const saved = normalizeLoadedAnime(result.subject as Partial<Anime> & Record<string, unknown>);
      confirmedMedia.current.set(saved.id, saved);
      cacheConfirmedMedia();
      persistedMediaIds.current.add(saved.id);
      if (saved.id !== queueId) {
        mediaServerIds.current.set(queueId, saved.id);
        mediaLocalIds.current.set(saved.id, queueId);
        setAnime((items) => items.map((current) => current.id === queueId ? { ...current, id: saved.id } : current));
        setDetailId((current) => current === queueId ? saved.id : current);
        setCompletionId((current) => current === queueId ? saved.id : current);
      }
      const remaining = pendingMediaChanges.current.get(queueId);
      if (remaining) {
        for (const key of remaining.keys()) if (key <= version) remaining.delete(key);
        if (!remaining.size) pendingMediaChanges.current.delete(queueId);
      }
      if (mediaSaveVersions.current.get(queueId) === version) {
        setAnime((items) => {
          const exists = items.some((current) => current.id === item.id || current.id === queueId || current.id === saved.id);
          return exists ? items.map((current) => current.id === item.id || current.id === queueId || current.id === saved.id ? saved : current) : [...items, saved];
        });
        failedMediaSaves.current.delete(queueId);
        setMediaSaveStates((states) => { const next = { ...states }; delete next[queueId]; return next; });
      }
    }).catch((error) => {
      const message = error instanceof Error ? error.message : "媒体保存失败";
      if (mediaSaveVersions.current.get(queueId) === version) {
        failedMediaSaves.current.set(queueId, { item, original });
        setMediaSaveStates((states) => ({ ...states, [queueId]: message }));
      }
      throw error;
    }).finally(() => {
      if (mediaSaveQueues.current.get(queueId) === task) mediaSaveQueues.current.delete(queueId);
    });
    mediaSaveQueues.current.set(queueId, task);
    return task;
  };
  const saveInBackground = (item: Anime, success?: string) => {
    void persistAnime(item).then(() => { if (success) setToast(success); }).catch(() => undefined);
  };

  // Cover migrations are explicit: use Sync → Refresh metadata. Merely opening
  // the library must never rewrite collection records.
  useEffect(() => {
    const flush = () => { flushMediaCache(); flushClientCache(); };
    const hidden = () => { if (document.visibilityState === "hidden") flush(); };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", hidden);
      flush();
    };
  }, [flushMediaCache]);

  useEffect(() => {
    const bangumiId = !["movie", "tv"].includes(addForm.mediaType) ? parseBangumiSubjectId(query) : undefined;
    const vndbId = addForm.mediaType === "game" ? parseVndbId(query) : undefined;
    if (modal !== "add" || (!bangumiId && query.trim().length < 2) || !["anime", "game", "light_novel", "manga", "music", "movie", "tv"].includes(addForm.mediaType)) return;
    let active = true;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setSearching(true);
      setSearchError("");
      setSearchAttempted(false);
      const request = vndbId && !bangumiId
        ? fetchSubjectDetail<SearchResult>(undefined, undefined, "game", { provider: "vndb", externalId: vndbId, signal: controller.signal }).then((detail) => [detailToSearchResult(detail)])
        : bangumiId
          ? fetchSubjectDetail<SearchResult>(bangumiId, undefined, addForm.mediaType, { signal: controller.signal }).then((detail) => [detailToSearchResult(detail)])
          : searchRemoteAnime<SearchResult>(query.trim(), addForm.mediaType, controller.signal);
      void request.then((results) => { if (active) setSearchResults(results); }).catch((error) => {
        if (active) {
          setSearchResults([]);
          setSearchError(error instanceof Error ? error.message : "搜索服务暂不可用，请重试或手动填写。");
        }
      }).finally(() => { if (active) { setSearching(false); setSearchAttempted(true); } });
    }, bangumiId || vndbId ? 0 : 320);
    return () => { active = false; controller.abort(); window.clearTimeout(timer); };
  }, [query, searchVersion, addForm.mediaType, modal]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(""), 2300);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => { queueClientCache(TAG_PREFERENCES_KEY, tagPreferences); }, [tagPreferences]);

  const scopedAnime = useMemo(
    () => mediaInScope(anime, activeMedia, includeStandaloneMedia, activeStatus, activeCollection),
    [anime, activeMedia, includeStandaloneMedia, activeStatus, activeCollection],
  );
  const tagCounts = useMemo(() => countTags(scopedAnime, tagPreferences), [scopedAnime, tagPreferences]);
  const mediaTags = useMemo(() => new Set(tagCounts.map((entry) => entry.label)), [tagCounts]);
  const hiddenTagSet = useMemo(() => {
    const hidden = new Set(tagPreferences.hidden);
    Object.entries(tagPreferences.aliases).forEach(([raw, display]) => {
      if (hidden.has(raw)) hidden.add(display);
    });
    return hidden;
  }, [tagPreferences]);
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
      if (item.tags.some((tag) => hiddenTagSet.has(tag) || hiddenTagSet.has(tagDisplayName(tag, tagPreferences)))) return false;
      if (!activeTags.length) return true;
      const labels = new Set(item.tags.map((tag) => tagDisplayName(tag, tagPreferences)));
      return activeTags.every((tag) => labels.has(tag));
    });
  }, [scopedAnime, activeTags, hiddenTagSet, tagPreferences]);
  const normalizedListQuery = search.text;
  const searchingLibrary = Boolean(normalizedListQuery);
  const searchIndex = useMemo(() => searchingLibrary ? new Map(anime.map((item) => [item.id,
    `${item.title} ${item.jp} ${item.tags.join(" ")} ${(item.characterTags || []).join(" ")} ${item.author || ""} ${item.pixivPid || ""} ${item.musicAlbum || ""} ${item.musicArtist || ""} ${item.lyricist || ""} ${item.composer || ""} ${item.sourceUrl || ""} ${item.twitterSource || ""} ${item.storageLinks?.map(link => [link.provider, link.path].join(" ")).join(" ") || ""}`.toLowerCase(),
  ])) : null, [anime, searchingLibrary]);
  const searchGroups = useMemo(() => {
    const counts = new Map<MediaType, number>();
    if (searchIndex) for (const item of anime) {
      if (!searchIndex.get(item.id)?.includes(normalizedListQuery) ||
          item.tags.some(tag => hiddenTagSet.has(tag) || hiddenTagSet.has(tagDisplayName(tag, tagPreferences)))) continue;
      const type = normalizeMediaType(item.mediaType);
      counts.set(type, (counts.get(type) ?? 0) + 1);
    }
    return counts;
  }, [anime, searchIndex, normalizedListQuery, hiddenTagSet, tagPreferences]);
  const mediaResults = useMemo(() => collectionResults(anime, search, () => taggedAnime.filter((item) => {
    const inSearch = !normalizedListQuery || Boolean(searchIndex?.get(item.id)?.includes(normalizedListQuery));
    const inMusicFacet = activeMedia !== "music" || ((musicAlbum === "all" || item.musicAlbum === musicAlbum) && (musicArtist === "all" || item.musicArtist === musicArtist) && (musicLyricist === "all" || item.lyricist === musicLyricist) && (!animeSongsOnly || item.animeSong));
    const inVisualFacet = activeMedia !== "visual" || visualSubtype === "all" || item.visualSubtype === visualSubtype;
    const inVideoFacet = activeMedia !== "video" || videoSubtype === "all" || item.videoSubtype === videoSubtype;
    const passesDroppedFilter = !((activeMedia === "all" || isCollectionMediaType(activeMedia)) && activeStatus === "all" && hideDropped && item.status === "dropped");
    const score = ratingScope === "personal" ? (item.score || 0) : ratingScope === "global" ? (item.globalScore || 0) : Math.max(item.score || 0, item.globalScore || 0);
    return inSearch && inMusicFacet && inVisualFacet && inVideoFacet && passesDroppedFilter && score >= scoreFloor;
  }).sort((a, b) => {
    if (sortMode === "oldest") return a.id - b.id;
    if (sortMode === "personal") return (b.score || 0) - (a.score || 0);
    if (sortMode === "global") return (b.globalScore || 0) - (a.globalScore || 0);
    if (sortMode === "progress") return (b.progress / Math.max(b.total, 1)) - (a.progress / Math.max(a.total, 1));
    if (sortMode === "title") return a.title.localeCompare(b.title, "zh-CN");
    // user_subjects.id is AUTOINCREMENT. Unlike updatedAt it stays fixed after edits.
    return b.id - a.id;
  })), [anime, search, taggedAnime, activeStatus, activeMedia, normalizedListQuery, searchIndex, musicAlbum, musicArtist, musicLyricist, animeSongsOnly, visualSubtype, videoSubtype, hideDropped, scoreFloor, ratingScope, sortMode]);
  const { statusCounts, activeMediaCounts } = useMemo(() => {
    const statusCounts = { watching: 0, wish: 0, finished: 0, library: 0, dropped: 0, all: anime.length };
    const activeMediaCounts: Record<MediaType, number> = { anime: 0, movie: 0, tv: 0, game: 0, light_novel: 0, manga: 0, music: 0, visual: 0, video: 0 };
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
  const airingBySubjectId = useMemo(() => new Map(airingSchedules.filter((item) => item.subjectId > 0).map((item) => [item.subjectId, item])), [airingSchedules]);
  const { activeDeviceCount, totalInvestment, categoryCounts } = useMemo(() => {
    let activeDeviceCount = 0;
    let totalInvestment = 0;
    const categoryCounts = new Map<string, number>();
    for (const device of devices) {
      if (device.status === "active") activeDeviceCount++;
      totalInvestment += device.price || 0;
      categoryCounts.set(device.category, (categoryCounts.get(device.category) || 0) + 1);
    }
    return { activeDeviceCount, totalInvestment, categoryCounts };
  }, [devices]);
  const deviceResults = useMemo(() => collectionResults(devices, search, () => devices.filter((device) => {
    if (deviceCategoryTab !== "all" && device.category !== deviceCategoryTab) return false;
    if (deviceSubCategory !== "all" && device.subCategory !== deviceSubCategory) return false;
    if (deviceStatusTab !== "all" && device.status !== deviceStatusTab) return false;
    return !normalizedListQuery || `${device.name} ${device.subCategory} ${device.tags.join(" ")}`.toLowerCase().includes(normalizedListQuery);
  })), [devices, search, deviceCategoryTab, deviceSubCategory, deviceStatusTab, normalizedListQuery]);
  const visibleAnime = mediaResults.items;
  const visibleDevices = deviceResults.items;
  const byNumber = activeView === "acg" ? mediaResults.byNumber : deviceResults.byNumber;
  const matchedNumber = byNumber && search.id !== undefined ? collectionNumber(search.id, activeView) : "";
  const numberSearch = matchedNumber ? { number: matchedNumber, clear: () => setListQuery("") } : undefined;
  useEffect(() => {
    if (matchedNumber) window.scrollTo({ top: 0, behavior: "instant" });
  }, [matchedNumber]);
  // Use the matched work's own layout without changing the user's filters.
  const resultMedia = !mediaResults.byNumber ? activeMedia
    : visibleAnime.length && visibleAnime.every(item => item.mediaType === visibleAnime[0].mediaType)
      ? normalizeMediaType(visibleAnime[0].mediaType) : "all";
  const visibleDeviceSubCategories = useMemo(() => {
    const configured = deviceCategoryTab === "all" ? deviceCategories.flatMap((category) => category.subCategories) : deviceSubCategories[deviceCategoryTab] || [];
    const inUse = devices.filter((device) => deviceCategoryTab === "all" || device.category === deviceCategoryTab).map((device) => device.subCategory).filter(Boolean);
    return Array.from(new Set([...configured, ...inUse]));
  }, [deviceCategoryTab, deviceCategories, deviceSubCategories, devices]);
  const moveMediaTab = (targetIndex: number) => {
    const from = mediaDragIndex.current;
    mediaDragIndex.current = null;
    if (from === null || from === targetIndex) return;
    setMediaOrder((current) => {
      const next = [...current];
      const [moved] = next.splice(from, 1);
      next.splice(targetIndex, 0, moved);
      return next;
    });
  };
  const clearMediaSaveState = (queueId: number) => {
    failedMediaSaves.current.delete(queueId);
    pendingMediaChanges.current.delete(queueId);
    createRequests.current.delete(queueId);
    setMediaSaveStates((states) => { const next = { ...states }; delete next[queueId]; return next; });
  };
  const recoverCreatedId = async (queueId: number) => {
    const creation = createRequests.current.get(queueId);
    if (!creation || creation.correctable) return undefined;
    try {
      const result = await saveMedia({ ...creation.payload, idempotencyKey: creation.key });
      const saved = normalizeLoadedAnime(result.subject as Partial<Anime> & Record<string, unknown>);
      confirmedMedia.current.set(saved.id, saved);
      cacheConfirmedMedia();
      persistedMediaIds.current.add(saved.id);
      mediaServerIds.current.set(queueId, saved.id);
      mediaLocalIds.current.set(saved.id, queueId);
      return saved.id;
    } catch (error) {
      if (error instanceof ClientApiError && error.code === "operation_resource_missing") return undefined;
      throw error;
    }
  };
  const removePersistedAnime = async (id: number): Promise<boolean> => {
    if (!stateLoaded || mediaLoadError) { setToast("请等待收藏读取成功后再删除；读取失败时请重新加载。"); return false; }
    const queueId = mediaLocalIds.current.get(id) || id;
    // Invalidate any in-flight save before waiting, so its response cannot
    // repopulate an item that the user has just removed.
    mediaSaveVersions.current.set(queueId, (mediaSaveVersions.current.get(queueId) || 0) + 1);
    const pending = mediaSaveQueues.current.get(queueId);
    if (pending) await pending.catch(() => undefined);
    try {
      const persistedId = mediaServerIds.current.get(queueId)
        || (persistedMediaIds.current.has(id) ? id : persistedMediaIds.current.has(queueId) ? queueId : undefined)
        || await recoverCreatedId(queueId);
      if (!persistedId) {
        clearMediaSaveState(queueId);
        mediaSaveVersions.current.delete(queueId);
        mediaServerIds.current.delete(queueId);
        mediaLocalIds.current.delete(id);
        mediaLocalIds.current.delete(queueId);
        return true;
      }
      await removeMedia(persistedId);
      clearMediaSaveState(queueId);
      confirmedMedia.current.delete(persistedId);
      cacheConfirmedMedia();
      persistedMediaIds.current.delete(persistedId);
      persistedMediaIds.current.delete(id);
      persistedMediaIds.current.delete(queueId);
      mediaServerIds.current.delete(queueId);
      mediaLocalIds.current.delete(persistedId);
      mediaLocalIds.current.delete(queueId);
      mediaSaveVersions.current.delete(queueId);
      return true;
    } catch (error) {
      setToast(error instanceof Error ? error.message : "媒体删除失败");
      return false;
    }
  };
  const deleteSelectedAnime = async (ids: number[]) => {
    const release = beginBatch();
    if (!release) return false;
    try { return await deleteSelection(ids); }
    finally { release(); }
  };
  const deleteSelection = async (ids: number[]) => {
    if (!stateLoaded || mediaLoadError) { setToast("请等待收藏读取成功后再删除；读取失败时请重新加载。"); return false; }
    const libraryIds = searchIndex ?? new Set(anime.map(item => item.id));
    const uniqueIds = Array.from(new Set(ids)).filter((id) => libraryIds.has(id));
    if (!uniqueIds.length) return false;
    if (!window.confirm(`确定删除选中的 ${uniqueIds.length} 个收藏吗？删除后无法恢复。`)) return false;
    const results = await Promise.allSettled(uniqueIds.map(async (id) => {
      const queueId = mediaLocalIds.current.get(id) || id;
      mediaSaveVersions.current.set(queueId, (mediaSaveVersions.current.get(queueId) || 0) + 1);
      const pending = mediaSaveQueues.current.get(queueId);
      if (pending) await pending.catch(() => undefined);
      const persistedId = mediaServerIds.current.get(queueId)
        || (persistedMediaIds.current.has(id) ? id : persistedMediaIds.current.has(queueId) ? queueId : undefined)
        || await recoverCreatedId(queueId);
      if (persistedId) {
        await removeMedia(persistedId);
        confirmedMedia.current.delete(persistedId);
        persistedMediaIds.current.delete(persistedId);
      }
      clearMediaSaveState(queueId);
      persistedMediaIds.current.delete(id);
      persistedMediaIds.current.delete(queueId);
      mediaServerIds.current.delete(queueId);
      mediaLocalIds.current.delete(id);
      mediaLocalIds.current.delete(queueId);
      if (persistedId) mediaLocalIds.current.delete(persistedId);
      mediaSaveVersions.current.delete(queueId);
      return id;
    }));
    const succeeded = results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
    const failed = results.length - succeeded.length;
    if (succeeded.length) {
      cacheConfirmedMedia();
      const deleted = new Set(succeeded);
      succeeded.forEach((id) => persistedMediaIds.current.delete(id));
      setAnime((items) => items.filter((item) => !deleted.has(item.id)));
    }
    if (failed) {
      setToast(`${succeeded.length} 项已删除，${failed} 项删除失败`);
      return false;
    }
    setToast(`已删除 ${succeeded.length} 项收藏`);
    return true;
  };
  const openCalendar = (day: CalendarDay = "all") => {
    // Keep the old interaction: the weekly schedule opens as a secondary
    // window over the library instead of navigating away from the page.
    setCalendarDay(day);
    setModal("calendar");
  };
  const storageChanged = (id: number, storageLinks: MediaStorageLink[]) => {
    const confirmed = confirmedMedia.current.get(id);
    if (confirmed) {
      confirmedMedia.current.set(id, { ...confirmed, storageLinks });
      if (stateLoaded && !mediaLoadError) cacheConfirmedMedia();
    }
    setAnime(items => items.map(item => item.id === id ? { ...item, storageLinks } : item));
  };
  const loadDetail = async (id: number, signal?: AbortSignal) => {
    const queueId = mediaLocalIds.current.get(id) || id;
    if (mediaSaveStates[queueId] !== undefined) throw new Error("这条收藏还有未确认的修改，请先重试保存，或刷新核对云端内容。");
    const requestId = ++detailRequest.current;
    const payload = await loadMedia({ id: String(id) }, signal);
    if (signal?.aborted || requestId !== detailRequest.current) return;
    const raw = payload.subjects[0];
    if (!raw) throw new Error("此收藏已被删除，请刷新收藏库。");
    const current = normalizeLoadedAnime(raw as Partial<Anime> & Record<string, unknown>);
    if (current.id !== id) throw new Error("作品编号不匹配，请重新核对。");
    const previous = confirmedMedia.current.get(current.id);
    confirmedMedia.current.set(current.id, current);
    if (stateLoaded && !mediaLoadError && (previous?.revision !== current.revision ||
        JSON.stringify(previous?.storageLinks) !== JSON.stringify(current.storageLinks))) cacheConfirmedMedia();
    setAnime((items) => items.map((item) => item.id === id ? current : item));
    return current;
  };
  const openDetails = async (id: number, restoring = false) => {
    detailNavigation.current?.abort();
    const controller = new AbortController();
    detailNavigation.current = controller;
    try {
      if (!await loadDetail(id, controller.signal) || controller.signal.aborted) return;
      const marker = detailFromHistory(history.state);
      if (restoring && marker !== id) return;
      if (marker !== id) history.pushState({ ...history.state, libraryDetail: id }, "", location.href);
      setDetailId(id); setModal("detail");
    } catch (error) {
      if (!controller.signal.aborted) setToast(error instanceof Error ? error.message : "读取收藏详情失败，请重试。");
    } finally {
      if (detailNavigation.current === controller) detailNavigation.current = null;
    }
  };
  const discardDetailEdits = (id: number) => {
    const queueId = mediaLocalIds.current.get(id) || id;
    const changes = pendingMediaChanges.current.get(queueId);
    if (!changes) return;
    for (const [version, change] of changes) if (change.originalRevision !== undefined) changes.delete(version);
    if (!changes.size) clearMediaSaveState(queueId);
    else {
      const item = anime.find((entry) => entry.id === id);
      if (item) failedMediaSaves.current.set(queueId, { item });
    }
  };
  const closeSecondary = (after?: () => void) => {
    if (!modal || closingModal) return;
    const closing = modal;
    if (closing === "detail" && detailFromHistory(history.state) === detailId) history.back();
    setClosingModal(closing);
    window.setTimeout(() => {
      setModal(null); setClosingModal(null);
      if (closing === "complete") setCompletionId(null);
      if (closing === "detail") setDetailId(null);
      if (closing === "device") setDeviceForm(null);
      if (closing === "receipt") setReceiptPreview(null);
      after?.();
    }, 190);
  };
  useEffect(() => () => detailNavigation.current?.abort(), [activeView, activeMedia, activeStatus, modal]);
  useEffect(() => {
    // A second Back or Forward may arrive during the drawer's exit animation.
    if (!modal && restoreAfterClose.current !== undefined) {
      const id = restoreAfterClose.current;
      restoreAfterClose.current = undefined;
      if (detailFromHistory(history.state) === id) void openDetails(id, true);
    }
    const pop = () => {
      detailNavigation.current?.abort();
      const target = detailFromHistory(history.state);
      if (closingModal) {
        if (closingModal === "detail") restoreAfterClose.current = target;
        return;
      }
      if (modal === "detail" && detailId && target !== detailId) {
        if (detailGuard.current && !detailGuard.current()) {
          history.pushState({ ...history.state, libraryDetail: detailId }, "", location.href);
          return;
        }
        restoreAfterClose.current = target;
        discardDetailEdits(detailId);
        closeSecondary();
      } else if (!modal && target) {
        void openDetails(target, true);
      }
    };
    window.addEventListener("popstate", pop);
    return () => window.removeEventListener("popstate", pop);
  });
  const rateAnime = (id: number, score: number, now: number) => {
    if (!stateLoaded || mediaLoadError) { setToast("待收藏核对完成后再修改"); return; }
    const current = anime.find((item) => item.id === id);
    if (!current || current.mediaType === "visual") return;
    saveInBackground({ ...current, score, updatedAt: now }, `已评分 ${score} · ${scoreLabels[score]}`);
    setAnime((items) => items.map((item) => item.id === id ? { ...item, score, updatedAt: now } : item));
  };

  const adjust = (id: number, delta: number, now: number) => {
    if (!stateLoaded || mediaLoadError) { setToast("待收藏核对完成后再修改"); return; }
    const current = anime.find((item) => item.id === id);
    const nextProgress = current ? Math.min(current.total, Math.max(0, current.progress + delta)) : 0;
    if (current) saveInBackground({ ...current, progress: nextProgress, status: current.status === "wish" && nextProgress > 0 ? "watching" : current.status, updatedAt: now }, delta > 0 ? "已记录一集" : "已撤销一集");
    setAnime((items) => items.map((item) => item.id === id ? { ...item, progress: nextProgress, status: item.status === "wish" && nextProgress > 0 ? "watching" : item.status, updatedAt: now } : item));
    if (current && delta > 0 && current.status !== "finished" && nextProgress >= current.total) {
      setCompletionId(id);
      setModal("complete");
      return;
    }
  };
  const completeAnime = (now: number) => {
    if (completionId === null) return;
    const current = anime.find((item) => item.id === completionId);
    if (current) saveInBackground({ ...current, progress: current.total, status: "finished", updatedAt: now }, "已标记为已完成");
    setAnime((items) => items.map((item) => item.id === completionId ? { ...item, progress: item.total, status: "finished", updatedAt: now } : item));
    closeSecondary(() => setActiveStatus("finished"));
  };
  useEffect(() => () => {
    selectedDetailRequest.current?.abort();
    selectedDetailRequest.current = null;
  }, [modal, addForm.mediaType]);
  const chooseSearch = async (result: SearchResult) => {
    selectedDetailRequest.current?.abort();
    const controller = new AbortController();
    selectedDetailRequest.current = controller;
    const mediaType = addForm.mediaType;
    const isTmdb = result.source === "tmdb" && (mediaType === "movie" || mediaType === "tv");
    const isVndb = result.source === "vndb" && mediaType === "game";
    const isBangumi = result.source === "bangumi";
    const provider = result.source as "bangumi" | "vndb" | "tmdb" | "anilist" | "mangadex" | "google_books" | "open_library" | "ndl";
    const selectedId = result.tmdbId || result.id;
    const externalId = result.externalId || result.metadata?.sources?.[result.source] || (isBangumi ? String(result.id) : isTmdb ? undefined : String(result.id));
    setAddForm((form) => ({
      ...form,
      title: result.title,
      jp: result.originalTitle || result.jp,
      total: result.total || (form.mediaType === "game" ? 100 : form.mediaType === "movie" ? 1 : 12),
      image: result.coverImage || result.image || (form.mediaType === "anime" ? highResCoverUrl(result.jp || result.title) : ""),
      note: form.note,
      globalScore: result.rating && result.rating > 0 ? result.rating : form.globalScore,
      source: isTmdb ? "manual" : provider,
      subjectId: isBangumi ? result.id : undefined,
      metadata: normalizeMediaMetadata({ ...form.metadata, ...(result.metadata || {}), sources: { ...(form.metadata.sources || {}), ...(result.metadata?.sources || {}), ...(externalId ? { [provider]: externalId } : {}) }, overview: result.overview || result.metadata?.overview || form.metadata.overview, overviewOverride: false, ...(isTmdb ? { tmdbId: selectedId, backdropImage: result.backdropImage, originalTitle: result.originalTitle, genres: result.genres, year: result.year, provider: "tmdb" } : isVndb ? { vndbId: result.externalId || result.metadata?.vndbId, vndbUrl: result.externalId ? `https://vndb.org/${result.externalId}` : result.metadata?.vndbUrl, provider: "vndb" } : {}) }),
    }));
    setQuery("");
    setSearchError("");
    setSearchAttempted(false);
    setSearching(false);
    setSearchResults([]);
    if (isBangumi === false && !isTmdb && !isVndb && !externalId) return;
    try {
      const detail = await fetchSubjectDetail<SearchResult & { summary?: string; score?: number; metadata?: AddForm["metadata"] }>(selectedId, undefined, mediaType, isTmdb ? { provider: "tmdb", externalId: String(selectedId), signal: controller.signal } : isBangumi ? { signal: controller.signal } : { provider, externalId, signal: controller.signal });
      if (controller.signal.aborted) return;
      setAddForm((form) => form.mediaType === mediaType ? {
        ...form,
        title: detail.title || form.title,
        jp: detail.originalTitle || detail.jp || form.jp,
        total: detail.total || form.total,
        image: detail.coverImage || detail.image || form.image,
        note: form.note,
        globalScore: detail.rating && detail.rating > 0 ? detail.rating : detail.score && detail.score > 0 ? detail.score : form.globalScore,
        metadata: normalizeMediaMetadata({ ...form.metadata, ...(detail.metadata || {}), sources: { ...(form.metadata.sources || {}), ...(detail.metadata?.sources || {}), ...(externalId ? { [provider]: externalId } : {}) }, overview: detail.overview || detail.summary || form.metadata.overview, overviewOverride: false, ...(isVndb ? { vndbId: detail.externalId || result.externalId || result.metadata?.vndbId, vndbUrl: result.externalId ? `https://vndb.org/${result.externalId}` : result.metadata?.vndbUrl, provider: "vndb" } : isTmdb ? { tmdbId: detail.tmdbId || selectedId, backdropImage: detail.backdropImage, originalTitle: detail.originalTitle || detail.jp, genres: detail.genres, provider: "tmdb" } : {}) }),
      } : form);
    } catch {
      if (!controller.signal.aborted) setToast(`${provider} 详情读取失败，已保留搜索结果`);
    }
  };
  const openDeviceEditor = (device: Device | null) => {
    deviceDraftWriter.current = new DeviceDraftWriter();
    setDeviceDraft(device);
    setDeviceForm(device ? {
      name: device.name, category: device.category, subCategory: device.subCategory, status: device.status,
      price: device.price != null ? String(device.price) : "", purchaseDate: device.purchaseDate || "",
      receiptImage: device.receiptImage, coverImage: device.coverImage, tags: device.tags.join("，"),
      coverPositionX: device.coverPositionX, coverPositionY: device.coverPositionY, coverZoom: device.coverZoom,
      coverOffsetX: device.coverOffsetX, coverOffsetY: device.coverOffsetY,
      rating: device.rating != null ? String(device.rating) : "", review: device.review,
    } : { name: "", category: deviceCategories[0]?.id || "audio", subCategory: "", status: "active", price: "", purchaseDate: "", receiptImage: "", coverImage: "", ...defaultCoverFraming, tags: "", rating: "", review: "" });
    setModal("device");
  };
  const openDeviceCategoryManager = () => {
    setDeviceCategoryManagerTab(deviceCategoryTab === "all" ? deviceCategories[0]?.id || "audio" : deviceCategoryTab);
    setModal("device_categories");
  };
  const submitDevice = async () => {
    if (!deviceForm) return;
    if (!devicesPersistable) throw new Error("请等待藏品读取成功后再保存；读取失败时请重新加载。");
    if (!deviceForm.name.trim()) throw new Error("请填写设备名称");
    const device: Device = {
      id: deviceDraft?.id || Date.now(),
      name: deviceForm.name.trim(),
      category: deviceForm.category,
      subCategory: deviceForm.subCategory,
      status: deviceForm.status,
      price: deviceForm.price !== "" && Number.isFinite(Number(deviceForm.price)) ? Math.max(0, Math.round(Number(deviceForm.price) * 100) / 100) : null,
      currency: "CNY",
      purchaseDate: deviceForm.purchaseDate || null,
      receiptImage: deviceForm.receiptImage.trim(),
      coverImage: deviceForm.coverImage.trim(),
      coverPositionX: deviceForm.coverPositionX,
      coverPositionY: deviceForm.coverPositionY,
      coverZoom: deviceForm.coverZoom,
      coverOffsetX: deviceForm.coverOffsetX,
      coverOffsetY: deviceForm.coverOffsetY,
      tags: deviceDraft && deviceForm.tags === deviceDraft.tags.join("，")
        ? deviceDraft.tags : deviceForm.tags.split(/[,，、\n]+/).map((tag) => tag.trim()).filter(Boolean).slice(0, 12),
      rating: deviceForm.rating !== "" && Number.isInteger(Number(deviceForm.rating)) ? Math.min(10, Math.max(1, Number(deviceForm.rating))) : null,
      review: deviceForm.review.trim(),
      updatedAt: Date.now(),
    };
    const isNew = !deviceDraft;
    const requested: DevicePayload = {
      id: deviceDraft?.id, expectedUpdatedAt: deviceDraft?.updatedAt, name: device.name, category: device.category, subCategory: device.subCategory, status: device.status,
      price: device.price, currency: device.currency, purchaseDate: device.purchaseDate, receiptImage: device.receiptImage, coverImage: device.coverImage,
      coverPositionX: device.coverPositionX, coverPositionY: device.coverPositionY, coverZoom: device.coverZoom,
      coverOffsetX: device.coverOffsetX, coverOffsetY: device.coverOffsetY, tags: device.tags, rating: device.rating, review: device.review,
    };
    const saved = normalizeDevice(await deviceDraftWriter.current.save(requested, saveDevice, async id =>
      (await loadDevices()).devices.find(device => device.id === id)));
    setDevices((items) => items.some((item) => item.id === saved.id) ? items.map((item) => item.id === saved.id ? saved : item) : [saved, ...items]);
    closeSecondary();
    setToast(isNew ? `设备已加入藏品库 · ${collectionNumber(saved.id, "devices")}` : "设备信息已更新");
  };
  const deleteDevice = async (id: number) => {
    if (!devicesPersistable) { setToast("请等待藏品读取成功后再删除；读取失败时请重新加载。"); return; }
    if (deviceDeletes.current.has(id)) return;
    deviceDeletes.current.add(id);
    try {
      await removeDevice(id);
      setDevices((items) => items.filter((item) => item.id !== id));
      setToast("设备已移出藏品库");
    } catch (error) {
      setToast(error instanceof Error ? `删除未确认：${error.message}` : "设备删除失败，请核对云端后重试");
    } finally {
      deviceDeletes.current.delete(id);
    }
  };
  const openReceipt = (device: Device) => { setReceiptPreview(device); setModal("receipt"); };
  const triggerSearch = () => {
    const isDirectId = !["movie", "tv"].includes(addForm.mediaType) && Boolean(parseBangumiSubjectId(query) || (addForm.mediaType === "game" && parseVndbId(query)));
    if (query.trim().length < 2 && !isDirectId) { setToast("请输入 Bangumi/VNDB ID 或至少两个字再搜索"); return; }
    setSearchVersion((version) => version + 1);
  };
  const uploadImageAsset = async (file?: File, purpose?: "gallery"): Promise<string | null> => {
    if (!file) return null;
    setThumbnailUploading(true);
    try {
      const payload = await uploadMediaImage(file, purpose);
      setToast("图片已压缩并上传");
      return payload.url;
    } catch (error) {
      setToast(error instanceof Error ? error.message : "缩略图上传失败");
      return null;
    } finally {
      setThumbnailUploading(false);
    }
  };
  const subtypeMedia = modal === "visual_subtypes" ? "visual" : modal === "video_subtypes" ? "video" : null;
  const openSubtypeManager = (media: SubtypeMedia) => {
    setReturnToAdd(modal === "add");
    setModal(media === "visual" ? "visual_subtypes" : "video_subtypes");
  };
  const closeSubtypeManager = () => closeSecondary(() => { if (returnToAdd) setModal("add"); });
  const saveSubtypes = (media: SubtypeMedia, labels: SubtypeLabels, updatedAt: number) => {
    const isGallery = media === "visual";
    const field = isGallery ? "visualSubtype" : "videoSubtype";
    const next = isGallery ? normalizeVisualSubtypeLabels(labels) : normalizeVideoSubtypeLabels(labels);
    const setLabels = isGallery ? setVisualSubtypeLabels : setVideoSubtypeLabels;
    const setFilter = isGallery ? setVisualSubtype : setVideoSubtype;
    setLabels(next);
    setFilter((current) => Object.hasOwn(next, current) ? current : "all");

    const reclassify = (item: Anime) => {
      const subtype = item[field];
      return item.mediaType === media && subtype && !Object.hasOwn(next, subtype)
        ? { ...item, [field]: "other", updatedAt } : item;
    };
    setAnime((items) => items.map(reclassify));
    for (const item of anime) {
      const updated = reclassify(item);
      if (updated !== item) saveInBackground(updated);
    }
    closeSubtypeManager();
    setToast(isGallery ? "画廊子类型已保存" : "视频子分类已保存");
  };
  const addAnime = async (now: number) => {
    if (closingModal) return;
    if (!addForm.title.trim()) throw new Error("请填写收藏名称");
    addDraftId.current ||= now;
    const setting = mediaSettings[addForm.mediaType];
    const isMusic = addForm.mediaType === "music";
    const isVisual = addForm.mediaType === "visual";
    const isMovie = addForm.mediaType === "movie";
    const isVideo = addForm.mediaType === "video";
    const galleryImages = isVisual ? normalizeMediaImages(addForm.images, addForm.thumbnail.trim()) : [];
    const galleryCover = mediaImageUrl(galleryImages.find((image) => image.isCover) || galleryImages[0]);
    const metadata = normalizeMediaMetadata({ ...addForm.metadata, ...(addForm.mediaType === "light_novel" && !addForm.metadata.bookKind ? { bookKind: "light_novel" } : {}), videoSource: isVideo ? addForm.source.trim() : addForm.metadata.videoSource });
    const personalTags = splitTags([addForm.tags, addForm.characterTags].filter(Boolean).join("，"));
    const newItem: Anime = { id: addDraftId.current, title: addForm.title.trim(), jp: addForm.jp || "", note: addForm.note || "手动加入月下集", progress: 0, total: isMusic || isVisual || isMovie || isVideo ? 1 : addForm.total || (addForm.mediaType === "game" ? 100 : 12), status: addForm.status, kind: "coral", score: undefined, image: isVisual ? undefined : addForm.image.trim() || (addForm.mediaType === "anime" && addForm.subjectId ? highResCoverUrl(addForm.jp || addForm.title) : ""), thumbnail: isVisual ? galleryCover : isVideo ? addForm.thumbnail.trim() : undefined, images: isVisual ? galleryImages : undefined, subjectId: isVisual || addForm.mediaType === "tv" || isMovie || isVideo ? undefined : addForm.subjectId, mediaType: addForm.mediaType, unit: setting.unit, globalScore: addForm.globalScore, source: isVideo ? "manual" : normalizeMediaSource(addForm.source, addForm.subjectId ? "bangumi" : "manual"), collection: addForm.collection || "", tags: personalTags, musicAlbum: isMusic ? addForm.musicAlbum.trim() : "", musicArtist: isMusic ? addForm.musicArtist.trim() : "", lyricist: isMusic ? addForm.lyricist.trim() : "", composer: isMusic ? addForm.composer.trim() : "", animeSong: isMusic && addForm.animeSong, visualSubtype: isVisual ? addForm.visualSubtype : "other", videoSubtype: isVideo ? normalizeMediaSubtype(addForm.videoSubtype) : "other", sourceUrl: isVisual || isVideo ? addForm.sourceUrl.trim() : "", pixivPid: isVisual ? addForm.pixivPid.trim() : "", author: isVisual ? addForm.author.trim() : "", twitterSource: isVisual ? addForm.twitterSource.trim() : "", characterTags: [], metadata, updatedAt: now };
    await persistAnime(newItem);
    addDraftId.current = null;
    closeSecondary(); setAddForm(emptyAddForm()); setQuery("");
    const savedId = mediaServerIds.current.get(newItem.id);
    const message = isMusic ? "单曲已加入月下集" : isVisual ? "视觉收藏已加入画廊" : isVideo ? "视频已加入月下集" : "已加入月下集";
    setToast(savedId ? `${message} · ${collectionNumber(savedId)}` : message);
  };
  const createCollection = () => {
    const name = collectionName.trim();
    if (!name) { setToast("请输入合集名称"); return; }
    if (collections.includes(name)) { setToast("这个合集已经存在"); return; }
    setCollections((items) => [...items, name]);
    setActiveCollection(name);
    setCollectionName("");
    closeSecondary();
    setToast(`已创建合集「${name}」`);
  };
  const selectCollection = (name: string) => setActiveCollection(name);
  const toggleCalendarTracking = (entry: CalendarEntry, now: number) => {
    const existing = anime.find((item) => calendarEntryMatches(item, entry));
    if (existing) {
      const tracked = !isTrackedCalendarEntry(entry, [existing]);
      const updated = setCalendarTracking({ ...existing, metadata: normalizeMediaMetadata(existing.metadata) }, tracked);
      setAnime((items) => items.map((item) => item.id === existing.id ? updated : item));
      saveInBackground(updated, tracked ? "已恢复追更，原收藏内容已保留" : "已取消追更，收藏和进度已保留");
      return;
    }
    const providers = calendarSourceTokens(entry.source);
    const sourceIds = { ...(entry.sourceIds || {}) };
    if (entry.subjectId && providers.includes("bangumi")) sourceIds.bangumi ||= String(entry.subjectId);
    const primaryProvider = providers[0] || "manual";
    const source = primaryProvider === "bangumi" || primaryProvider === "anilist" || primaryProvider === "animeschedule" ? primaryProvider : "manual";
    const newItem: Anime = {
      // An optimistic calendar item has no searchable number until the server confirms it.
      id: -now, title: entry.title, jp: entry.jp, subjectId: source === "bangumi" ? entry.subjectId : undefined, note: `从星期${entry.day}放送表加入`, progress: 0, total: 12,
      status: "watching", kind: "coral", image: entry.coverUrl || highResCoverUrl(entry.coverQuery), next: entry.meta, mediaType: "anime", unit: "集", source, collection: "", tags: ["放送追更"], metadata: normalizeMediaMetadata({ sources: sourceIds, calendarTracking: true }), updatedAt: now,
    };
    setAnime((items) => [...items, newItem]);
    saveInBackground(newItem, "已加入追番并保存到合集");
  };
  const saveDetails = async (updated: Anime, original?: Anime) => {
    await persistAnime(updated, original);
    closeSecondary(); setToast("修改已保存");
  };
  const removeAnime = (id: number) => {
    const release = beginBatch();
    if (!release) { setToast("请先等待当前批量操作结束。"); return; }
    const removed = anime.find((item) => item.id === id);
    setAnime((items) => items.filter((item) => item.id !== id));
    void removePersistedAnime(id).then((deleted) => {
      if (!deleted && removed) setAnime((items) => items.some((item) => item.id === id) ? items : [...items, removed]);
    }).finally(release);
    closeSecondary(); setToast("条目已移除");
  };
  const uploadBackground = async (file?: File) => {
    if (!file || !preferencesReady || backgroundUploading) return;
    setBackgroundUploading(true);
    try {
      const payload = await uploadCustomBackground(file);
      setBackgroundVersion(payload.version);
      setBackgroundTransform(defaultBackgroundTransform);
      setToast("背景已上传");
    } catch (error) {
      setToast(error instanceof Error ? error.message : "上传失败");
    } finally { setBackgroundUploading(false); }
  };
  const chooseAvatar = async (file?: File) => {
    if (!file) return;
    if (!file.type.startsWith("image/")) { setToast("请选择图片文件"); return; }
    if (file.size > 2 * 1024 * 1024) { setToast("头像图片不能超过 2 MB"); return; }
    try {
      const payload = await uploadAvatar(file);
      setAvatarUrl(payload.url);
      setToast("头像已更新并保存");
      return;
    } catch {
      // 未登录或本地开发环境无法使用对象存储时，保留浏览器本地头像。
    }
    const reader = new FileReader();
    reader.onload = () => { if (typeof reader.result === "string") { setAvatarUrl(reader.result); setToast("头像已更新"); } };
    reader.onerror = () => setToast("头像读取失败");
    reader.readAsDataURL(file);
  };
  const resetAvatar = () => { setAvatarUrl(""); setToast("已恢复默认头像"); };
  const refreshBangumi = async () => {
    const result = await refreshBangumiRecords(anime, bangumiSyncTypes, undefined, syncSettings);
    setAnime(result.anime);
    await Promise.all(result.anime.filter((item) => persistedMediaIds.current.has(item.id)).map((item) => persistAnime(item)));
    return result.count;
  };
  const toggleSyncSetting = (provider: SyncProvider, field: SyncField) => {
    setSyncSettings((current) => ({ ...current, [provider]: { ...current[provider], [field]: !current[provider][field] } }));
  };
  const reloadMediaLibrary = async () => {
    const payload = await loadMedia();
    const loaded = payload.subjects.map((item, index) => normalizeLoadedAnime(item as Partial<Anime> & Record<string, unknown>, index));
    persistedMediaIds.current = new Set(loaded.map((item) => item.id));
    confirmedMedia.current = new Map(loaded.map((item) => [item.id, item]));
    cacheConfirmedMedia();
    setAnime(loaded);
    return loaded.length;
  };
  const syncBangumiAccount = async (direction: "pull" | "push", types: MediaType[]) => {
    const response = await fetch("/api/bangumi/account/sync", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ direction, types }),
    });
    const payload = await response.json().catch(() => ({})) as { error?: string; details?: string; synced?: number; failed?: number; errors?: Array<{ error?: string }> };
    if (!response.ok) throw new Error([payload.error || "Bangumi 账号同步失败", payload.details].filter(Boolean).join("："));
    if (direction === "pull") await reloadMediaLibrary();
    return { synced: Number(payload.synced) || 0, failed: Number(payload.failed) || 0, failureReason: payload.errors?.[0]?.error || "" };
  };
  const runSync = async (target: SyncTarget) => {
    if (syncing) return;
    if (Object.keys(mediaSaveStates).length) { setToast("请先完成或重试未保存的收藏，再执行同步。"); return; }
    if (target === "bangumi_push" && !window.confirm("将月下集中由 Bangumi 管理的条目状态、评分、标签、备注和动画进度写入 Bangumi。确认继续？")) return;
    setSyncing(target);
    try {
      if (target === "bangumi") {
        setToast(`Bangumi 已刷新 ${await refreshBangumi()} 部`);
      } else {
        const direction = target === "bangumi_pull" ? "pull" : "push";
        const result = await syncBangumiAccount(direction, bangumiSyncTypes);
        setToast(`${direction === "pull" ? "Bangumi 导入" : "Bangumi 写回"}完成：成功 ${result.synced} 条${result.failed ? `，失败 ${result.failed} 条${result.failureReason ? `（${result.failureReason}）` : ""}` : ""}`);
      }
    } catch (error) {
      setToast(error instanceof Error ? error.message : "同步失败，请稍后重试");
    } finally {
      setSyncing(null);
      setSyncDialogTarget(null);
    }
  };
  const retryPreferences = async () => {
    if (preferencesReady) { setPreferencesRetry((value) => value + 1); return; }
    try {
      const saved = await loadTrackerState<CachedTrackerState>();
      applyState(saved ?? {});
      setPreferencesError("");
      setPreferencesReady(true);
    } catch (error) {
      setPreferencesError(error instanceof Error ? error.message : "偏好设置读取失败");
    }
  };
  const openSyncDialog = (target: SyncTarget) => { setModal(null); setSyncDialogTarget(target); };

  const detailItem = modal === "detail" ? anime.find((item) => item.id === detailId) : undefined;
  return <main className={`app-shell font-${font} theme-yuehua ${closingModal ? "secondary-closing" : ""}`} style={{ "--softness": softness / 100, "--primary": primaryColor, "--accent": accentColor } as React.CSSProperties}>
    {backgroundVersion > 0 && <div className="custom-background" aria-hidden="true"
      data-mirror-x={backgroundTransform.mirrorX} data-mirror-y={backgroundTransform.mirrorY}>
      <CoverImage key={backgroundVersion} src={customBackgroundUrl(backgroundVersion)} alt="" placeholder=""
        className="background-picture" framing={backgroundTransform} eager />
    </div>}
    <header className="topbar"><div className="topbar-inner">
      <MoonThemeButton />
      <nav className="desktop-nav" aria-label="一级导航"><button className={activeView === "acg" ? "active" : ""} onClick={() => setActiveView("acg")}>ACGNM</button><button className={activeView === "devices" ? "active" : ""} onClick={() => setActiveView("devices")}>藏品库</button></nav>
      <label className="library-search" inert={modal === "settings"}><span aria-hidden="true">⌕</span><input type="search" name="collection-search" aria-label={activeView === "devices" ? "搜索藏品或编号" : "搜索收藏或编号"} autoComplete="off" value={listQuery} onChange={(event) => {
        // A password manager can update an unfocused field without a search interaction.
        if (event.currentTarget === document.activeElement) setListQuery(event.currentTarget.value);
      }} placeholder={activeView === "devices" ? "搜索藏品或编号" : "搜索收藏或编号"} title="输入 #123 查收藏，#D123 查藏品" /></label>
      <div className="header-actions"><button className="icon-button health-dot" onClick={() => setModal("connectivity")} aria-label="连通性检查"><i /></button><button className={`quiet-button sync-trigger ${modal === "sync" ? "open" : ""}`} onClick={() => modal === "sync" ? closeSecondary() : setModal("sync")} aria-expanded={modal === "sync"}><span className="button-label">同步</span><i className="sync-chevron" aria-hidden="true" /></button><ActionButton variant="primary" className="add-trigger" onClick={() => activeView === "devices" ? openDeviceEditor(null) : setModal("add")}><span className="plus-icon" aria-hidden="true">＋</span><span className="button-label">添加</span></ActionButton><button className="avatar" onClick={() => setModal("settings")} aria-label="打开偏好设置">{avatarUrl ? <img src={avatarUrl} alt="自定义头像" /> : DEFAULT_AVATAR_INITIAL}</button>{modal === "sync" && <><button className="popover-dismiss" onClick={() => closeSecondary()} aria-label="关闭同步菜单" /><LazyPanel close={() => closeSecondary()}><SyncMenu close={() => closeSecondary()} syncing={syncing} open={openSyncDialog} /></LazyPanel></>}</div>
    </div></header>
    <nav className="mobile-view-tabs" aria-label="一级导航"><button className={activeView === "acg" ? "active" : ""} onClick={() => setActiveView("acg")}>ACGNM</button><button className={activeView === "devices" ? "active" : ""} onClick={() => setActiveView("devices")}>藏品库</button></nav>

    <div className="page-wrap">
      {((activeView === "acg" && anime.length > 0 && !stateLoaded) || (activeView === "devices" && devices.length > 0 && !devicesLoaded)
        || (!preferencesReady && !preferencesError && (anime.length > 0 || devices.length > 0))) &&
        <section className="save-notices" role="status">正在核对云端数据，请稍后再编辑。</section>}
      {cloudChanged && <section className="save-notices"><div role="status"><span>请刷新以核对云端最新内容。</span>
        <button disabled={!!modal || preferencesSaving || hasUnconfirmedChanges} onClick={() => window.location.reload()}>刷新</button>
        <button onClick={() => setCloudChanged(false)}>稍后</button>
      </div></section>}
      {activeView === "devices" && !numberSearch && searchingLibrary && devicesLoaded && !deviceLoadError && <div className="search-scope" role="status">
        <span>在当前藏品筛选中搜索 · {visibleDevices.length} 项</span>
        <button onClick={() => { setDeviceCategoryTab("all"); setDeviceSubCategory("all"); setDeviceStatusTab("all"); }}>扩大到全部藏品</button>
        <button onClick={() => setListQuery("")}>清除搜索</button>
      </div>}
      {((!stateLoaded && !anime.length) || (!devicesLoaded && !devices.length && activeView === "devices") || mediaLoadError || deviceLoadError) && <section className="save-notices" aria-label="加载状态">
        {!stateLoaded && !anime.length && <p role="status">正在读取收藏…</p>}
        {!devicesLoaded && !devices.length && activeView === "devices" && <p role="status">正在读取藏品…</p>}
        {(mediaLoadError || deviceLoadError) && <div role="alert"><span>{mediaLoadError || deviceLoadError}</span><button onClick={() => window.location.reload()}>重新加载</button></div>}
      </section>}
      {(preferencesError || preferencesSaving || Object.keys(mediaSaveStates).length > 0) && <section className="save-notices" aria-label="保存状态">
        {preferencesError && <div role="alert"><span>{preferencesError}</span><button onClick={() => void retryPreferences()}>{preferencesReady ? "重试保存设置" : "重新读取设置"}</button></div>}
        {preferencesSaving && <p role="status">正在保存设置…</p>}
        {Object.entries(mediaSaveStates).map(([id, error]) => <div key={id} role={error ? "alert" : "status"}><span>{error || "正在保存收藏…"}</span>{error && <button onClick={() => { const failed = failedMediaSaves.current.get(Number(id)); if (failed) void persistAnime(failed.item, failed.original).catch(() => undefined); }}>重试保存</button>}</div>)}
        {Object.values(mediaSaveStates).some(Boolean) && <button onClick={() => window.location.reload()}>刷新核对云端</button>}
      </section>}
      {!numberSearch && (activeView !== "acg" || activeMedia !== "visual") && <CollectionSummary
        beijingTime={beijingTime} activeCollectionTotal={statusCounts.watching} activeMediaCounts={activeMediaCounts}
        activeDeviceCount={activeDeviceCount} totalInvestment={totalInvestment}
      />}
      {activeView === "acg" ? <MediaLibrary numberSearch={numberSearch} batch={{ busy: batchBusy, begin: beginBatch }} searchQuery={listQuery} searchGroups={searchGroups} ready={locationReady && stateLoaded && !mediaLoadError} searching={searchingLibrary} clearSearch={() => setListQuery("")}
        galleryEditor={{
          load: loadDetail, onStorageChange: storageChanged, pending: (id) => pendingMediaChanges.current.has(mediaLocalIds.current.get(id) || id) || mediaSaveStates[mediaLocalIds.current.get(id) || id] !== undefined, discard: discardDetailEdits, remove: removeAnime,
          save: async (item, original) => {
            await persistAnime(item, original);
            return confirmedMedia.current.get(item.id) || item;
          },
          collections, uploadImage: uploadImageAsset, imageUploading: thumbnailUploading,
          visualSubtypeLabels, videoSubtypeLabels, syncSettings, titleMode,
        }}
        anime={anime} visibleAnime={visibleAnime} collections={collections} activeStatus={activeStatus} setActiveStatus={setActiveStatus} statusCounts={statusCounts}
        activeMedia={resultMedia} setActiveMedia={setActiveMedia} includeStandaloneMedia={includeStandaloneMedia} setIncludeStandaloneMedia={setIncludeStandaloneMedia} mediaOrder={mediaOrder} mediaDragIndex={mediaDragIndex} moveMediaTab={moveMediaTab}
        activeCollection={activeCollection} setActiveCollection={setActiveCollection} selectCollection={selectCollection} openCollectionManager={() => setModal("collection_manager")}
        openAdd={() => setModal("add")} openCollection={() => setModal("collection")} openSubtypeManager={openSubtypeManager} acgLayout={acgLayout} setAcgLayout={setAcgLayout} musicLayout={musicLayout} setMusicLayout={setMusicLayout}
        ratingScope={ratingScope} setRatingScope={setRatingScope} scoreFloor={scoreFloor} setScoreFloor={setScoreFloor} activeTags={activeTags} setActiveTags={setActiveTags} tagCounts={tagCounts} setTagPreferences={setTagPreferences} hideDropped={hideDropped} setHideDropped={setHideDropped} sortOptions={sortOptions} sortMode={sortMode} setSortMode={setSortMode}
        musicAlbum={musicAlbum} setMusicAlbum={setMusicAlbum} musicArtist={musicArtist} setMusicArtist={setMusicArtist} musicLyricist={musicLyricist} setMusicLyricist={setMusicLyricist} animeSongsOnly={animeSongsOnly} setAnimeSongsOnly={setAnimeSongsOnly} visualSubtype={visualSubtype} setVisualSubtype={setVisualSubtype} visualSubtypeLabels={visualSubtypeLabels} videoSubtype={videoSubtype} setVideoSubtype={setVideoSubtype} videoSubtypeLabels={videoSubtypeLabels}
        onAdjust={(id, delta) => adjust(id, delta, Date.now())} onDetails={openDetails} onRate={(id, score) => rateAnime(id, score, Date.now())} onBatchDelete={deleteSelectedAnime} titleMode={titleMode} openCalendar={openCalendar} toggleCalendarTracking={(entry) => toggleCalendarTracking(entry, Date.now())} airingSchedules={airingSchedules} airingBySubjectId={airingBySubjectId}
      /> : <DeviceLibrary numberSearch={numberSearch} ready={locationReady && devicesLoaded && !deviceLoadError} searching={searchingLibrary}
        deviceCount={devices.length} categoryCounts={categoryCounts} visibleDevices={visibleDevices} activeCount={activeDeviceCount} totalInvestment={totalInvestment} categoryTab={deviceCategoryTab} setCategoryTab={setDeviceCategoryTab} categories={deviceCategories} categoryLabels={deviceCategoryLabels} statusTab={deviceStatusTab} setStatusTab={setDeviceStatusTab} visibleSubCategories={visibleDeviceSubCategories} subCategory={deviceSubCategory} setSubCategory={setDeviceSubCategory} openCategoryManager={openDeviceCategoryManager} layout={deviceLayout} setLayout={setDeviceLayout} openEditor={openDeviceEditor} onDelete={deleteDevice} onReceipt={openReceipt}
      />}
    </div>

    <nav className="mobile-nav"><button className={activeView === "acg" ? "active" : ""} onClick={() => { setActiveView("acg"); setActiveStatus("watching"); setActiveMedia("all"); }}><i>◇</i><span>首页</span></button><button onClick={() => openCalendar()}><i>◷</i><span>日历</span></button><button className="mobile-nav-add" onClick={() => activeView === "devices" ? openDeviceEditor(null) : setModal("add")}><i>＋</i><span>添加</span></button><button onClick={() => setModal("sync")}><i>↻</i><span>同步</span></button><button onClick={() => setModal("settings")}><i>○</i><span>我的</span></button></nav>
    {modal === "settings" && <SettingsModal initialSecurityOpen={securityAutoOpen} onSecurityClosed={() => {
      setSecurityAutoOpen(false);
      const url = new URL(window.location.href);
      url.searchParams.delete("security");
      url.searchParams.delete("mcp");
      url.searchParams.delete("force");
      url.searchParams.delete("baidu");
      if (url.hash === "#backup-cloud") url.hash = "";
      if (url.href !== window.location.href) window.history.replaceState(window.history.state, "", url);
    }}
      font={font} setFont={setFont}
      avatarUrl={avatarUrl} chooseAvatar={chooseAvatar} resetAvatar={resetAvatar}
      primaryColor={primaryColor} setPrimaryColor={setPrimaryColor}
      accentColor={accentColor} setAccentColor={setAccentColor}
      softness={softness} setSoftness={setSoftness}
      titleMode={titleMode} setTitleMode={setTitleMode}
      backgroundUrl={backgroundVersion ? customBackgroundUrl(backgroundVersion) : ""}
      backgroundTransform={backgroundTransform} setBackgroundTransform={setBackgroundTransform}
      backgroundReady={preferencesReady} backgroundUploading={backgroundUploading} uploadBackground={uploadBackground}
      syncSettings={syncSettings}
      toggleSyncSetting={toggleSyncSetting}
      close={() => closeSecondary()}
    />}
    <LazyPanel key={modal || syncDialogTarget || "idle"} close={() => { setSyncDialogTarget(null); closeSecondary(); }}>
    {modal === "add" && <AddModal query={query} setQuery={(value) => { setQuery(value); setSearchError(""); setSearchAttempted(false); setSearchResults([]); setSearching(false); }} search={triggerSearch} searching={searching} searchError={searchError} searchAttempted={searchAttempted} results={searchResults} choose={chooseSearch} form={addForm} setForm={setAddForm} collections={collections} close={() => closeSecondary()} submit={() => addAnime(Date.now())} uploadImage={uploadImageAsset} thumbnailUploading={thumbnailUploading} visualSubtypeLabels={visualSubtypeLabels} openSubtypeManager={openSubtypeManager} videoSubtypeLabels={videoSubtypeLabels} />}
    {modal === "collection" && <CollectionModal name={collectionName} setName={setCollectionName} close={() => closeSecondary()} submit={createCollection} />}
    {modal === "collection_manager" && <CollectionManagerModal collections={collections} close={() => closeSecondary()} save={(next) => { const removed = new Set(collections.filter((name) => !next.includes(name))); setCollections(next); if (removed.size) { const affected = anime.filter((item) => item.collection && removed.has(item.collection)); setAnime((items) => items.map((item) => item.collection && removed.has(item.collection) ? { ...item, collection: "", updatedAt: Date.now() } : item)); affected.forEach((item) => { saveInBackground({ ...item, collection: "", updatedAt: Date.now() }); }); } if (activeCollection !== "all" && !next.includes(activeCollection)) setActiveCollection("all"); closeSecondary(); setToast("合集顺序已保存"); }} />}
    {syncDialogTarget && <SyncModal target={syncDialogTarget} close={() => { if (!syncing) setSyncDialogTarget(null); }} run={runSync} syncing={syncing} bangumiSyncTypes={bangumiSyncTypes} toggleBangumiType={(type) => setBangumiSyncTypes((types) => types.includes(type) ? types.filter((item) => item !== type) : [...types, type])} />}
    {modal === "connectivity" && <ConnectivityModal close={() => closeSecondary()} />}
    {modal === "calendar" && <CalendarModal initialDay={calendarDay} close={() => closeSecondary()} titleMode={titleMode} anime={anime} airingSchedules={airingSchedules} toggle={(entry) => toggleCalendarTracking(entry, Date.now())} refreshSchedules={refreshAiringSchedules} />}
    {modal === "complete" && completionId !== null && <CompletionModal item={anime.find((item) => item.id === completionId)} close={() => closeSecondary()} confirm={() => completeAnime(Date.now())} />}
    {detailItem && <DetailDrawer onStorageChange={storageChanged} viewerGuard={detailGuard} key={detailItem.id} item={detailItem} collections={collections} close={() => { discardDetailEdits(detailItem.id); closeSecondary(); }} save={saveDetails} remove={removeAnime} uploadImage={uploadImageAsset} imageUploading={thumbnailUploading} visualSubtypeLabels={visualSubtypeLabels} videoSubtypeLabels={videoSubtypeLabels} syncSettings={syncSettings} />}
    {subtypeMedia && <SubtypeModal media={subtypeMedia}
      labels={subtypeMedia === "visual" ? visualSubtypeLabels : videoSubtypeLabels}
      close={closeSubtypeManager} save={(labels) => saveSubtypes(subtypeMedia, labels, Date.now())} />}
    {modal === "device" && deviceForm && <DeviceModal form={deviceForm} setForm={setDeviceForm} device={deviceDraft} categories={deviceCategories} subCategories={deviceSubCategories} close={() => closeSecondary()} submit={submitDevice} />}
    {modal === "device_categories" && <DeviceSubCategoryModal value={deviceSubCategories} categoryLabels={deviceCategoryLabels} initialCategory={deviceCategoryManagerTab} close={() => closeSecondary()} toast={setToast} save={(value, labels) => { const nextLabels = normalizeDeviceCategoryLabels(labels); const nextCategories = deviceCategoriesForPreferences(nextLabels, value); setDeviceSubCategories(value); setDeviceCategoryLabels(nextLabels); if (deviceCategoryTab !== "all" && !nextCategories.some((category) => category.id === deviceCategoryTab)) setDeviceCategoryTab("all"); if (deviceCategoryManagerTab && !nextCategories.some((category) => category.id === deviceCategoryManagerTab)) setDeviceCategoryManagerTab(nextCategories[0]?.id || "audio"); if (deviceSubCategory !== "all" && !Object.values(value).flat().includes(deviceSubCategory)) setDeviceSubCategory("all"); closeSecondary(); setToast("设备分类名称与子类顺序已保存"); }} />}
    {modal === "receipt" && receiptPreview && <ReceiptModal device={receiptPreview} close={() => closeSecondary()} />}
    </LazyPanel>
    {toast && <div className="toast" role="status">{toast}</div>}
  </main>;
}
