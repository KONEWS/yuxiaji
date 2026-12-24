"use client";

import { type ReactNode, useEffect } from "react";
import { ActionButton } from "./ui";
import { useDialogBehavior } from "./use-dialog-behavior";

export const settingsTitles = {
  account: "账号安全", integrations: "数据源与同步", backup: "数据备份", cache: "本地缓存",
  mcp: "MCP 连接器", uploads: "Agent 上传统计", background: "背景图片",
};

export type SettingsPage = keyof typeof settingsTitles;
export type SettingsNavigation = { sidebar?: ReactNode; back: () => void; close: () => void };

export function SettingsFrame({ children, sidebar, page, back, close, busy = false, restore }: {
  children: ReactNode; sidebar?: ReactNode; page?: SettingsPage; back?: () => void; close: () => void;
  busy?: boolean; restore?: SettingsPage;
}) {
  const { dialogRef, requestClose } = useDialogBehavior({ close: sidebar ? close : back ?? close, busy });
  useEffect(() => {
    if (!sidebar && restore) dialogRef.current?.querySelector<HTMLButtonElement>(`[data-route="${restore}"]`)?.focus();
  }, [dialogRef, restore, sidebar]);

  return <div className="overlay sheet-overlay preferences-overlay" data-desktop={sidebar ? "true" : undefined} onPointerDown={event => {
    if (event.target === event.currentTarget && !busy) close();
  }}>
    <section className="settings-sheet preferences" data-view={page ? "child" : restore ? "return" : "home"}
      ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="settings-title">
      {sidebar && <fieldset disabled={busy} className="preferences-sidebar">{sidebar}</fieldset>}
      <header className="preferences-heading">
        {!sidebar && back && <ActionButton className="preferences-back" aria-label="返回设置" onClick={requestClose} disabled={busy}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5-7 7 7 7" /></svg>
        </ActionButton>}
        <h2 id="settings-title">{page ? settingsTitles[page] : sidebar ? "外观与显示" : "设置"}</h2>
        <ActionButton className="yuehua-close" aria-label="关闭设置" onClick={close} disabled={busy}>×</ActionButton>
      </header>
      <div className="preferences-content">{children}</div>
    </section>
  </div>;
}
