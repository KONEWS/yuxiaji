import { useEffect, useMemo, useRef, useState } from "react";
import { loadAiringSchedules } from "../../../lib/client/airing";
import { loadDevices } from "../../../lib/client/devices";
import { loadMedia } from "../../../lib/client/media";
import { loadTrackerState } from "../../../lib/client/preferences";
import { LibraryCache, canPrepareLibrary, removeLegacyCache, watchLogout } from "../../../lib/library-cache";
import type { AiringSchedule, Anime, Device } from "../../../lib/tracker-types";
import { normalizeDevice } from "../../../lib/client/device-form";
import { normalizeLoadedAnime } from "../../../lib/client/media-record";
import { MediaSaveQueue } from "../../../lib/client/media-save-queue";
import type { Notify } from "./use-toast";
import { usePreferences, type CachedTrackerState } from "./use-preferences";

function beginLibraryRead() {
  const controller = new AbortController();
  const { signal } = controller;
  const cache = new LibraryCache(signal);
  const unsubscribe = watchLogout(() => controller.abort());
  return {
    cache,
    controller,
    unsubscribe,
    media: cache.prepare("media", async () => (await loadMedia({}, signal)).subjects.map(normalizeLoadedAnime)),
    devices: cache.prepare("devices", async () => (await loadDevices({}, signal)).devices.map(normalizeDevice)),
    preferences: cache.prepare("preferences", async () => (await loadTrackerState<CachedTrackerState>(signal)) ?? {}),
    airing: cache.prepare("airing", async () => (await loadAiringSchedules({}, signal)).schedules),
  };
}

// A single authenticated document owns the early read. Remounts start fresh.
let initialRead = canPrepareLibrary() ? beginLibraryRead() : undefined;

export type LibraryData = ReturnType<typeof useLibraryData>;

export function useLibraryData(setToast: Notify) {
  const libraryCache = useRef<LibraryCache | null>(null);
  const preferences = usePreferences(libraryCache, setToast);
  const { applyState, setPreferencesReady, setPreferencesError } = preferences;
  const [queue] = useState(() => new MediaSaveQueue());
  const [anime, setAnime] = useState<Anime[]>([]);
  const [cloudChanged, setCloudChanged] = useState(false);
  const [stateLoaded, setStateLoaded] = useState(false);
  const [airingSchedules, setAiringSchedules] = useState<AiringSchedule[]>([]);
  const [devices, setDevices] = useState<Device[]>([]);
  const [devicesPersistable, setDevicesPersistable] = useState(false);
  const [devicesLoaded, setDevicesLoaded] = useState(false);
  const [mediaLoadError, setMediaLoadError] = useState("");
  const [deviceLoadError, setDeviceLoadError] = useState("");
  const loadedDevices = useRef<Device[]>([]);
  const airingBySubjectId = useMemo(
    () => new Map(airingSchedules.filter((item) => item.subjectId > 0).map((item) => [item.subjectId, item])),
    [airingSchedules],
  );

  const refreshAiringSchedules = async () => {
    const payload = await loadAiringSchedules();
    setAiringSchedules(payload.schedules);
    void libraryCache.current?.save("airing", payload.schedules);
  };

  useEffect(() => {
    removeLegacyCache();
    const reads = initialRead ?? beginLibraryRead();
    initialRead = undefined;
    const { cache, controller, unsubscribe } = reads;
    const { signal } = controller;
    libraryCache.current = cache;
    let lastCheck = 0;
    let checking = false;
    const recheck = async () => {
      if (signal.aborted || checking || document.hidden || Date.now() - lastCheck < 30000) return;
      checking = true;
      lastCheck = Date.now();
      try {
        if ((await cache.changedSinceLoad()) && !signal.aborted) setCloudChanged(true);
      } catch {
        /* Retain drafts when offline, retry on focus. */
      } finally {
        checking = false;
      }
    };
    window.addEventListener("focus", recheck);
    document.addEventListener("visibilitychange", recheck);
    void reads
      .airing((schedules) => setAiringSchedules(schedules))
      .catch(() => {
        /* retain the last schedule */
      });

    void reads
      .preferences((saved, confirmed) => {
        applyState(saved);
        if (confirmed) {
          setPreferencesReady(true);
          setPreferencesError("");
        }
      })
      .catch(() => {
        if (!signal.aborted) setPreferencesError("偏好设置读取失败，已暂停自动保存，请重新读取后再修改设置。");
      });
    void reads
      .media((loaded, confirmed) => {
        queue.load(loaded, confirmed);
        setAnime(loaded);
        if (confirmed) {
          setMediaLoadError("");
        }
      })
      .catch(() => {
        if (!signal.aborted) setMediaLoadError("收藏读取失败，当前显示的缓存可能不是最新内容，请重新加载后编辑。");
      })
      .finally(() => {
        if (!signal.aborted) setStateLoaded(true);
      });
    void reads
      .devices((loaded, confirmed) => {
        loadedDevices.current = loaded;
        setDevices(loaded);
        if (confirmed) {
          setDevicesPersistable(true);
          setDeviceLoadError("");
        }
      })
      .catch(() => {
        if (!signal.aborted) {
          setDevicesPersistable(false);
          setDeviceLoadError("藏品读取失败，暂不能保存或删除，请重新加载。");
        }
      })
      .finally(() => {
        if (!signal.aborted) setDevicesLoaded(true);
      });
    return () => {
      controller.abort();
      unsubscribe();
      window.removeEventListener("focus", recheck);
      document.removeEventListener("visibilitychange", recheck);
    };
  }, [applyState, setPreferencesReady, setPreferencesError, queue]);

  useEffect(() => {
    if (devicesPersistable && loadedDevices.current !== devices)
      void libraryCache.current?.save("devices", devices);
  }, [devices, devicesPersistable]);

  return {
    preferences,
    libraryCache,
    queue,
    anime,
    setAnime,
    devices,
    setDevices,
    devicesPersistable,
    cloudChanged,
    setCloudChanged,
    stateLoaded,
    devicesLoaded,
    mediaLoadError,
    deviceLoadError,
    airingSchedules,
    airingBySubjectId,
    refreshAiringSchedules,
  };
}
