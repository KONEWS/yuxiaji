import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  customBackgroundUrl,
  loadTrackerState,
  saveTrackerState,
  uploadCustomBackground,
} from "../../../lib/client/preferences";
import {
  defaultDeviceCategoryLabels,
  defaultDeviceSubCategories,
  defaultSyncSettings,
  deviceCategoriesForPreferences,
  normalizeDeviceCategoryLabels,
  normalizeDeviceSubCategories,
  normalizeMediaType,
  normalizeSyncSettings,
  normalizeVideoSubtypeLabels,
  normalizeVisualSubtypeLabels,
  type DeviceCategoryId,
  type DeviceCategoryLabels,
  type DeviceSubCategoryMap,
  type SyncField,
  type SyncProvider,
  type SyncSettings,
  type SubtypeLabels,
} from "../../../lib/constants";
import { protectUnsavedChanges } from "../use-dialog-behavior";
import {
  defaultBackgroundTransform,
  normalizeBackgroundTransform,
  type BackgroundTransform,
} from "../../../lib/cover-framing";
import type { LibraryCache } from "../../../lib/library-cache";
import { defaultMediaOrder, normalizeMediaOrder, sanitizeCollectionName } from "../../../lib/tracker-data";
import { PreferenceWriter } from "../../../lib/client-save-state";
import type { MediaTab, MediaType } from "../../../lib/tracker-types";
import type { Notify } from "./use-toast";
import { useAvatar } from "./use-avatar";
import { useLocalLayouts } from "./use-local-layouts";

export type CachedTrackerState = {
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

export type Preferences = ReturnType<typeof usePreferences>;

export function usePreferences(libraryCache: RefObject<LibraryCache | null>, setToast: Notify) {
  const { avatarUrl, setAvatarUrl, chooseAvatar, resetAvatar } = useAvatar(setToast);
  const layouts = useLocalLayouts();
  const [mediaOrder, setMediaOrder] = useState<MediaTab[]>(defaultMediaOrder);
  const [collections, setCollections] = useState<string[]>([]);
  const [visualSubtypeLabels, setVisualSubtypeLabels] = useState<SubtypeLabels>(normalizeVisualSubtypeLabels);
  const [videoSubtypeLabels, setVideoSubtypeLabels] = useState<SubtypeLabels>(normalizeVideoSubtypeLabels);
  const [font, setFont] = useState("modern");
  const [primaryColor, setPrimaryColor] = useState("#66CCFF");
  const [accentColor, setAccentColor] = useState("#8B8CD8");
  const [softness, setSoftness] = useState(72);
  const [titleMode, setTitleMode] = useState("cn");
  const [backgroundVersion, setBackgroundVersion] = useState(0);
  const [backgroundTransform, setBackgroundTransform] = useState(defaultBackgroundTransform);
  const [backgroundUploading, setBackgroundUploading] = useState(false);
  const [preferencesReady, setPreferencesReady] = useState(false);
  const [preferencesError, setPreferencesError] = useState("");
  const [preferencesRetry, setPreferencesRetry] = useState(0);
  const [preferencesSaving, setPreferencesSaving] = useState(false);
  const preferenceWriter = useRef(new PreferenceWriter<Record<string, unknown>>());
  const [bangumiSyncTypes, setBangumiSyncTypes] = useState<MediaType[]>([
    "anime",
    "game",
    "light_novel",
    "manga",
    "music",
  ]);
  const [syncSettings, setSyncSettings] = useState<SyncSettings>(() => defaultSyncSettings());
  const [deviceSubCategories, setDeviceSubCategories] = useState<DeviceSubCategoryMap>(() =>
    defaultDeviceSubCategories(),
  );
  const [deviceCategoryLabels, setDeviceCategoryLabels] = useState<DeviceCategoryLabels>(() =>
    defaultDeviceCategoryLabels(),
  );
  const mediaDragIndex = useRef<number | null>(null);
  const deviceCategories = useMemo(
    () => deviceCategoriesForPreferences(deviceCategoryLabels, deviceSubCategories),
    [deviceCategoryLabels, deviceSubCategories],
  );

  const applyState = useCallback(
    (saved: CachedTrackerState) => {
      if (!Object.keys(saved).length) {
        // A restored backup may have no user_state row. Discard any preview.
        saved = {
          collections: [],
          bangumiSyncTypes: ["anime", "game", "light_novel", "manga", "music"],
          syncSettings: defaultSyncSettings(),
          mediaOrder: defaultMediaOrder,
          deviceSubCategories: defaultDeviceSubCategories(),
          deviceCategoryLabels: defaultDeviceCategoryLabels(),
          visualSubtypeLabels: {},
          videoSubtypeLabels: {},
          avatarImage: "",
          font: "modern",
          softness: 72,
          primaryColor: "#66CCFF",
          accentColor: "#8B8CD8",
          titleMode: "cn",
        };
      }
      if (Array.isArray(saved.collections))
        setCollections(Array.from(new Set(saved.collections.map(sanitizeCollectionName).filter(Boolean))));
      if (Array.isArray(saved.bangumiSyncTypes))
        setBangumiSyncTypes(
          Array.from(
            new Set([
              ...saved.bangumiSyncTypes
                .map((type) => normalizeMediaType(type))
                .filter((type) => ["anime", "game", "light_novel", "manga", "music"].includes(type)),
              "music",
            ]),
          ) as MediaType[],
        );
      if (saved.syncSettings) setSyncSettings(normalizeSyncSettings(saved.syncSettings));
      if (Array.isArray(saved.mediaOrder)) setMediaOrder(normalizeMediaOrder(saved.mediaOrder));
      if (saved.deviceSubCategories)
        setDeviceSubCategories(normalizeDeviceSubCategories(saved.deviceSubCategories));
      if (saved.deviceCategoryLabels)
        setDeviceCategoryLabels(normalizeDeviceCategoryLabels(saved.deviceCategoryLabels));
      if (saved.visualSubtypeLabels)
        setVisualSubtypeLabels(normalizeVisualSubtypeLabels(saved.visualSubtypeLabels));
      if (saved.videoSubtypeLabels) setVideoSubtypeLabels(normalizeVideoSubtypeLabels(saved.videoSubtypeLabels));
      if (
        typeof saved.avatarImage === "string" &&
        (saved.avatarImage.startsWith("/api/avatar") || saved.avatarImage.startsWith("data:image/"))
      )
        setAvatarUrl(saved.avatarImage);
      else if (!saved.avatarImage) setAvatarUrl((current) => (current.startsWith("data:image/") ? current : ""));
      if (["modern", "round", "serif"].includes(saved.font || "")) setFont(saved.font!);
      if (typeof saved.softness === "number" && Number.isFinite(saved.softness))
        setSoftness(Math.min(94, Math.max(35, saved.softness)));
      setBackgroundTransform(normalizeBackgroundTransform(saved.backgroundTransform));
      setBackgroundVersion(
        typeof saved.backgroundVersion === "number" && Number.isFinite(saved.backgroundVersion)
          ? Math.max(0, saved.backgroundVersion)
          : 0,
      );
      if (typeof saved.primaryColor === "string" && /^#[0-9a-f]{6}$/i.test(saved.primaryColor))
        setPrimaryColor(saved.primaryColor.toUpperCase());
      if (typeof saved.accentColor === "string" && /^#[0-9a-f]{6}$/i.test(saved.accentColor))
        setAccentColor(saved.accentColor.toUpperCase());
      if (saved.titleMode === "cn" || saved.titleMode === "jp") setTitleMode(saved.titleMode);
    },
    [setAvatarUrl],
  );

  useEffect(() => {
    if (!preferencesReady) return;
    const serverState = {
      collections,
      bangumiSyncTypes,
      syncSettings,
      mediaOrder,
      deviceSubCategories,
      deviceCategoryLabels,
      visualSubtypeLabels,
      videoSubtypeLabels,
      avatarImage: avatarUrl.startsWith("/api/avatar") ? avatarUrl : "",
      font,
      softness,
      backgroundVersion,
      backgroundTransform,
      primaryColor,
      accentColor,
      titleMode,
    };
    if (!preferenceWriter.current.ready) {
      preferenceWriter.current.initialize(serverState);
      return;
    }
    // Protect edits during the debounce as well as during the write.
    const release = protectUnsavedChanges();
    let active = true;
    const timer = window.setTimeout(() => {
      setPreferencesSaving(true);
      void preferenceWriter.current
        .save(serverState, saveTrackerState)
        .then((changed) => {
          if (changed) void libraryCache.current?.save("preferences", serverState);
          setPreferencesError("");
        })
        .catch((error) => {
          setPreferencesError(error instanceof Error ? error.message : "偏好设置保存失败");
        })
        .finally(() => {
          release();
          if (active) setPreferencesSaving(false);
        });
    }, 450);
    return () => {
      active = false;
      window.clearTimeout(timer);
      release();
    };
  }, [
    collections,
    bangumiSyncTypes,
    syncSettings,
    mediaOrder,
    deviceSubCategories,
    deviceCategoryLabels,
    visualSubtypeLabels,
    videoSubtypeLabels,
    avatarUrl,
    font,
    softness,
    backgroundVersion,
    backgroundTransform,
    primaryColor,
    accentColor,
    titleMode,
    preferencesReady,
    preferencesRetry,
    libraryCache,
  ]);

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
    } finally {
      setBackgroundUploading(false);
    }
  };

  const toggleSyncSetting = (provider: SyncProvider, field: SyncField) => {
    setSyncSettings((current) => ({
      ...current,
      [provider]: { ...current[provider], [field]: !current[provider][field] },
    }));
  };

  const retryPreferences = async () => {
    if (preferencesReady) {
      setPreferencesRetry((value) => value + 1);
      return;
    }
    try {
      const saved = await loadTrackerState<CachedTrackerState>();
      applyState(saved ?? {});
      setPreferencesError("");
      setPreferencesReady(true);
    } catch (error) {
      setPreferencesError(error instanceof Error ? error.message : "偏好设置读取失败");
    }
  };

  return {
    applyState,
    preferencesReady,
    setPreferencesReady,
    preferencesError,
    setPreferencesError,
    preferencesSaving,
    retryPreferences,
    collections,
    setCollections,
    setVisualSubtypeLabels,
    setVideoSubtypeLabels,
    deviceCategories,
    deviceSubCategories,
    deviceCategoryLabels,
    setDeviceCategoryLabels,
    setDeviceSubCategories,
    bangumiSyncTypes,
    setBangumiSyncTypes,
    backgroundVersion,
    avatarUrl,
    appearance: { font, softness, primaryColor, accentColor, backgroundTransform },
    settings: {
      font,
      setFont,
      avatarUrl,
      chooseAvatar,
      resetAvatar,
      primaryColor,
      setPrimaryColor,
      accentColor,
      setAccentColor,
      softness,
      setSoftness,
      titleMode,
      setTitleMode,
      backgroundUrl: backgroundVersion ? customBackgroundUrl(backgroundVersion) : "",
      backgroundTransform,
      setBackgroundTransform,
      backgroundReady: preferencesReady,
      backgroundUploading,
      uploadBackground,
      syncSettings,
      toggleSyncSetting,
    },
    editor: { collections, visualSubtypeLabels, videoSubtypeLabels, syncSettings },
    mediaDisplay: {
      mediaOrder,
      mediaDragIndex,
      moveMediaTab,
      titleMode,
      acgLayout: layouts.acgLayout,
      setAcgLayout: layouts.setAcgLayout,
      musicLayout: layouts.musicLayout,
      setMusicLayout: layouts.setMusicLayout,
      visualSubtypeLabels,
      videoSubtypeLabels,
    },
    deviceDisplay: {
      layout: layouts.deviceLayout,
      setLayout: layouts.setDeviceLayout,
      categories: deviceCategories,
      categoryLabels: deviceCategoryLabels,
    },
  };
}
