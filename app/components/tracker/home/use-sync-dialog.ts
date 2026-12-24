import { useState } from "react";
import type { MediaType, SyncTarget } from "../../../lib/tracker-types";
import type { Notify } from "./use-toast";
import type { LibraryData } from "./use-library-data";
import type { DialogState } from "./use-dialog-state";
import type { MediaWrites } from "./use-media-writes";

export type SyncDialog = ReturnType<typeof useSyncDialog>;

export function useSyncDialog(
  library: LibraryData,
  { setModal }: DialogState,
  media: MediaWrites,
  setToast: Notify,
) {
  const { anime, setAnime, queue, preferences } = library;
  const {
    bangumiSyncTypes,
    setBangumiSyncTypes,
    settings: { syncSettings },
  } = preferences;
  const { mediaSaveStates, persistAnime, reloadMediaLibrary } = media;
  const [syncing, setSyncing] = useState<SyncTarget | null>(null);
  const [syncDialogTarget, setSyncDialogTarget] = useState<SyncTarget | null>(null);

  const refreshBangumi = async () => {
    const { refreshBangumiRecords } = await import("../../../lib/client/refresh-bangumi");
    const result = await refreshBangumiRecords(anime, bangumiSyncTypes, undefined, syncSettings);
    setAnime(result.anime);
    await Promise.all(result.anime.filter((item) => queue.isPersisted(item.id)).map((item) => persistAnime(item)));
    return result.count;
  };

  const syncBangumiAccount = async (direction: "pull" | "push", types: MediaType[]) => {
    const response = await fetch("/api/bangumi/account/sync", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ direction, types }),
    });
    const payload = (await response.json().catch(() => ({}))) as {
      error?: string;
      details?: string;
      synced?: number;
      failed?: number;
      errors?: Array<{ error?: string }>;
    };
    if (!response.ok)
      throw new Error([payload.error || "Bangumi 账号同步失败", payload.details].filter(Boolean).join("："));
    if (direction === "pull") await reloadMediaLibrary();
    return {
      synced: Number(payload.synced) || 0,
      failed: Number(payload.failed) || 0,
      failureReason: payload.errors?.[0]?.error || "",
    };
  };
  const runSync = async (target: SyncTarget) => {
    if (syncing) return;
    if (Object.keys(mediaSaveStates).length) {
      setToast("请先完成或重试未保存的收藏，再执行同步。");
      return;
    }
    if (
      target === "bangumi_push" &&
      !window.confirm("将月下集中由 Bangumi 管理的条目状态、评分、标签、备注和动画进度写入 Bangumi。确认继续？")
    )
      return;
    setSyncing(target);
    try {
      if (target === "bangumi") {
        setToast(`Bangumi 已刷新 ${await refreshBangumi()} 部`);
      } else {
        const direction = target === "bangumi_pull" ? "pull" : "push";
        const result = await syncBangumiAccount(direction, bangumiSyncTypes);
        setToast(
          `${direction === "pull" ? "Bangumi 导入" : "Bangumi 写回"}完成：成功 ${result.synced} 条${result.failed ? `，失败 ${result.failed} 条${result.failureReason ? `（${result.failureReason}）` : ""}` : ""}`,
        );
      }
    } catch (error) {
      setToast(error instanceof Error ? error.message : "同步失败，请稍后重试");
    } finally {
      setSyncing(null);
      setSyncDialogTarget(null);
    }
  };

  const openSyncDialog = (target: SyncTarget) => {
    setModal(null);
    setSyncDialogTarget(target);
  };
  const toggleBangumiType = (type: MediaType) =>
    setBangumiSyncTypes((types) =>
      types.includes(type) ? types.filter((item) => item !== type) : [...types, type],
    );

  return {
    syncing,
    openSyncDialog,
    target: syncDialogTarget,
    reset: () => setSyncDialogTarget(null),
    dialog: {
      close: () => {
        if (!syncing) setSyncDialogTarget(null);
      },
      run: runSync,
      syncing,
      bangumiSyncTypes,
      toggleBangumiType,
    },
  };
}
