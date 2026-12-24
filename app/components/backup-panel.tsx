"use client";

import { useBackupPanel, type BackupPanelProps } from "./backup/use-backup-panel";
import { ArchiveSettingsForm } from "./backup/archive-settings";
import { BackupHistory } from "./backup/backup-history";
import { RestoreReview } from "./backup/restore-review";
import { RecentDeletions } from "./backup/recent-deletions";
import { CollectionTransfer } from "./backup/collection-transfer";

export function BackupPanel(props: BackupPanelProps) {
  const { titleId, settings, archivesLoaded, archiveSettings, history, recovery, recent, transfer } =
    useBackupPanel(props);
  return (
    <section className="security-card integration-card backup-panel" aria-labelledby={titleId}>
      <div className="security-card-title backup-heading">
        <div>
          <h2 id={titleId}>备份与恢复</h2>
          <p>保存完整副本，也能单独迁移收藏。</p>
        </div>
        <span className={settings?.enabled ? "enabled" : ""}>
          {settings
            ? settings.enabled
              ? "自动备份已开启"
              : "手动备份"
            : archivesLoaded
              ? "状态未确认"
              : "读取中"}
        </span>
      </div>
      <ArchiveSettingsForm {...archiveSettings} />
      <BackupHistory {...history} />
      <RestoreReview {...recovery} />
      <RecentDeletions {...recent} />
      <CollectionTransfer {...transfer} />
    </section>
  );
}
