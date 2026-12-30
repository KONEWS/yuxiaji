import type { CoverHash } from "../backup-cover-hashes";
import type { SnapshotStamp } from "./snapshot-versions";
import { SiteBackupError, type SiteBackup } from "../site-backup-data.ts";
import { backupSha256 } from "./asset-integrity.ts";
export { backupSha256 };

/** R2 keys, records, leases and retention settings shared by backup operations. */
export type ArchiveKind = "manual" | "scheduled" | "before-restore" | "uploaded";
export type ArchiveSummary = {
  id: string; createdAt: string; kind: ArchiveKind; status: "pending" | "complete" | "failed";
  counts: SiteBackup["counts"]; assetCount: number; assetBytes: number;
  processedAssets: number; totalAssets: number; downloadParts: number; error?: string;
};
export type BackupSettings = { enabled: boolean; retentionDays: number; scheduleLabel: string };
type AssetKind = "media" | "device" | "avatar" | "background";
export type BackupAsset = { kind: AssetKind; purpose?: "cover" | "receipt"; urls: string[]; sha256: string; size: number; contentType: string; crc32: number };
export type ArchiveManifest = { format: "yuexiaji-archive"; version: 1; createdAt: string; data: SiteBackup; dataSha256: string; coverHashes?: CoverHash[]; assets: BackupAsset[] };
export type AssetSource = { kind: AssetKind; purpose?: "cover" | "receipt"; urls: string[]; key: string; fallbackKey?: string };
export type ArchiveRecord = ArchiveSummary & {
  manifest: ArchiveManifest; sources: AssetSource[]; _etag?: string; failureCount?: number;
  // Private to the safety record. Never copied to a portable manifest.
  restoreArchiveId?: string;
  // Optional local reuse hint. Never included in summaries, ZIPs, or uploads.
  snapshotStamp?: SnapshotStamp;
};

export type BackupEnv = { DB: D1Database; BUCKET: R2Bucket; DEFAULT_USER_ID?: string; BACKUP_COMPONENT_ENABLED?: string; assertBackupLease?: () => Promise<void> };
export const MAX_MANIFEST_BYTES = 20 * 1024 * 1024;
export const MAX_ASSET_BYTES = 8 * 1024 * 1024;
export const MAX_ASSETS = 25000;
export const ZIP_PART_ASSETS = 400;
export const JSON_HEADERS = { contentType: "application/json; charset=utf-8" };
export const encoder = new TextEncoder();
const ID = /^[a-z0-9-]{10,90}$/;
export const HASH = /^[a-f0-9]{64}$/;
export const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const defaults: BackupSettings = { enabled: true, retentionDays: 14, scheduleLabel: "每天北京时间 04:00" };
export function backupUser(env: BackupEnv) { return env.DEFAULT_USER_ID?.trim() || "owner"; }
export async function root(user: string) { return "backups-v2/" + await backupSha256(user) + "/"; }
export async function recordKey(user: string, id: string) {
  if (!ID.test(id)) throw new SiteBackupError("备份编号无效");
  return await root(user) + "records/" + id + ".json";
}
export async function blobKey(user: string, hash: string) {
  if (!HASH.test(hash)) throw new SiteBackupError("图片校验值无效");
  return await root(user) + "blobs/" + hash;
}
export async function readJson<T>(bucket: R2Bucket, key: string): Promise<T | null> {
  const value = await bucket.get(key); if (!value) return null;
  const parsed = await value.json<T>();
  if (parsed && typeof parsed === "object") Object.defineProperty(parsed, "_etag", { value: value.etag, writable: true, enumerable: false });
  return parsed;
}
export function summary(record: ArchiveRecord): ArchiveSummary {
  const { id, createdAt, kind, status, counts, assetCount, assetBytes, processedAssets, totalAssets, error } = record;
  return { id, createdAt, kind, status, counts, assetCount, assetBytes, processedAssets, totalAssets, downloadParts: Math.max(1, Math.ceil(new Set(record.manifest.assets.map((asset) => asset.sha256)).size / ZIP_PART_ASSETS)), ...(error ? { error } : {}) };
}
export async function saveRecord(bucket: R2Bucket, user: string, record: ArchiveRecord) {
  let text = JSON.stringify(record);
  let bytes = encoder.encode(text).length;
  if (bytes > MAX_MANIFEST_BYTES && record.snapshotStamp) {
    delete record.snapshotStamp;
    text = JSON.stringify(record);
    bytes = encoder.encode(text).length;
  }
  if (bytes > MAX_MANIFEST_BYTES) throw new SiteBackupError("备份数据清单超过 20 MiB，请先精简过大的备注或图片清单");
  const saved = await bucket.put(await recordKey(user, record.id), text, { httpMetadata: JSON_HEADERS, customMetadata: { summary: JSON.stringify(summary(record)) }, onlyIf: record._etag ? { etagMatches: record._etag } : { etagDoesNotMatch: "*" } });
  if (!saved) throw new SiteBackupError("备份进度已由另一项操作更新，请刷新后继续", "backup_conflict", 409);
  Object.defineProperty(record, "_etag", { value: saved.etag, writable: true, enumerable: false });
}
export async function readRecord(bucket: R2Bucket, user: string, id: string) {
  const record = await readJson<ArchiveRecord>(bucket, await recordKey(user, id));
  if (!record) throw new SiteBackupError("找不到这份备份", "backup_not_found", 404);
  return record;
}
export async function withBackupLock<T>(bucket: R2Bucket, user: string, action: (assertLease: () => Promise<void>) => Promise<T>): Promise<T> {
  const key = await root(user) + "lock.json";
  const current = await bucket.get(key);
  const busy = () => new SiteBackupError("另一项备份操作正在进行，请稍后再试", "backup_busy", 409);
  if (current && (await current.json<{ expiresAt: number }>()).expiresAt > Date.now()) throw busy();
  let lease = await bucket.put(key, JSON.stringify({ expiresAt: Date.now() + 120000 }), {
    httpMetadata: JSON_HEADERS, onlyIf: current ? { etagMatches: current.etag } : { etagDoesNotMatch: "*" },
  });
  if (!lease) throw busy();
  let done = false; let lost = false; let renewing: Promise<void> | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const renew = () => {
    if (renewing) return renewing;
    renewing = (async () => {
      const next = await bucket.put(key, JSON.stringify({ expiresAt: Date.now() + 120000 }), { httpMetadata: JSON_HEADERS, onlyIf: { etagMatches: lease!.etag } });
      if (!next) { lost = true; throw busy(); } lease = next;
    })().catch((error) => { lost = true; throw error; }).finally(() => { renewing = null; });
    return renewing;
  };
  const heartbeat = async () => {
    if (done) return;
    try { await renew(); } catch { lost = true; }
    if (!done && !lost) timer = setTimeout(heartbeat, 30000);
  };
  timer = setTimeout(heartbeat, 30000);
  const assertLease = async () => { if (lost) throw busy(); await renew(); if (lost) throw busy(); };
  try { return await action(assertLease); }
  finally {
    done = true; if (timer) clearTimeout(timer); await Promise.resolve(renewing).catch(() => {});
    await bucket.put(key, '{"expiresAt":0}', { httpMetadata: JSON_HEADERS, onlyIf: { etagMatches: lease!.etag } }).catch(() => null);
  }
}
export async function getBackupSettings(bucket: R2Bucket, user: string): Promise<BackupSettings> {
  const value = await readJson<BackupSettings>(bucket, await root(user) + "settings.json");
  return { ...defaults, ...(value ? { enabled: value.enabled === true, retentionDays: [7, 14, 30].includes(value.retentionDays) ? value.retentionDays : 14 } : {}) };
}
export async function getLastScheduledBackupError(bucket: R2Bucket, user: string): Promise<string | null> {
  const value = await readJson<{ error: string | null }>(bucket, await root(user) + "last-error.json");
  return typeof value?.error === "string" ? value.error : null;
}
export function parseBackupSettings(enabled: unknown, retentionDays: unknown): BackupSettings {
  const days = typeof retentionDays === "number" || typeof retentionDays === "string" ? Number(retentionDays) : NaN;
  if (typeof enabled !== "boolean" || ![7, 14, 30].includes(days)) throw new SiteBackupError("备份开关或保留天数无效");
  return { ...defaults, enabled, retentionDays: days };
}
export async function configureBackup(bucket: R2Bucket, user: string, settings: BackupSettings) {
  await bucket.put(await root(user) + "settings.json", JSON.stringify(settings), { httpMetadata: JSON_HEADERS }); return settings;
}
export async function listBackupArchives(bucket: R2Bucket, user: string): Promise<ArchiveSummary[]> {
  let cursor: string | undefined; const records: ArchiveSummary[] = [];
  do {
    const list = await bucket.list({ prefix: await root(user) + "records/", cursor, limit: 1000, include: ["customMetadata"] });
    for (const object of list.objects) {
      if (object.customMetadata?.summary) records.push(JSON.parse(object.customMetadata.summary) as ArchiveSummary);
      else { const record = await readJson<ArchiveRecord>(bucket, object.key); if (record) records.push(summary(record)); }
    }
    cursor = list.truncated ? list.cursor : undefined;
  } while (cursor);
  return records.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
