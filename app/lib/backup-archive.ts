import { backupCoverHashes } from "./backup-cover-hashes";
import { crc32 as nativeCrc32 } from "node:zlib";
import { exportSiteBackup, parseSiteBackup, restoredSequences, restoreSiteBackup, siteBackupFingerprint, SiteBackupError, validateSiteStorageLinks, type SiteBackup } from "./site-backup-data";
import { putVersionedImage } from "./versioned-image";
import { type ArchiveKind, type ArchiveSummary, type ArchiveRecord, type BackupEnv, MAX_ASSET_BYTES, JSON_HEADERS, HASH, backupUser, backupSha256, root, recordKey, blobKey, readJson, summary, saveRecord, readRecord, withBackupLock, getBackupSettings, listBackupArchives } from "./backup/archive-store";
import { clearInvalidBackdrops, collectSources, parseArchiveManifest } from "./backup/archive-assets";
import { detectImage } from "./backup/asset-integrity";
import { scheduledSnapshot, sealSnapshot, type ArchiveSnapshot } from "./backup/scheduled-snapshot";

/** Public archive API. Snapshot capture, restore and scheduled work keep the same lease and progress rules. */
export { type ArchiveKind, type ArchiveSummary, type BackupSettings, type BackupAsset, type ArchiveManifest, type BackupEnv, backupUser, backupSha256, withBackupLock, getBackupSettings, getLastScheduledBackupError, configureBackup, listBackupArchives } from "./backup/archive-store";
export { parseArchiveManifest, startArchiveUpload, readLimitedBody, uploadArchiveAsset, finishArchiveUpload } from "./backup/archive-assets";
export { prepareNetdiskZip, readNetdiskZipBlock, downloadBackupArchive } from "./backup/archive-downloads";

type RestoreProgress = { _etag?: string; archiveId: string; preRestoreBackupId: string; fingerprint: string; processed: number; urls: Record<string, string>; backgroundVersion?: number; restored?: SiteBackup["counts"]; status: "preparing" | "committing" | "complete" };

export async function createBackupArchive(env: BackupEnv, user: string, kind: ArchiveKind = "manual", id?: string, previousId?: string): Promise<ArchiveSummary> {
  const archiveId = id ?? Date.now() + "-" + crypto.randomUUID();
  const existing = await readJson<ArchiveRecord>(env.BUCKET, await recordKey(user, archiveId));
  if (existing) return summary(existing);
  const snapshot = kind === "scheduled" ? await scheduledSnapshot(env, user, previousId) : { data: await exportSiteBackup(env.DB, user) };
  return captureArchive(env, user, kind, archiveId, snapshot);
}

async function captureArchive(env: BackupEnv, user: string, kind: ArchiveKind, archiveId: string, { data, versions }: ArchiveSnapshot, restoreArchiveId?: string) {
  const sources = await collectSources(data, user);
  const coverHashes = await backupCoverHashes(env.DB, user, data);
  const createdAt = new Date().toISOString();
  const record: ArchiveRecord = { id: archiveId, kind, createdAt, status: sources.length ? "pending" : "complete", counts: data.counts,
    restoreArchiveId,
    assetCount: 0, assetBytes: 0, downloadParts: 1, processedAssets: 0, totalAssets: sources.length, sources,
    manifest: { format: "yuexiaji-archive", version: 1, createdAt, data, dataSha256: await siteBackupFingerprint(data), ...(coverHashes.length ? { coverHashes } : {}), assets: [] } };
  if (versions) record.snapshotStamp = await sealSnapshot(user, archiveId, record.manifest.dataSha256, versions);
  await saveRecord(env.BUCKET, user, record); return summary(record);
}

export async function readContinuableArchive(env: BackupEnv, user: string, id: string) {
  const record = await readRecord(env.BUCKET, user, id);
  if (record.kind === "uploaded" && record.status !== "complete") throw new SiteBackupError("请重新选择离线备份包以继续上传");
  return record;
}

export async function advanceBackupArchive(env: BackupEnv, user: string, id: string, limit = 8): Promise<ArchiveSummary> {
  const record = await readContinuableArchive(env, user, id);
  if (record.status === "complete") return summary(record);
  record.status = "pending"; delete record.error;
  try {
    for (let i = 0; i < limit && record.processedAssets < record.sources.length; i++) {
      await env.assertBackupLease?.();
      const source = record.sources[record.processedAssets];
      let key = source.key; let head = await env.BUCKET.head(key);
      if (!head && source.fallbackKey) { key = source.fallbackKey; head = await env.BUCKET.head(key); }
      if (!head) throw new SiteBackupError("图片原文件缺失，备份尚未完成：" + source.urls[0]);
      if (head.size > MAX_ASSET_BYTES) throw new SiteBackupError("单张图片超过 8 MiB，无法完成备份");
      const cacheKey = await root(user) + "cache/" + await backupSha256(key) + ".json";
      const cached = await readJson<{ etag: string; uploaded: string; sha256: string; contentType: string; crc32: number }>(env.BUCKET, cacheKey);
      let sha256 = cached?.etag === head.etag && cached.uploaded === head.uploaded.toISOString() ? cached.sha256 : "";
      let contentType = cached?.contentType || "";
      let crc32 = cached?.crc32;
      if (!sha256 || crc32 === undefined || !await env.BUCKET.head(await blobKey(user, sha256))) {
        const object = await env.BUCKET.get(key, { onlyIf: { etagMatches: head.etag } });
        if (!object?.body) throw new SiteBackupError("图片在备份过程中发生变化，请重试");
        const bytes = await object.arrayBuffer();
        contentType = detectImage(new Uint8Array(bytes)) || "";
        if (!contentType || bytes.byteLength !== head.size) throw new SiteBackupError("图片格式或长度不正确，备份已停止");
        sha256 = await backupSha256(bytes);
        crc32 = nativeCrc32(new Uint8Array(bytes));
        await env.BUCKET.put(await blobKey(user, sha256), bytes, { httpMetadata: { contentType }, sha256, customMetadata: { crc32: String(crc32) } });
        await env.BUCKET.put(cacheKey, JSON.stringify({ etag: head.etag, uploaded: head.uploaded.toISOString(), sha256, contentType, crc32 }), { httpMetadata: JSON_HEADERS });
      }
      record.manifest.assets.push({ kind: source.kind, ...(source.purpose ? { purpose: source.purpose } : {}), urls: source.urls, sha256, size: head.size, contentType, crc32: crc32! });
      record.processedAssets++; record.assetCount++; record.assetBytes += head.size;
    }
    if (record.processedAssets === record.totalAssets) record.status = "complete";
    record.failureCount = 0;
  } catch (error) { record.status = "failed"; record.failureCount = (record.failureCount || 0) + 1; record.error = error instanceof Error ? error.message : "备份失败"; }
  await env.assertBackupLease?.();
  await saveRecord(env.BUCKET, user, record); return summary(record);
}

async function readRestoreCheckpoint(env: BackupEnv, user: string, id: string, fingerprint: string, preRestoreBackupId: string) {
  const safety = await readRecord(env.BUCKET, user, preRestoreBackupId);
  const progressKey = await root(user) + "restores/" + preRestoreBackupId + ".json";
  const progress = await readJson<RestoreProgress>(env.BUCKET, progressKey);
  // Older safety copies have no source ID. Only an existing matching progress
  // record can establish their source, never a matching live fingerprint alone.
  if (safety.id !== preRestoreBackupId || safety.kind !== "before-restore" || safety.manifest.dataSha256 !== fingerprint
    || (safety.restoreArchiveId ?? progress?.archiveId) !== id
    || (progress && (progress.archiveId !== id || progress.fingerprint !== fingerprint || progress.preRestoreBackupId !== preRestoreBackupId))) {
    throw new SiteBackupError("恢复前备份尚未完成或不属于本次操作", "backup_conflict", 409);
  }
  return { safety, preRestoreBackupId, progressKey, progress };
}

export async function previewArchiveRestore(env: BackupEnv, user: string, id: string, resumeId?: string) {
  const record = await readRecord(env.BUCKET, user, id);
  if (record.status !== "complete") throw new SiteBackupError("备份尚未完成，不能恢复");
  const warnings: string[] = [];
  await parseArchiveManifest(record.manifest, user, warnings);
  const current = await exportSiteBackup(env.DB, user);
  const expectedFingerprint = await siteBackupFingerprint(current);
  if (resumeId) await readRestoreCheckpoint(env, user, id, expectedFingerprint, resumeId);
  return { warnings, preview: { current: current.counts, incoming: record.manifest.data.counts }, expectedFingerprint };
}
export function rewriteRestoredBackupUrls(data: SiteBackup, urls: Record<string, string>, backgroundVersion?: number, previous?: SiteBackup): SiteBackup {
  function visit(value: unknown): unknown {
    if (typeof value === "string") {
      if (Object.hasOwn(urls, value)) return urls[value];
      if (/^\s*[[{]/.test(value)) { try { const parsed = JSON.parse(value); const next = visit(parsed); const serialized = JSON.stringify(next); return JSON.stringify(parsed) === serialized ? value : serialized; } catch { return value; } }
      return value.split(/(\r\n|\r|\n)/).map((part) => {
        const trimmed = part.trim();
        if (!trimmed || !Object.hasOwn(urls, trimmed)) return part;
        const start = part.indexOf(trimmed);
        return part.slice(0, start) + urls[trimmed] + part.slice(start + trimmed.length);
      }).join("");
    }
    if (Array.isArray(value)) return value.map(visit);
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) =>
      [key, value === data.tables.user_state[0] && key === "tag_aliases_json" ? item : visit(item)]));
    return value;
  }
  const restored = visit(data) as SiteBackup;
  clearInvalidBackdrops(restored);
  if (backgroundVersion !== undefined) for (const row of restored.tables.user_state) row.background_version = backgroundVersion;
  return parseSiteBackup(restored, true, previous);
}
async function saveRestoreProgress(env: BackupEnv, key: string, progress: RestoreProgress) {
  await env.assertBackupLease?.();
  const stored = await env.BUCKET.put(key, JSON.stringify(progress), { httpMetadata: JSON_HEADERS, onlyIf: progress._etag ? { etagMatches: progress._etag } : { etagDoesNotMatch: "*" } });
  if (!stored) throw new SiteBackupError("恢复进度已由另一项操作更新，请刷新核对", "backup_conflict", 409);
  Object.defineProperty(progress, "_etag", { value: stored.etag, enumerable: false, writable: true });
}
export async function prepareArchiveRestore(env: BackupEnv, user: string, id: string, fingerprint: string, preRestoreBackupId?: string, continuing = false) {
  const record = await readRecord(env.BUCKET, user, id);
  if (record.status !== "complete" || !HASH.test(fingerprint)) throw new SiteBackupError("请先预览完整备份后再恢复");
  // A direct or resumed restore may have been previewed before migration 0035.
  // Reject duplicate links before creating a safety copy or writing any image.
  // A fresh proof may arrive without a preview, including on resume.
  // Only a scoped continuation can reuse the previous image preflight.
  if (continuing) validateSiteStorageLinks(record.manifest.data.tables);
  else await parseArchiveManifest(record.manifest, user);
  const current = await exportSiteBackup(env.DB, user);
  const currentHash = await siteBackupFingerprint(current);
  const checkpoint = preRestoreBackupId ? await readRestoreCheckpoint(env, user, id, fingerprint, preRestoreBackupId) : null;
  // A completed or committing operation may already have replaced the live data.
  if (currentHash !== fingerprint && !(checkpoint?.safety.status === "complete" &&
      (checkpoint.progress?.status === "complete" || checkpoint.progress?.status === "committing"))) {
    throw new SiteBackupError("预览后数据发生了变化，请重新预览", "backup_conflict", 409);
  }
  return { record, id, fingerprint, currentHash, current, checkpoint };
}

export async function restoreBackupArchive(env: BackupEnv, user: string, input: Awaited<ReturnType<typeof prepareArchiveRestore>>, startKey: string) {
  const { record, id, fingerprint, currentHash, checkpoint } = input;
  if (!checkpoint) {
    // The first acknowledgement can be lost. Under the lease, return the same
    // snapshot for this start without advancing the task or copying live data again.
    const safetyId = "before-" + await backupSha256(JSON.stringify([user, id, fingerprint, startKey]));
    const existing = await readJson<ArchiveRecord>(env.BUCKET, await recordKey(user, safetyId));
    if (existing && (existing.id !== safetyId || existing.kind !== "before-restore" ||
      existing.restoreArchiveId !== id || existing.manifest.dataSha256 !== fingerprint)) {
      throw new SiteBackupError("恢复前备份与本次操作不一致", "backup_conflict", 409);
    }
    const backup = existing ? summary(existing) : await captureArchive(env, user, "before-restore", safetyId, { data: input.current }, id);
    return { needsPreparation: true, backup, preRestoreBackupId: backup.id };
  }
  const { safety, preRestoreBackupId, progressKey } = checkpoint;
  if (safety.status !== "complete") {
    return { needsPreparation: true, backup: summary(safety), preRestoreBackupId };
  }
  let { progress } = checkpoint;
  if (progress?.status === "complete") return { preRestoreBackupId, restored: progress.restored ?? record.manifest.data.counts };
  if (progress?.status === "committing") {
    const applied = rewriteRestoredBackupUrls(record.manifest.data, progress.urls, progress.backgroundVersion, safety.manifest.data);
    applied.sequences = restoredSequences(applied, safety.manifest.data);
    if (await siteBackupFingerprint(applied) === currentHash) {
      progress.restored = applied.counts;
      progress.status = "complete"; await saveRestoreProgress(env, progressKey, progress).catch(() => null);
      return { preRestoreBackupId, restored: applied.counts };
    }
    throw new SiteBackupError("上次恢复没有返回确定结果，请先刷新并核对当前数据；不要重复覆盖", "backup_outcome_unknown", 503, false);
  }
  if (!progress) progress = { archiveId: id, preRestoreBackupId, fingerprint, processed: 0, urls: {}, status: "preparing" };
  const hash = await backupSha256(user);
  const assets = record.manifest.assets;
  for (let n = 0; n < 8 && progress.processed < assets.length; n++) {
    await env.assertBackupLease?.();
    const asset = assets[progress.processed];
    const object = await env.BUCKET.get(await blobKey(user, asset.sha256));
    if (!object || object.size !== asset.size) throw new SiteBackupError("备份图片缺失，已停止恢复；当前数据未改变");
    const bytes = await object.arrayBuffer();
    if (await backupSha256(bytes) !== asset.sha256 || detectImage(new Uint8Array(bytes)) !== asset.contentType) throw new SiteBackupError("备份图片校验失败，已停止恢复；当前数据未改变");
    let key: string | null = null; let url: string;
    // Equal bytes from distinct original objects must keep distinct gallery URLs.
    const identity = (await backupSha256(JSON.stringify([asset.kind, asset.purpose, [...asset.urls].sort()]))).slice(0, 16);
    const version = "backup-" + asset.sha256 + "-" + identity;
    if (asset.kind === "media") { key = "media-assets/" + hash + "/gallery/" + version; url = "/api/media-assets?v=" + version; }
    else if (asset.kind === "device") { key = "device-assets/" + encodeURIComponent(user) + "/" + asset.purpose + "/" + version; url = "/api/device-assets?purpose=" + asset.purpose + "&v=" + version; }
    else {
      const base = (asset.kind === "avatar" ? "avatars/" : "backgrounds/") + hash;
      const numericVersion = await putVersionedImage(env.BUCKET, base, bytes, asset.contentType, asset.sha256);
      url = "/api/" + asset.kind + "?v=" + numericVersion;
      if (asset.kind === "background") progress.backgroundVersion = numericVersion;
    }
    // Never overwrite a current image: prepare immutable files before the DB transaction.
    if (key) {
      const written = await env.BUCKET.put(key, bytes, { httpMetadata: { contentType: asset.contentType }, sha256: asset.sha256, onlyIf: { etagDoesNotMatch: "*" } });
      if (!written) {
        const previous = await env.BUCKET.get(key);
        if (!previous || await backupSha256(await previous.arrayBuffer()) !== asset.sha256) throw new SiteBackupError("图片恢复目标冲突，当前数据未改变");
      }
    }
    asset.urls.forEach((previous, index) => { progress!.urls[previous] = asset.urls.length > 1 ? url + "&ref=" + index : url; });
    progress.processed++;
  }
  await saveRestoreProgress(env, progressKey, progress);
  if (progress.processed < assets.length) return { needsMore: true, preRestoreBackupId, processedAssets: progress.processed, totalAssets: assets.length };
  const applied = rewriteRestoredBackupUrls(record.manifest.data, progress.urls, progress.backgroundVersion, safety.manifest.data);
  const originalHashes = record.manifest.coverHashes ?? await backupCoverHashes(env.DB, user, record.manifest.data);
  const restoredHashes = originalHashes.flatMap(({ image, sourceHash }) => progress.urls[image] ? [{ image: progress.urls[image], sourceHash }] : []);
  progress.status = "committing"; await saveRestoreProgress(env, progressKey, progress);
  try { await env.assertBackupLease?.(); await restoreSiteBackup(env.DB, user, applied, safety.manifest.data, restoredHashes); }
  catch (error) {
    if (error instanceof SiteBackupError && error.rolledBack) { progress.status = "preparing"; await saveRestoreProgress(env, progressKey, progress).catch(() => null); }
    throw error;
  }
  // Restoring an old archive without settings may still create one row to
  // preserve account aliases. Replays must report the same applied counts.
  progress.restored = applied.counts;
  progress.status = "complete";
  // A lost R2 acknowledgement must not turn an already committed restore into a reported rollback.
  await saveRestoreProgress(env, progressKey, progress).catch(() => null);
  return { preRestoreBackupId, restored: applied.counts };
}

async function pruneArchives(env: BackupEnv, user: string, retentionDays: number) {
  const records = await listBackupArchives(env.BUCKET, user);
  const cutoff = Date.now() - retentionDays * 86400000;
  const newest = records.find((item) => item.status === "complete")?.id;
  const kept: ArchiveSummary[] = [];
  for (const item of records) {
    await env.assertBackupLease?.();
    if (item.id !== newest && Date.parse(item.createdAt) < cutoff) {
      await env.BUCKET.delete(await recordKey(user, item.id));
      await env.BUCKET.delete(await root(user) + "restores/" + item.id + ".json");
    } else kept.push(item);
  }
  const referenced = new Set<string>();
  for (const item of kept) for (const asset of (await readRecord(env.BUCKET, user, item.id)).manifest.assets) referenced.add(asset.sha256);
  let cursor: string | undefined; let deleted = 0;
  do {
    const list = await env.BUCKET.list({ prefix: await root(user) + "blobs/", cursor, limit: 1000 });
    const candidates = list.objects.filter((object) => object.uploaded.getTime() < cutoff && !referenced.has(object.key.split("/").pop() || ""));
    await env.assertBackupLease?.();
    if (candidates.length) { await env.BUCKET.delete(candidates.map((item) => item.key)); deleted += candidates.length; }
    cursor = list.truncated ? list.cursor : undefined;
  } while (cursor && deleted < 1000);
}
/** Cron wakes every five minutes to resume bounded batches; only one new snapshot is made each day. */
export async function runScheduledBackup(env: BackupEnv, now = new Date()) {
  const user = backupUser(env);
  if (["0", "false", "off"].includes(String(env.BACKUP_COMPONENT_ENABLED).toLowerCase())) return;
  await withBackupLock(env.BUCKET, user, async (assertBackupLease) => {
    env = { ...env, assertBackupLease };
    const errorKey = await root(user) + "last-error.json";
    const lastError = await readJson<{ _etag?: string; error: string | null }>(env.BUCKET, errorKey);
    const reportError = async (error: string | null) => {
      if (error === (lastError?.error ?? null)) return;
      try {
        await assertBackupLease();
        await env.BUCKET.put(errorKey, JSON.stringify({ checkedAt: now.toISOString(), error }), {
          httpMetadata: JSON_HEADERS,
          onlyIf: lastError?._etag ? { etagMatches: lastError._etag } : { etagDoesNotMatch: "*" },
        });
      } catch { /* Error reporting must preserve the actual backup outcome. */ }
    };
    try {
      await runScheduledBackupWithLease(env, user, now);
      await reportError(null);
    } catch (error) {
      // Snapshot validation can fail before a history record exists.
      await reportError(error instanceof Error ? error.message.slice(0, 1000) : "自动备份失败");
      throw error;
    }
  });
}
async function runScheduledBackupWithLease(env: BackupEnv, user: string, now: Date) {
  const settings = await getBackupSettings(env.BUCKET, user);
  const records = await listBackupArchives(env.BUCKET, user);
  let pending = records.find((item) => item.status === "pending" && item.kind !== "uploaded");
  const chinaTime = new Date(now.getTime() + 8 * 3600000);
  const date = chinaTime.toISOString().slice(0, 10);
  const id = "daily-" + date;
  if (!pending && settings.enabled) {
    const failed = records.find((item) => item.id === id && item.status === "failed");
    if (failed && ((await readRecord(env.BUCKET, user, failed.id)).failureCount || 0) < 3) pending = failed;
  }
  // Bootstrap a first real backup without waiting until the next day.
  if (settings.enabled && !pending && !records.some((item) => item.id === id) && (chinaTime.getUTCHours() >= 4 || !records.some((item) => item.kind === "scheduled"))) {
    const previous = records.find(item => item.kind === "scheduled" && item.status === "complete");
    pending = await createBackupArchive(env, user, "scheduled", id, previous?.id);
  }
  if (pending && pending.status !== "complete") {
    const result = await advanceBackupArchive(env, user, pending.id, 60);
    if (result.status === "failed") throw new Error(result.error || "自动备份失败");
    if (result.status !== "complete") return;
    pending = result;
  }
  if (pending?.status === "complete" || records.some((item) => item.id === id && item.status === "complete")) {
    const maintenanceKey = await root(user) + "maintenance.json";
    const maintenance = await readJson<{ lastPrunedDay: string }>(env.BUCKET, maintenanceKey);
    if (maintenance?.lastPrunedDay !== date) {
      await pruneArchives(env, user, settings.retentionDays);
      await env.BUCKET.put(maintenanceKey, JSON.stringify({ lastPrunedDay: date }), { httpMetadata: JSON_HEADERS });
    }
  }
}
