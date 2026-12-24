import { useEffect, useRef, useState } from "react";
import { DetailDrawer } from "../lazy-dialogs";
import { detailFromHistory } from "../../../lib/library-location";
import { useEventCallback } from "../use-event-callback";
import type { LibraryFilters } from "./use-library-filters";
import type { DialogState } from "./use-dialog-state";
import type { MediaWrites } from "./use-media-writes";

export type DetailNavigation = ReturnType<typeof useDetailNavigation>;

export function useDetailNavigation(
  { navigation, media }: LibraryFilters,
  dialogs: DialogState,
  { loadDetail, discardDetailEdits }: MediaWrites,
) {
  const scope = JSON.stringify([navigation.activeView, navigation.listQuery, navigation.selectedSort, media.pageSignature]);
  const [opening, setOpening] = useState<{ id: number; scope: string; error?: string } | null>(null);
  const { modal, setModal, closingModal, detailId, setDetailId, closeSecondary } = dialogs;
  const detailGuard = useRef<(() => boolean) | null>(null);
  const detailNavigation = useRef<AbortController | null>(null);
  const restoreAfterClose = useRef<number | undefined>(undefined);

  const openDetails = (id: number, restoring = false) => {
    const marker = detailFromHistory(history.state);
    if (restoring && marker !== id) return;
    detailNavigation.current?.abort();
    DetailDrawer.preload();
    // Record the pending drawer as well, so Back can cancel a slow read.
    if (marker !== id) history.pushState({ ...history.state, libraryDetail: id }, "", location.href);
    setOpening({ id, scope });
    setDetailId(id);
    setModal("detail");
  };

  const closeOpening = useEventCallback(() => {
    detailNavigation.current?.abort();
    closeSecondary();
  });
  const read = useEventCallback(async (id: number, signal: AbortSignal) => {
    try {
      const item = await loadDetail(id, signal);
      if (signal.aborted || detailFromHistory(history.state) !== id) return;
      if (!item) throw new Error("读取已中断，请重试。");
      setOpening(null);
    } catch (error) {
      if (!signal.aborted) setOpening({ id, scope, error: error instanceof Error ? error.message : "读取收藏详情失败，请重试。" });
    }
  });

  useEffect(() => {
    if (modal !== "detail" || closingModal || !opening || opening.id !== detailId) return;
    if (opening.scope !== scope) {
      closeOpening();
      return;
    }
    if (opening.error) return;
    const controller = new AbortController();
    detailNavigation.current = controller;
    void read(opening.id, controller.signal);
    return () => {
      controller.abort();
      if (detailNavigation.current === controller) detailNavigation.current = null;
    };
  }, [scope, opening, modal, closingModal, detailId, read, closeOpening]);
  useEffect(() => {
    // A second Back or Forward may arrive during the drawer's exit animation.
    if (!modal && restoreAfterClose.current !== undefined) {
      const id = restoreAfterClose.current;
      restoreAfterClose.current = undefined;
      if (detailFromHistory(history.state) === id) void openDetails(id, true);
    }
    const pop = () => {
      const target = detailFromHistory(history.state);
      if (target !== detailId) detailNavigation.current?.abort();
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

  return { openDetails, detailGuard, closeOpening, opening: modal === "detail" && opening?.id === detailId ? opening : null };
}
