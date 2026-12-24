import { useEffect, useState } from "react";
import { detailFromHistory } from "../../../lib/library-location";
import type { Device, DeviceForm, Modal } from "../../../lib/tracker-types";

export type DialogState = ReturnType<typeof useDialogState>;

export function useDialogState() {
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
  const [completionId, setCompletionId] = useState<number | null>(null);
  const [detailId, setDetailId] = useState<number | null>(null);
  const [deviceForm, setDeviceForm] = useState<DeviceForm | null>(null);
  const [receiptPreview, setReceiptPreview] = useState<Device | null>(null);

  const closeSecondary = (after?: () => void) => {
    if (!modal || closingModal) return;
    const closing = modal;
    if (closing === "detail" && detailFromHistory(history.state) === detailId) history.back();
    setClosingModal(closing);
    window.setTimeout(() => {
      setModal(null);
      setClosingModal(null);
      if (closing === "complete") setCompletionId(null);
      if (closing === "detail") setDetailId(null);
      if (closing === "device") setDeviceForm(null);
      if (closing === "receipt") setReceiptPreview(null);
      after?.();
    }, 190);
  };

  const onSecurityClosed = () => {
    setSecurityAutoOpen(false);
    const url = new URL(window.location.href);
    url.searchParams.delete("security");
    url.searchParams.delete("mcp");
    url.searchParams.delete("force");
    url.searchParams.delete("baidu");
    if (url.hash === "#backup-cloud") url.hash = "";
    if (url.href !== window.location.href) window.history.replaceState(window.history.state, "", url);
  };

  return {
    modal,
    setModal,
    closingModal,
    closeSecondary,
    completionId,
    setCompletionId,
    detailId,
    setDetailId,
    deviceForm,
    setDeviceForm,
    receiptPreview,
    setReceiptPreview,
    securityAutoOpen,
    onSecurityClosed,
  };
}
