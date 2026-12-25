import { archiveDownloadLinks, type ArchiveSummary, type BackupCounts } from "../../lib/backup-client";
import { ActionButton } from "../tracker/ui";

export const countLabels: Array<[keyof BackupCounts, string]> = [
  ["subjects", "收藏"],
  ["images", "画廊图片"],
  ["storageLinks", "网盘链接"],
  ["devices", "藏品"],
  ["settings", "偏好设置"],
  ["schedules", "日历安排"],
];
export const kindLabels: Record<ArchiveSummary["kind"], string> = {
  manual: "手动备份",
  scheduled: "自动备份",
  "before-restore": "恢复前备份",
  uploaded: "上传的备份",
};

export function backupLabel({ createdAt, id }: Pick<ArchiveSummary, "createdAt" | "id">) {
  const date = new Date(createdAt);
  const time = Number.isNaN(date.getTime()) ? "时间未知" : new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Asia/Shanghai",
  }).format(date);
  return `${time} · #${id.slice(-8)}`;
}
export function backupSize(bytes: number) {
  if (bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}
export function downloadJson(filename: string, value: unknown) {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function BackupDownloads({
  backup,
  busy,
  onRefresh,
  downloadArchive,
}: {
  backup: ArchiveSummary;
  busy: boolean;
  onRefresh: () => void;
  downloadArchive: (backup: ArchiveSummary, href: string) => void;
}) {
  const links = archiveDownloadLinks(backup);
  if (!links.length)
    return (
      <ActionButton disabled={busy} onClick={onRefresh}>
        刷新下载信息
      </ActionButton>
    );
  return (
    <>
      {links.map((link) => (
        <ActionButton key={link.part} disabled={busy} onClick={() => downloadArchive(backup, link.href)}>
          {link.label}
        </ActionButton>
      ))}
    </>
  );
}
