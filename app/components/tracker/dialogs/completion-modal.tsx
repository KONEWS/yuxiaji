"use client";

import { useDialogBehavior } from "../use-dialog-behavior";

import { ActionButton, DialogActions } from "../ui";
import type { Anime } from "../../../lib/tracker-types";

export function CompletionModal({
  item,
  close,
  confirm,
}: {
  item?: Anime;
  close: () => void;
  confirm: () => void;
}) {
  const { dialogRef, requestClose } = useDialogBehavior({ close, enabled: Boolean(item) });
  if (!item) return null;
  return (
    <div
      className="overlay"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) requestClose();
      }}
    >
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="modal-card completion-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="complete-title"
      >
        <div className="completion-icon">✓</div>
        <p>最后一个进度已记录</p>
        <h2 id="complete-title">要把《{item.title}》标记为已完成吗？</h2>
        <span>确认后会移动到“已完成”，所有进度和评分都会保留。</span>
        <DialogActions>
          <ActionButton onClick={requestClose}>暂时不</ActionButton>
          <ActionButton variant="primary" onClick={confirm}>
            标记已完成
          </ActionButton>
        </DialogActions>
      </section>
    </div>
  );
}
