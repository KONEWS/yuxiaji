"use client";

import { useCallback, useEffect, useRef } from "react";

const FOCUSABLE = 'button:not(:disabled), a[href], summary, input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

export function protectUnsavedChanges() {
  const protect = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
  window.addEventListener("beforeunload", protect);
  return () => window.removeEventListener("beforeunload", protect);
}

/** Keyboard/focus behavior shared by editors, with a single guarded close path. */
export function useDialogBehavior<T extends HTMLElement = HTMLElement>({
  close, dirty = false, busy = false, enabled = true,
}: { close: () => void; dirty?: boolean; busy?: boolean; enabled?: boolean }) {
  const dialogRef = useRef<T>(null);
  const canClose = useCallback(() => !busy && (!dirty || window.confirm("有尚未保存的修改，确定关闭编辑吗？")), [busy, dirty]);
  const requestClose = useCallback(() => {
    if (canClose()) close();
  }, [canClose, close]);
  const latestClose = useRef(requestClose);
  useEffect(() => { latestClose.current = requestClose; }, [requestClose]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!enabled || !dialog) return;
    // Embedded editors share the native dialog's controls and focus boundary.
    const scope = dialog.closest('dialog, [role="dialog"][aria-modal="true"]') || dialog;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const isTopDialog = () => {
      const dialogs = document.querySelectorAll('dialog[open], [role="dialog"][aria-modal="true"]');
      return dialogs[dialogs.length - 1] === scope;
    };
    const focusable = () => Array.from(scope.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(element =>
      element.tabIndex >= 0 && element.getClientRects().length > 0 &&
      !element.closest('[inert], [hidden], fieldset:disabled') && getComputedStyle(element).visibility !== "hidden",
    );
    // Focus the labelled container without opening a phone's software keyboard.
    dialog.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isTopDialog() || event.defaultPrevented || event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        latestClose.current();
      } else if (event.key === "Tab") {
        const items = focusable();
        const first = items[0];
        const last = items[items.length - 1];
        const active = document.activeElement;
        if (!first) {
          event.preventDefault();
          dialog.focus();
        } else if (event.shiftKey && (active === first || active === dialog || !scope.contains(active))) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && (active === last || !scope.contains(active))) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    const onFocusIn = (event: FocusEvent) => {
      if (isTopDialog() && event.target instanceof Node && !scope.contains(event.target)) dialog.focus({ preventScroll: true });
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("focusin", onFocusIn);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("focusin", onFocusIn);
      if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    };
  }, [enabled]);

  return { dialogRef, requestClose, canClose };
}
