import { useRef, useState } from "react";
import type { SaveObserver } from "../../../lib/client/media-save-queue";
import type { Notify } from "./use-toast";
import type { LibraryData } from "./use-library-data";
import type { DialogState } from "./use-dialog-state";

export function useMediaDeletion(
  library: LibraryData,
  { closeSecondary }: DialogState,
  status: SaveObserver["status"],
  cacheConfirmedMedia: () => void,
  setToast: Notify,
) {
  const { anime, setAnime, queue, stateLoaded, mediaLoadError } = library;
  const batchLock = useRef(false);
  const [batchBusy, setBatchBusy] = useState(false);
  const beginBatch = () => {
    if (batchLock.current) return;
    batchLock.current = true;
    setBatchBusy(true);
    return () => {
      batchLock.current = false;
      setBatchBusy(false);
    };
  };
  const allowDeletion = () => {
    if (stateLoaded && !mediaLoadError) return true;
    setToast("请等待收藏读取成功后再删除；读取失败时请重新加载。");
    return false;
  };
  const removeAnime = (id: number) => {
    const release = beginBatch();
    if (!release) {
      setToast("请先等待当前批量操作结束。");
      return;
    }
    if (!allowDeletion()) {
      release();
      return;
    }
    const removed = anime.find((item) => item.id === id);
    setAnime((items) => items.filter((item) => item.id !== id));
    void queue
      .remove(id, status)
      .catch((error) => {
        setToast(error instanceof Error ? error.message : "媒体删除失败");
        if (!removed) return;
        const restore = queue.hasChanges(id) ? removed : (queue.current(id) ?? removed);
        setAnime((items) => (items.some((item) => item.id === restore.id) ? items : [...items, restore]));
      })
      .finally(() => {
        cacheConfirmedMedia();
        release();
      });
    closeSecondary();
    setToast("条目已移除");
  };
  const deleteSelectedAnime = async (ids: number[]) => {
    const release = beginBatch();
    if (!release) return false;
    try {
      return await deleteSelection(ids);
    } finally {
      release();
    }
  };
  const deleteSelection = async (ids: number[]) => {
    if (!allowDeletion()) return false;
    const libraryIds = new Set(anime.map((item) => item.id));
    const uniqueIds = Array.from(new Set(ids)).filter((id) => libraryIds.has(id));
    if (!uniqueIds.length) return false;
    if (!window.confirm(`确定删除选中的 ${uniqueIds.length} 个收藏吗？可在数据备份的“最近删除”中恢复，保留 30 天。`)) return false;
    const results = await Promise.allSettled(uniqueIds.map((id) => queue.remove(id, status)));
    const deleted = new Set<number>();
    let succeeded = 0;
    for (const result of results) {
      if (result.status !== "fulfilled") continue;
      succeeded++;
      for (const id of result.value) deleted.add(id);
    }
    cacheConfirmedMedia();
    if (succeeded) setAnime((items) => items.filter((item) => !deleted.has(item.id)));
    const failed = results.length - succeeded;
    if (failed) {
      setToast(`${succeeded} 项已删除，${failed} 项删除失败`);
      return false;
    }
    setToast(`已删除 ${succeeded} 项收藏`);
    return true;
  };

  return { removeAnime, deleteSelectedAnime, batch: { busy: batchBusy, begin: beginBatch } };
}
