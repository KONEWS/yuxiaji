import { Buffer } from "node:buffer";
import { crc32 as nativeCrc32 } from "node:zlib";
import { assetVersion } from "../asset-version.mjs";
import { parseCoverHashes } from "../backup-cover-hashes.ts";
import { parseSiteBackup, siteBackupFingerprint, SiteBackupError, type SiteBackup } from "../site-backup-data.ts";
import { detectImage } from "./asset-integrity.ts";
import {
  type BackupAsset, type ArchiveManifest, type AssetSource, type ArchiveRecord, type BackupEnv,
  MAX_MANIFEST_BYTES, MAX_ASSET_BYTES, MAX_ASSETS, encoder, HASH, IMAGE_TYPES, backupSha256,
  root, recordKey, blobKey, readJson, summary, saveRecord, readRecord,
} from "./archive-store.ts";

/** Resolve private image sources and verify an archive before accepting its uploaded assets. */
function resolveSource(value: string, user: string, hash: string): AssetSource | null {
  if (!value.startsWith("/api/")) return null;
  const url = new URL(value, "https://local.invalid"); const version = assetVersion(url.searchParams.get("v"));
  if (url.pathname === "/api/media-assets" && version) return { kind: "media", urls: [value], key: "media-assets/" + hash + "/gallery/" + version };
  if (url.pathname === "/api/device-assets" && version) {
    const purpose = url.searchParams.get("purpose") || "receipt";
    if (purpose === "cover" || purpose === "receipt") return { kind: "device", purpose, urls: [value], key: "device-assets/" + encodeURIComponent(user) + "/" + purpose + "/" + version };
  }
  if (url.pathname === "/api/avatar" || url.pathname === "/api/background") {
    const kind = url.pathname === "/api/avatar" ? "avatar" : "background";
    const base = (kind === "avatar" ? "avatars/" : "backgrounds/") + hash;
    return { kind, urls: [value], key: version ? base + "/" + version : base, ...(version && version.length <= 13 ? { fallbackKey: base } : {}) };
  }
  return null;
}
function parseMetadataForBackup(value: string): Record<string, unknown> {
  try { return JSON.parse(value) ?? {}; } catch { return {}; }
}
// highResCoverUrl stores a catalog lookup in user_subjects.image. Preserve
// that query verbatim even if the remote provider no longer returns a cover.
function isCatalogCover(value: string) {
  const query = /^\/api\/cover\?q=([^&#]+)$/.exec(value)?.[1];
  if (!query) return false;
  try { return !!decodeURIComponent(query.replace(/\+/g, " ")).trim(); } catch { return false; }
}
function invalidBackdrop(metadata: Record<string, unknown>) {
  return metadata.backdropImage != null && typeof metadata.backdropImage !== "string";
}

// Only modify the restore copy. The original manifest and its historical
// fingerprint must remain intact for validation, resuming and downloads.
export function clearInvalidBackdrops(data: SiteBackup) {
  for (const rows of [data.tables.user_subjects, data.tables.anime_airing_schedule]) {
    for (const row of rows) {
      const metadata = parseMetadataForBackup(String(row.metadata));
      if (invalidBackdrop(metadata)) {
        delete metadata.backdropImage;
        row.metadata = JSON.stringify(metadata);
      }
    }
  }
}

async function scanSources(data: SiteBackup, user: string, importing: boolean) {
  const required = new Set<string>();
  let invalidBackdrops = 0;
  const urls = new Set<string>();
  function visit(value: unknown, depth = 0) {
    if (depth > 35) return;
    if (typeof value === "string") {
      for (const line of value.split(/\r\n|\r|\n/)) if (line.trim().startsWith("/api/")) urls.add(line.trim());
      if (/^\s*[[{]/.test(value)) { try { visit(JSON.parse(value), depth + 1); } catch { /* Ordinary text. */ } }
    } else if (Array.isArray(value)) value.forEach((v) => visit(v, depth + 1));
    else if (value && typeof value === "object") Object.entries(value).forEach(([key, v]) => {
      // An alias that looks like a site URL is still just display text.
      if (value !== data.tables.user_state[0] || key !== "tag_aliases_json") visit(v, depth + 1);
    });
  }
  // A URL used both in free text and in an image slot remains mandatory.
  const hash = await backupSha256(user);
  for (const rows of Object.values(data.tables)) for (const row of rows) {
    const metadata = "metadata" in row && typeof row.metadata === "string" ? parseMetadataForBackup(row.metadata) : {};
    if (invalidBackdrop(metadata)) {
      if (!importing) throw new SiteBackupError("背景图片地址格式无效，请检查图片后重新备份");
      invalidBackdrops++;
    }
    for (const [field, value] of Object.entries({ ...row, backdropImage: metadata.backdropImage })) {
      if (!["image", "thumbnail", "cover_image", "receipt_image", "avatar_image", "backdropImage"].includes(field) || typeof value !== "string") continue;
      for (const part of value.split(/\r\n|\r|\n/)) {
        const url = part.trim();
        if (field === "image" && isCatalogCover(url)) continue;
        if (!url.startsWith("/api/")) continue;
        if (!resolveSource(url, user, hash)) throw new SiteBackupError("发现无法识别的站内图片地址，请检查图片后重新备份");
        required.add(url);
      }
    }
  }
  visit(data.tables);
  for (const row of data.tables.user_state) if (Number(row.background_version) > 0) required.add("/api/background?v=" + row.background_version);
  for (const url of required) urls.add(url);
  const sources = new Map<string, AssetSource>();
  for (const url of urls) {
    const source = resolveSource(url, user, hash); if (!source) continue;
    const previous = sources.get(source.key);
    if (previous) previous.urls.push(url); else sources.set(source.key, source);
  }
  if (sources.size > MAX_ASSETS) throw new SiteBackupError("本站图片数量超过单次备份上限");
  return { sources: [...sources.values()], required, invalidBackdrops };
}

export async function collectSources(data: SiteBackup, user: string) {
  return (await scanSources(data, user, false)).sources;
}

export async function parseArchiveManifest(value: unknown, user: string, warnings: string[] = []): Promise<ArchiveManifest> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new SiteBackupError("备份清单格式无效");
  const raw = value as Record<string, unknown>;
  if (raw.format !== "yuexiaji-archive" || raw.version !== 1 || typeof raw.createdAt !== "string" || !Number.isFinite(Date.parse(raw.createdAt))) throw new SiteBackupError("不支持的备份包格式或版本");
  if (Object.keys(raw).some((key) => !["format", "version", "createdAt", "data", "dataSha256", "assets", "coverHashes"].includes(key))) throw new SiteBackupError("备份清单包含未知字段");
  const data = parseSiteBackup(raw.data);
  if (raw.dataSha256 !== await siteBackupFingerprint(data)) throw new SiteBackupError("备份数据校验失败");
  if (!Array.isArray(raw.assets) || raw.assets.length > MAX_ASSETS) throw new SiteBackupError("备份图片清单无效");
  const { sources, required, invalidBackdrops } = await scanSources(data, user, true);
  const expectedUrls = new Map(sources.flatMap((source) => source.urls.map((url) => [url, source] as const)));
  const seen = new Set<string>(); const hashes = new Map<string, { size: number; contentType: string; crc32: number }>();
  const assets: BackupAsset[] = raw.assets.map((item: unknown) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new SiteBackupError("备份图片条目无效");
    const asset = item as BackupAsset;
    if (Object.keys(asset).some((key) => !["kind", "purpose", "urls", "sha256", "size", "contentType", "crc32"].includes(key)) ||
        typeof asset.sha256 !== "string" || !HASH.test(asset.sha256) ||
        !Number.isSafeInteger(asset.size) || asset.size < 1 || asset.size > MAX_ASSET_BYTES ||
        !Number.isInteger(asset.crc32) || asset.crc32 < 0 || asset.crc32 > 0xffffffff ||
        !IMAGE_TYPES.has(asset.contentType) || !Array.isArray(asset.urls) || !asset.urls.length) {
      throw new SiteBackupError("备份图片属性无效");
    }
    for (const url of asset.urls) {
      const source = expectedUrls.get(url);
      if (typeof url !== "string" || !source || seen.has(url) || source.kind !== asset.kind || source.purpose !== asset.purpose) throw new SiteBackupError("备份图片与收藏中的引用不一致");
      seen.add(url);
    }
    const duplicate = hashes.get(asset.sha256);
    if (duplicate && (duplicate.size !== asset.size || duplicate.contentType !== asset.contentType || duplicate.crc32 !== asset.crc32)) throw new SiteBackupError("同一图片的校验值与属性不一致");
    hashes.set(asset.sha256, asset);
    return { kind: asset.kind, ...(asset.purpose ? { purpose: asset.purpose } : {}), urls: [...asset.urls], sha256: asset.sha256, size: asset.size, contentType: asset.contentType, crc32: asset.crc32 };
  });
  for (const url of required) {
    if (!seen.has(url)) throw new SiteBackupError("备份包缺少本站图片，不能作为完整备份导入");
  }
  if (invalidBackdrops) warnings.push(`有 ${invalidBackdrops} 条背景图片地址格式无效，恢复时将按无图处理。`);
  const missing = expectedUrls.size - seen.size;
  if (missing) warnings.push(`备注等文本中有 ${missing} 个站内图片地址未随包保存。原文会保留，这些图片可能无法显示。`);
  const manifest: ArchiveManifest = { format: "yuexiaji-archive", version: 1, createdAt: raw.createdAt, data, dataSha256: raw.dataSha256 as string, ...(raw.coverHashes === undefined ? {} : { coverHashes: parseCoverHashes(raw.coverHashes, data) }), assets };
  if (encoder.encode(JSON.stringify(manifest)).length > MAX_MANIFEST_BYTES) throw new SiteBackupError("备份数据清单超过 20 MiB");
  return manifest;
}
type UploadRecord = ArchiveRecord & { uploadedHashes?: string[] };

function matchesBlob(asset: BackupAsset, object: R2ObjectMetadata | null) {
  if (object?.size !== asset.size || object.httpMetadata?.contentType !== asset.contentType ||
      object.customMetadata?.crc32 !== String(asset.crc32)) return false;
  const digest = object.checksums?.sha256;
  return !digest || Buffer.from(digest).toString("hex") === asset.sha256;
}

async function reusableUploadHashes(env: BackupEnv, user: string, assets: ReadonlyMap<string, BackupAsset>) {
  const found = new Set<string>();
  // A tiny import need not enumerate the user's entire backup history.
  if (assets.size <= 8) {
    for (const asset of assets.values()) {
      if (matchesBlob(asset, await env.BUCKET.head(await blobKey(user, asset.sha256)))) found.add(asset.sha256);
    }
    return found;
  }

  // Larger archives can contain 25,000 distinct blobs. Read metadata by page,
  // not one subrequest per hash. R2 may truncate a page before its limit.
  const prefix = await root(user) + "blobs/";
  const cursors = new Set<string>();
  let cursor: string | undefined;
  for (;;) {
    await env.assertBackupLease?.();
    const page = await env.BUCKET.list({ prefix, cursor, limit: 1000, include: ["httpMetadata", "customMetadata"] });
    for (const object of page.objects) {
      if (!object.key.startsWith(prefix)) continue;
      const asset = assets.get(object.key.slice(prefix.length));
      if (asset && matchesBlob(asset, object)) found.add(asset.sha256);
    }
    if (!page.truncated || found.size === assets.size) return found;
    if (!page.cursor || cursors.has(page.cursor)) {
      throw new SiteBackupError("无法完整核对备份图片，请稍后重新选择备份包", "backup_unavailable", 503);
    }
    cursor = page.cursor;
    cursors.add(cursor);
  }
}

export async function startArchiveUpload(env: BackupEnv, user: string, manifest: ArchiveManifest) {
  const id = "upload-" + await backupSha256(JSON.stringify(manifest));
  let record = await readJson<UploadRecord>(env.BUCKET, await recordKey(user, id));
  if (record && record.kind !== "uploaded") throw new SiteBackupError("该备份不接受图片上传");
  if (record?.status === "complete") return { id, backup: summary(record), missingAssets: [] };
  const assets = new Map(manifest.assets.map((asset) => [asset.sha256, asset]));
  if (!record) {
    record = { id, createdAt: new Date().toISOString(), kind: "uploaded", status: "pending", counts: manifest.data.counts,
      manifest, sources: [], downloadParts: 1, assetCount: assets.size, assetBytes: [...assets.values()].reduce((sum, asset) => sum + asset.size, 0), processedAssets: 0, totalAssets: assets.size };
  }
  // A previous run may only have checked the first 300 hashes, or stored
  // a blob before its progress write failed. Reconcile pending records too.
  const found = await reusableUploadHashes(env, user, assets);
  const hashes = [...assets.keys()];
  record.uploadedHashes = hashes.filter(hash => found.has(hash));
  record.processedAssets = record.uploadedHashes.length;
  await env.assertBackupLease?.();
  await saveRecord(env.BUCKET, user, record);
  return { id, backup: summary(record), missingAssets: hashes.filter(hash => !found.has(hash)) };
}
export async function readLimitedBody(request: Request, maximum: number): Promise<Uint8Array> {
  if (Number(request.headers.get("content-length") || 0) > maximum) throw new SiteBackupError("上传文件超过大小限制", "backup_too_large", 413);
  if (!request.body) throw new SiteBackupError("上传内容为空");
  const chunks: Uint8Array[] = []; const reader = request.body.getReader(); let size = 0;
  try {
    while (true) { const part = await reader.read(); if (part.done) break; size += part.value.length; if (size > maximum) throw new SiteBackupError("上传文件超过大小限制", "backup_too_large", 413); chunks.push(part.value); }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  const body = new Uint8Array(size); let offset = 0; for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.length; } return body;
}
export async function uploadArchiveAsset(env: BackupEnv, user: string, id: string, sha256: string, bytes: Uint8Array) {
  const record = await readRecord(env.BUCKET, user, id) as UploadRecord;
  if (record.kind !== "uploaded" || record.status === "complete") throw new SiteBackupError("该备份不接受图片上传");
  const asset = record.manifest.assets.find((item) => item.sha256 === sha256);
  if (!asset || bytes.length !== asset.size || await backupSha256(bytes) !== sha256 || detectImage(bytes) !== asset.contentType || nativeCrc32(bytes) !== asset.crc32) throw new SiteBackupError("上传图片的大小、格式或 SHA-256 校验失败");
  await env.BUCKET.put(await blobKey(user, sha256), bytes, { httpMetadata: { contentType: asset.contentType }, sha256, customMetadata: { crc32: String(asset.crc32) } });
  record.uploadedHashes = [...new Set([...(record.uploadedHashes || []), sha256])]; record.processedAssets = record.uploadedHashes.length;
  await saveRecord(env.BUCKET, user, record); return summary(record);
}
export async function finishArchiveUpload(env: BackupEnv, user: string, id: string) {
  const record = await readRecord(env.BUCKET, user, id) as UploadRecord;
  if (record.kind !== "uploaded") throw new SiteBackupError("不是离线导入的备份");
  if (record.processedAssets !== record.totalAssets) throw new SiteBackupError("还有图片尚未上传完成");
  if (record.status === "complete") return summary(record);
  record.status = "complete"; await saveRecord(env.BUCKET, user, record); return summary(record);
}
