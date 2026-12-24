import { useCallback, useEffect, useRef, useState } from "react";
import { loadMedia, type MediaStorageLink } from "../../../lib/client/media";
import { protectUnsavedChanges } from "../use-dialog-behavior";
import { flushClientCache } from "../../../lib/client-cache";
import type { Anime } from "../../../lib/tracker-types";
import { normalizeLoadedAnime } from "../../../lib/client/media-record";
import type { SaveObserver } from "../../../lib/client/media-save-queue";
import type { Notify } from "./use-toast";
import type { LibraryData } from "./use-library-data";
import type { DialogState } from "./use-dialog-state";
import { useMediaDeletion } from "./use-media-deletion";
import type { GalleryEditor } from "../gallery-viewer";

export type MediaWrites = ReturnType<typeof useMediaWrites>;

export function useMediaWrites(library: LibraryData, dialogs: DialogState, setToast: Notify) {
  const { queue, anime, setAnime, stateLoaded, mediaLoadError, libraryCache, preferences } = library;
  const { setDetailId, setCompletionId, closeSecondary } = dialogs;
  const {
    preferencesReady,
    preferencesError,
    settings: { backgroundUploading },
  } = preferences;
  const [thumbnailUploading, setThumbnailUploading] = useState(false);
  const [mediaSaveStates, setMediaSaveStates] = useState<Record<number, string>>({});
  const detailRequest = useRef(0);

  const mediaCacheTimer = useRef<number | undefined>(undefined);
  const flushMediaCache = useCallback(() => {
    if (mediaCacheTimer.current === undefined) return;
    window.clearTimeout(mediaCacheTimer.current);
    mediaCacheTimer.current = undefined;
    void libraryCache.current?.save("media", queue.snapshot());
  }, [libraryCache, queue]);
  const cacheConfirmedMedia = () => {
    mediaCacheTimer.current ??= window.setTimeout(flushMediaCache, 200);
  };

  const hasUnconfirmedChanges =
    backgroundUploading ||
    Boolean(preferencesReady && preferencesError) ||
    Object.keys(mediaSaveStates).length > 0;
  useEffect(() => {
    if (hasUnconfirmedChanges) return protectUnsavedChanges();
  }, [hasUnconfirmedChanges]);
  // Cover migrations are explicit: use Sync → Refresh metadata. Merely opening
  // the library must never rewrite collection records.
  useEffect(() => {
    const flush = () => {
      flushMediaCache();
      flushClientCache();
    };
    const hidden = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", hidden);
      flush();
    };
  }, [flushMediaCache]);
  const status: SaveObserver["status"] = (key, message) => {
    setMediaSaveStates((states) => {
      const next = { ...states };
      if (message === undefined) delete next[key];
      else next[key] = message;
      return next;
    });
  };
  const persistAnime = (item: Anime, original?: Anime) => {
    const visible = original || anime.find((current) => current.id === item.id);
    return queue.save({ item, original }, visible, stateLoaded && !mediaLoadError, {
      status,
      committed: (queueId, saved, latest) => {
        cacheConfirmedMedia();
        if (saved.id !== queueId) {
          setDetailId((current) => (current === queueId ? saved.id : current));
          setCompletionId((current) => (current === queueId ? saved.id : current));
        }
        setAnime((items) => {
          if (!latest)
            return saved.id === queueId
              ? items
              : items.map((current) => (current.id === queueId ? { ...current, id: saved.id } : current));
          const matches = (current: Anime) =>
            current.id === item.id || current.id === queueId || current.id === saved.id;
          return items.some(matches)
            ? items.map((current) => (matches(current) ? saved : current))
            : [...items, saved];
        });
      },
    });
  };
  const retryMediaSave = (key: number) => {
    const failed = queue.failedDraft(key);
    if (failed) void persistAnime(failed.item, failed.original).catch(() => undefined);
  };
  const discardDetailEdits = (id: number) =>
    queue.discardDetail(
      id,
      anime.find((item) => item.id === id),
      status,
    );
  const { removeAnime, deleteSelectedAnime, batch } = useMediaDeletion(
    library,
    dialogs,
    status,
    cacheConfirmedMedia,
    setToast,
  );
  const saveInBackground = (item: Anime, success?: string) => {
    void persistAnime(item)
      .then(() => {
        if (success) setToast(success);
      })
      .catch(() => undefined);
  };

  const uploadImageAsset = async (file?: File, purpose?: "gallery"): Promise<string | null> => {
    if (!file) return null;
    setThumbnailUploading(true);
    try {
      const { uploadMediaImage } = await import("../../../lib/client/uploads");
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

  const saveDetails = async (updated: Anime, original?: Anime) => {
    await persistAnime(updated, original);
    closeSecondary();
    setToast("修改已保存");
  };
  const storageChanged = (id: number, storageLinks: MediaStorageLink[]) => {
    const confirmed = queue.current(id);
    if (confirmed) {
      queue.updateSnapshot({ ...confirmed, storageLinks });
      if (stateLoaded && !mediaLoadError) cacheConfirmedMedia();
    }
    setAnime((items) => items.map((item) => (item.id === id ? { ...item, storageLinks } : item)));
  };
  const loadDetail = async (id: number, signal?: AbortSignal) => {
    const queueId = queue.keyFor(id);
    if (mediaSaveStates[queueId] !== undefined)
      throw new Error("这条收藏还有未确认的修改，请先重试保存，或刷新核对云端内容。");
    const version = queue.current(id)?.revision;
    const requestId = ++detailRequest.current;
    const payload = await loadMedia({ id: String(id) }, signal);
    if (signal?.aborted || requestId !== detailRequest.current) return;
    if (queue.hasChanges(id) || version !== queue.current(id)?.revision) {
      throw new Error("读取期间收藏发生了变化，请重新打开核对。");
    }
    const raw = payload.subjects[0];
    if (!raw) throw new Error("此收藏已被删除，请刷新收藏库。");
    const current = normalizeLoadedAnime(raw);
    if (current.id !== id) throw new Error("作品编号不匹配，请重新核对。");
    const previous = queue.current(current.id);
    queue.updateSnapshot(current);
    if (
      stateLoaded &&
      !mediaLoadError &&
      (previous?.revision !== current.revision ||
        JSON.stringify(previous?.storageLinks) !== JSON.stringify(current.storageLinks))
    )
      cacheConfirmedMedia();
    setAnime((items) => items.map((item) => (item.id === id ? current : item)));
    return current;
  };
  const reloadMediaLibrary = async () => {
    const payload = await loadMedia();
    const loaded = payload.subjects.map(normalizeLoadedAnime);
    queue.load(loaded, true);
    cacheConfirmedMedia();
    setAnime(loaded);
    return loaded.length;
  };
  const galleryEditor: GalleryEditor = {
    load: loadDetail,
    onStorageChange: storageChanged,
    pending: (id) => queue.hasChanges(id) || mediaSaveStates[queue.keyFor(id)] !== undefined,
    discard: discardDetailEdits,
    remove: removeAnime,
    save: async (item, original) => {
      await persistAnime(item, original);
      return queue.current(item.id) || item;
    },
    ...preferences.editor,
    uploadImage: uploadImageAsset,
    imageUploading: thumbnailUploading,
    titleMode: preferences.settings.titleMode,
  };

  return {
    mediaSaveStates,
    hasUnconfirmedChanges,
    retryMediaSave,
    batch,
    deleteSelectedAnime,
    galleryEditor,
    persistAnime,
    saveInBackground,
    reloadMediaLibrary,
    loadDetail,
    discardDetailEdits,
    saveDetails,
    imageUpload: { uploadImage: uploadImageAsset, thumbnailUploading },
    detailEditor: {
      onStorageChange: storageChanged,
      remove: removeAnime,
      uploadImage: uploadImageAsset,
      imageUploading: thumbnailUploading,
      save: saveDetails,
    },
  };
}
