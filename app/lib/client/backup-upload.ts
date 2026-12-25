import {
  archiveFromPayload,
  archiveWarnings,
  grantFromPayload,
  inspectBackupZipParts,
  requestBackup,
  type ArchiveSummary,
} from "../backup-client.ts";
import { inspectBackupZip, readBackupZipEntry } from "../backup-zip.ts";

type UploadEvents = {
  proof: { currentPassword: string; totpCode: string };
  signal: AbortSignal;
  onArchive: (backup: ArchiveSummary) => void;
  onProgress: (index: number, count: number) => void;
};

/** Upload an independently verifiable copy. Restoring it requires a distinct preview and confirmation. */
export async function uploadBackupParts(
  files: readonly Blob[],
  { proof, signal, onArchive, onProgress }: UploadEvents,
  request = requestBackup,
) {
  const { manifest, assets } = await inspectBackupZipParts(files, inspectBackupZip, readBackupZipEntry, signal);
  signal.throwIfAborted();
  const started = await request("/api/backup/archive", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "upload-start", manifest, forRestore: true, ...proof }),
    signal,
  });
  const backup = archiveFromPayload(started);
  onArchive(backup);
  const recordProgress = (receipt: ArchiveSummary) => {
    if (receipt.id !== backup.id) throw new Error("备份响应与当前任务不一致，已停止处理，请刷新列表核对。");
    onArchive(receipt);
  };
  if (
    !Array.isArray(started.missingAssets) ||
    started.missingAssets.some((hash) => typeof hash !== "string" || !assets.has(hash))
  ) {
    throw new Error("服务器返回的待上传图片清单不完整，请刷新核对。");
  }
  let grant = grantFromPayload(started);
  const missing = [...new Set(started.missingAssets as string[])];
  for (let index = 0; index < missing.length; index += 1) {
    signal.throwIfAborted();
    const hash = missing[index];
    const source = assets.get(hash)!;
    onProgress(index + 1, missing.length);
    const image = await readBackupZipEntry(source.file, source.entry);
    const payload = await request(
      `/api/backup/archive?id=${encodeURIComponent(backup.id)}&sha256=${encodeURIComponent(hash)}`,
      {
        method: "PUT",
        headers: { "content-type": "application/octet-stream", "x-backup-grant": grant },
        body: image,
        signal,
      },
    );
    recordProgress(archiveFromPayload(payload));
    signal.throwIfAborted();
    grant = grantFromPayload(payload);
  }
  signal.throwIfAborted();
  const finished = await request("/api/backup/archive", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "upload-finish", id: backup.id, grant }),
    signal,
  });
  const completed = archiveFromPayload(finished);
  recordProgress(completed);
  if (completed.status !== "complete")
    throw new Error("备份尚未上传完整，请重新选择这份备份的全部 ZIP 文件继续。");
  const ticket = finished.previewGrant as { grant?: unknown; expiresAt?: unknown } | undefined;
  const previewGrant = typeof ticket?.grant === "string" && typeof ticket.expiresAt === "number"
    ? { id: completed.id, grant: ticket.grant, expiresAt: ticket.expiresAt } : null;
  return { ...completed, warnings: archiveWarnings(started), previewGrant };
}
