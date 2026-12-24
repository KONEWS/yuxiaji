import { useEffect, useRef } from "react";
import { ActionButton } from "../tracker/ui";
import type { useBackupPanel } from "./use-backup-panel";

export function ArchiveSettingsForm({
  zipInput,
  message,
  isError,
  settings,
  archiveLoadError,
  lastError,
  busy,
  refreshHistory,
  createArchive,
  uploadArchive,
  configureArchives,
}: ReturnType<typeof useBackupPanel>["archiveSettings"]) {
  const notice = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (isError) notice.current?.scrollIntoView({ block: "nearest" });
  }, [isError, message]);

  return (
    <>
      <div className="backup-section backup-primary-section">
        <div className="backup-section-heading">
          <h3>完整备份</h3>
          <span className="backup-label">数据与本站图片</span>
        </div>
        <p>包含收藏、藏品、偏好设置、日历和本站保存的图片。外部图片和网盘内容保留地址，文件仍由原服务保存。</p>
        <div className="backup-actions">
          <ActionButton variant="primary" disabled={busy || !settings} onClick={createArchive}>
            创建完整备份
          </ActionButton>
          <ActionButton disabled={busy || !settings} onClick={() => zipInput.current?.click()}>
            上传 ZIP 备份
          </ActionButton>
          <ActionButton disabled={busy} onClick={refreshHistory}>
            刷新记录
          </ActionButton>
          <input
            ref={zipInput}
            type="file"
            accept="application/zip,.zip"
            multiple
            hidden
            disabled={busy}
            aria-label="选择完整备份的全部 ZIP 文件"
            onChange={(event) => {
              const files = Array.from(event.target.files ?? []);
              event.target.value = "";
              if (files.length) uploadArchive(files);
            }}
          />
        </div>
        <p className="backup-small-note">
          备份保存后可下载 ZIP
          离线留存；有多个分包时，恢复时同时选择全部分包。上传文件只添加备份记录，预览并确认后才会恢复。
        </p>
        {archiveLoadError && (
          <p className="backup-notice" data-tone="error">
            {archiveLoadError}
          </p>
        )}
      </div>

      {message && (
        <p
          ref={notice}
          className="backup-notice backup-operation-message"
          data-tone={isError ? "error" : busy ? "progress" : "success"}
          role="status"
          aria-live="polite"
        >
          {message}
        </p>
      )}

      {settings && (
        <div className="backup-schedule">
          <div className="backup-schedule-copy">
            <b>自动备份</b>
            <span>{settings.scheduleLabel}</span>
          </div>
          <button
            type="button"
            className="backup-switch"
            role="switch"
            aria-checked={settings.enabled}
            aria-label="自动备份"
            disabled={busy}
            onClick={() => configureArchives(!settings.enabled, settings.retentionDays)}
          >
            <span />
          </button>
          <label className="backup-retention">
            保留时间
            <select
              disabled={busy}
              value={settings.retentionDays}
              onChange={(event) => configureArchives(settings.enabled, Number(event.target.value))}
            >
              <option value={7}>7 天</option>
              <option value={14}>14 天</option>
              <option value={30}>30 天</option>
            </select>
          </label>
          {lastError && (
            <p className="backup-notice" data-tone="error">
              最近一次自动备份未完成：{lastError}
            </p>
          )}
        </div>
      )}
    </>
  );
}
