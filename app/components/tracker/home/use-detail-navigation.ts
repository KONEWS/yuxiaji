import { useEffect, useRef } from "react";
import { DetailDrawer } from "../lazy-dialogs";
import { detailFromHistory } from "../../../lib/library-location";
import type { Notify } from "./use-toast";
import type { Navigation } from "./use-library-navigation";
import type { DialogState } from "./use-dialog-state";
import type { MediaWrites } from "./use-media-writes";

export type DetailNavigation = ReturnType<typeof useDetailNavigation>;

export function useDetailNavigation(
  { activeView, activeMedia, activeStatus }: Navigation,
  dialogs: DialogState,
  { loadDetail, discardDetailEdits }: MediaWrites,
  setToast: Notify,
) {
  const { modal, setModal, closingModal, detailId, setDetailId, closeSecondary } = dialogs;
  const detailGuard = useRef<(() => boolean) | null>(null);
  const detailNavigation = useRef<AbortController | null>(null);
  const restoreAfterClose = useRef<number | undefined>(undefined);

  const openDetails = async (id: number, restoring = false) => {
    detailNavigation.current?.abort();
    const controller = new AbortController();
    detailNavigation.current = controller;
    DetailDrawer.preload();
    try {
      if (!(await loadDetail(id, controller.signal)) || controller.signal.aborted) return;
      const marker = detailFromHistory(history.state);
      if (restoring && marker !== id) return;
      if (marker !== id) history.pushState({ ...history.state, libraryDetail: id }, "", location.href);
      setDetailId(id);
      setModal("detail");
    } catch (error) {
      if (!controller.signal.aborted)
        setToast(error instanceof Error ? error.message : "读取收藏详情失败，请重试。");
    } finally {
      if (detailNavigation.current === controller) detailNavigation.current = null;
    }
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

  return { openDetails, detailGuard };
}
