import { ActionButton } from "../tracker/ui";
import { backupDate, BackupDownloads, countLabels } from "./backup-display";
import type { useBackupPanel } from "./use-backup-panel";

export function RestoreReview({
  previewId,
  previewRegion,
  restorePreview,
  setRestorePreview,
  restoreConfirmed,
  setRestoreConfirmed,
  preRestoreBackupId,
  busy,
  refreshHistory,
  downloadArchive,
  restoreArchive,
  beforeRestore,
}: ReturnType<typeof useBackupPanel>["recovery"]) {
  return (
    <>
      {restorePreview && (
        <div className="backup-restore-preview" ref={previewRegion} role="region" aria-labelledby={previewId}>
          <div className="backup-section-heading">
            <h3 id={previewId}>恢复这份备份</h3>
            <span className="backup-meta">{backupDate(restorePreview.backup.createdAt)}</span>
          </div>
          <p>
            恢复会以备份内容替换当前收藏、藏品、偏好和日历。当前有、备份中没有的记录会被删除；开始前会先保存当前完整备份。
          </p>
          {restorePreview.warnings.map((warning) => <p role="status" key={warning}>{warning}</p>)}
          <table className="backup-comparison">
            <thead>
              <tr>
                <th scope="col">内容</th>
                <th scope="col">当前</th>
                <th scope="col">恢复后</th>
              </tr>
            </thead>
            <tbody>
              {countLabels.map(([key, label]) => (
                <tr key={key}>
                  <th scope="row">{label}</th>
                  <td>{restorePreview.current[key]}</td>
                  <td>{restorePreview.incoming[key]}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <label className="backup-confirm">
            <input
              type="checkbox"
              checked={restoreConfirmed}
              disabled={busy}
              onChange={(event) => setRestoreConfirmed(event.target.checked)}
            />
            <span>我确认替换当前数据，并删除备份中不存在的记录。</span>
          </label>
          <div className="backup-actions">
            <ActionButton variant="danger" disabled={busy || !restoreConfirmed} onClick={restoreArchive}>
              确认恢复
            </ActionButton>
            <ActionButton
              disabled={busy}
              onClick={() => {
                setRestorePreview(null);
                setRestoreConfirmed(false);
              }}
            >
              取消
            </ActionButton>
          </div>
        </div>
      )}

      {preRestoreBackupId && (
        <div className="backup-recovery-note">
          <p>恢复前备份已保留，可在记录中查看完成状态。</p>
          {beforeRestore?.status === "complete" && (
            <div className="backup-row-actions">
              {beforeRestore.downloadParts > 1 && (
                <p>恢复前备份共 {beforeRestore.downloadParts} 个分包，请全部保存。</p>
              )}
              <BackupDownloads backup={beforeRestore} busy={busy} onRefresh={refreshHistory} downloadArchive={downloadArchive} />
            </div>
          )}
          {!beforeRestore && (
            <ActionButton disabled={busy} onClick={refreshHistory}>
              刷新备份记录
            </ActionButton>
          )}
        </div>
      )}
    </>
  );
}
