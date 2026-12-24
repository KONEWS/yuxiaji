import { ActionButton } from "../tracker/ui";
import { kindLabels, backupDate, backupSize, BackupDownloads } from "./backup-display";
import type { useBackupPanel } from "./use-backup-panel";

export function BackupHistory({
  zipInput,
  backups,
  archivesLoaded,
  archiveLoadError,
  showAll,
  setShowAll,
  busy,
  refreshHistory,
  downloadArchive,
  resumeArchive,
  previewRestore,
  visibleBackups,
}: ReturnType<typeof useBackupPanel>["history"]) {
  return (
    <>
      <div className="backup-section">
        <div className="backup-section-heading">
          <h3>备份记录</h3>
          <span className="backup-meta">北京时间</span>
        </div>
        {!archivesLoaded && <p className="backup-empty">正在读取备份记录…</p>}
        {archivesLoaded && !archiveLoadError && backups.length === 0 && (
          <p className="backup-empty">还没有完整备份，创建一份即可在这里下载和恢复。</p>
        )}
        <div className="backup-history">
          {visibleBackups.map((backup) => (
            <article className="backup-history-row" key={backup.id}>
              <div className="backup-history-copy">
                <div className="backup-history-title">
                  <b>{backupDate(backup.createdAt)}</b>
                  <span className="backup-status" data-status={backup.status}>
                    {backup.status === "complete" ? "已完成" : backup.status === "failed" ? "未完成" : "待继续"}
                  </span>
                </div>
                <p>
                  {kindLabels[backup.kind] ?? "备份"} · {backup.counts.subjects} 条收藏 · {backup.counts.devices}{" "}
                  件藏品 · {backup.assetCount} 张本站图片 · {backupSize(backup.assetBytes)}
                </p>
                {backup.status === "complete" && backup.downloadParts > 1 && (
                  <p>共 {backup.downloadParts} 个 ZIP 分包，恢复时同时选择全部分包。</p>
                )}
                {backup.status === "pending" && (
                  <div className="backup-progress">
                    <progress
                      value={backup.processedAssets}
                      max={Math.max(1, backup.totalAssets)}
                      aria-label="备份图片进度"
                    />
                    <span>
                      {backup.processedAssets} / {backup.totalAssets} 张图片
                    </span>
                  </div>
                )}
                {backup.error && (
                  <p className="backup-notice" data-tone="error">
                    {backup.error}
                  </p>
                )}
              </div>
              <div
                className="backup-row-actions"
                style={
                  backup.downloadParts > 1 ? { gridColumn: "1 / -1", justifyContent: "flex-start" } : undefined
                }
              >
                {backup.status === "complete" && (
                  <>
                    <BackupDownloads backup={backup} busy={busy} onRefresh={refreshHistory} downloadArchive={downloadArchive} />
                    <ActionButton disabled={busy} onClick={() => previewRestore(backup)}>
                      预览恢复
                    </ActionButton>
                  </>
                )}
                {backup.status !== "complete" && (
                  <ActionButton
                    disabled={busy}
                    onClick={() =>
                      backup.kind === "uploaded" ? zipInput.current?.click() : resumeArchive(backup)
                    }
                  >
                    {backup.kind === "uploaded"
                      ? "重新选择 ZIP 继续"
                      : backup.status === "failed"
                        ? "重试备份"
                        : "继续备份"}
                  </ActionButton>
                )}
              </div>
            </article>
          ))}
        </div>
        {backups.length > 5 && (
          <ActionButton className="backup-show-all" onClick={() => setShowAll(!showAll)}>
            {showAll ? "收起记录" : `查看全部 ${backups.length} 份备份`}
          </ActionButton>
        )}
      </div>
    </>
  );
}
