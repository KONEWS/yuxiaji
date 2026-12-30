import { captureDeletion } from "./deletion-snapshot";
import { and, asc, between, desc, eq, getTableColumns, sql } from "drizzle-orm";
import { requestedMediaIds } from "./media-id-query";
import { getDb } from "../../db";
import { mediaStorageLinks, userSubjects } from "../../db/schema";
import {
  MEDIA_STORAGE_LINK_LIMITS,
  MediaStorageLinkValidationError,
  presentMediaStorageLink,
  sanitizeMediaStorageLink,
  type MediaStorageLinkInput,
  type PresentedMediaStorageLink,
} from "./media-storage-links";
import { groupStorageLinkRows, normalizeStorageMediaIds, queryStorageLinkBatches } from "./media-storage-link-batches";
import { storageConflictMessages, storageConstraintConflict, storageIdentity, storageIdentityConflict, type StorageConflictCode, type StorageIdentity } from "./storage-link-conflicts";

type Database = ReturnType<typeof getDb>;

export class MediaStorageLinkStoreError extends Error {
  constructor(message: string, readonly status = 400, readonly code?: StorageConflictCode) {
    super(message);
    this.name = "MediaStorageLinkStoreError";
  }
}

function normalizeStoreError(error: unknown): never {
  if (error instanceof MediaStorageLinkStoreError) throw error;
  if (error instanceof MediaStorageLinkValidationError) throw new MediaStorageLinkStoreError(error.message, error.status);
  throw error;
}

function staleLink() {
  return new MediaStorageLinkStoreError("存储关联已变化，请重新读取并核对后再保存", 409);
}

function ensureDistinctLink(links: (StorageIdentity & { id: number })[], input: StorageIdentity, excludeId?: number) {
  for (const link of links) {
    if (link.id === excludeId) continue;
    const code = storageIdentityConflict(link, input);
    if (code) throw new MediaStorageLinkStoreError(storageConflictMessages[code], 409, code);
  }
}

function normalizeDatabaseError(error: unknown): never {
  const message = error instanceof Error ? error.message + " " + String(error.cause ?? "") : String(error || "");
  if (/malformed JSON/i.test(message)) throw staleLink();
  if (message.includes("media storage link limit exceeded")) {
    throw new MediaStorageLinkStoreError(`每条媒体最多保存 ${MEDIA_STORAGE_LINK_LIMITS.maxPerMedia} 个存储链接`);
  }
  const code = storageConstraintConflict(message);
  if (code) throw new MediaStorageLinkStoreError(storageConflictMessages[code], 409, code);
  throw error;
}

function mediaScope(userKey: string, mediaId: number) {
  return and(eq(userSubjects.id, mediaId), eq(userSubjects.userKey, userKey));
}

function linkScope(userKey: string, mediaId: number, id: number) {
  return and(
    eq(mediaStorageLinks.id, id),
    eq(mediaStorageLinks.userKey, userKey),
    eq(mediaStorageLinks.mediaId, mediaId),
  );
}

async function requireOwnedMedia(db: Database, userKey: string, mediaId: number) {
  const [media] = await db.select({ id: userSubjects.id }).from(userSubjects).where(mediaScope(userKey, mediaId)).limit(1);
  if (!media) throw new MediaStorageLinkStoreError("媒体记录不存在或无权访问", 404);
}

async function rawLinks(db: Database, userKey: string, mediaId: number) {
  return db.select().from(mediaStorageLinks).where(and(
    eq(mediaStorageLinks.userKey, userKey),
    eq(mediaStorageLinks.mediaId, mediaId),
  )).orderBy(desc(mediaStorageLinks.isPrimary), asc(mediaStorageLinks.id));
}

// A primary-link change can affect more than the target. Check every
// sibling before any demotion or promotion, in the same D1 transaction.
function ensureCurrentLinks(db: Database, user: string, mediaId: number, rows: Awaited<ReturnType<typeof rawLinks>>) {
  const versions = JSON.stringify(Object.fromEntries(rows.map(row => [row.id, row.updatedAt.getTime()])));
  return db.select({ checked: sql`CASE WHEN count(*)=${rows.length}
      AND count(*) FILTER (WHERE json_extract(${versions}, '$."' || ${mediaStorageLinks.id} || '"') IS NOT ${mediaStorageLinks.updatedAt})=0
      THEN 1 ELSE json('storage_conflict') END` })
    .from(mediaStorageLinks).where(and(eq(mediaStorageLinks.userKey, user), eq(mediaStorageLinks.mediaId, mediaId)));
}

export async function listMediaStorageLinks(db: Database, userKey: string, mediaId: number) {
  await requireOwnedMedia(db, userKey, mediaId);
  return (await rawLinks(db, userKey, mediaId)).map(presentMediaStorageLink);
}

export function verifiedArchiveInput(body: Record<string, unknown>) {
  if (body.state !== "verified" || typeof body.operationKey !== "string" || !body.operationKey.trim()
    || typeof body.manifestSha256 !== "string" || !body.manifestSha256.trim()) return null;
  return sanitizeMediaStorageLink(body);
}

export function matchVerifiedArchive(links: PresentedMediaStorageLink[], input: MediaStorageLinkInput, body: Record<string, unknown>) {
  const identity = storageIdentity(input);
  const matches = links.filter((link) => storageIdentityConflict(link, identity) === "storage_archive_key_conflict");
  if (!matches.length) return null;
  const [link] = matches;
  const stored = storageIdentity(link);
  const fields = ["objectCount", "totalBytes", "verifiedAt", "label", "note"] as const;
  if (matches.length !== 1 || link.state !== "verified" || link.manifestSha256.toLowerCase() !== input.manifestSha256.toLowerCase()
    || (Object.hasOwn(body, "path") && stored.path !== identity.path)
    || (Object.hasOwn(body, "url") && stored.url !== identity.url)
    || fields.some((field) => Object.hasOwn(body, field) && link[field] !== input[field])
    || (input.isPrimary && !link.isPrimary)) {
    throw new MediaStorageLinkStoreError("归档操作键对应的存储关联或清单不一致，请读取原关联核对", 409, "storage_archive_key_conflict");
  }
  return link;
}

/** The insert and its existence check share one D1 transaction across Agent requests. */
export async function registerVerifiedArchive(db: Database, userKey: string, mediaId: number, input: MediaStorageLinkInput, body: Record<string, unknown>) {
  let storageLinks = await listMediaStorageLinks(db, userKey, mediaId);
  const existing = matchVerifiedArchive(storageLinks, input, body);
  if (existing) return { storageLink: existing, storageLinks, created: false };
  ensureDistinctLink(storageLinks, input);

  const d1 = db.$client;
  const now = Date.now();
  const scope = "user_key=? AND media_id=?";
  const owner = "EXISTS (SELECT 1 FROM user_subjects WHERE user_key=? AND id=?)";
  const missing = `NOT EXISTS (SELECT 1 FROM media_storage_links WHERE ${scope} AND provider=? AND operation_key=?)`;
  const identity = [userKey, mediaId, input.provider, input.operationKey] as const;
  const insert = d1.prepare(`
    INSERT INTO media_storage_links
      (user_key, media_id, provider, label, url, path, is_primary, note, state, operation_key,
       object_count, total_bytes, manifest_sha256, verified_at, created_at, updated_at)
    SELECT ?,?,?,?,?,?, (? OR NOT EXISTS (SELECT 1 FROM media_storage_links WHERE ${scope})),
      ?,?,?,?,?,?,?,?,?
    WHERE ${owner} AND ${missing}
    RETURNING id
  `).bind(userKey, mediaId, input.provider, input.label, input.url, input.path, Number(input.isPrimary), userKey, mediaId,
    input.note, input.state, input.operationKey, input.objectCount, input.totalBytes, input.manifestSha256,
    input.verifiedAt, now, now, userKey, mediaId, ...identity);
  const statements = input.isPrimary
    ? [d1.prepare(`UPDATE media_storage_links SET is_primary=0, updated_at=max(updated_at+1, ?) WHERE ${scope} AND is_primary=1 AND ${owner} AND ${missing}`)
      .bind(now, userKey, mediaId, userKey, mediaId, ...identity), insert]
    : [insert];
  let id: number | undefined;
  try {
    id = (await d1.batch<{ id: number }>(statements)).at(-1)?.results[0]?.id;
  } catch (error) {
    normalizeDatabaseError(error);
  }
  storageLinks = await listMediaStorageLinks(db, userKey, mediaId);
  const storageLink = matchVerifiedArchive(storageLinks, input, body);
  if (!storageLink || (id !== undefined && storageLink.id !== id)) {
    throw new MediaStorageLinkStoreError("归档登记后无法确认关联，请读取原关联核对", 409);
  }
  return { storageLink, storageLinks, created: id !== undefined };
}

export async function mediaStorageLinksByMediaIds(db: Database, userKey: string, mediaIds: number[]) {
  const ids = normalizeStorageMediaIds(mediaIds).sort((a, b) => a - b);
  if (!ids.length) return new Map<number, PresentedMediaStorageLink[]>();
  const owner = eq(mediaStorageLinks.userKey, userKey);
  const rows = await queryStorageLinkBatches(ids, batchIds => {
    const first = batchIds[0], last = batchIds[batchIds.length - 1];
    if (first === last) return db.select().from(mediaStorageLinks).where(and(owner, eq(mediaStorageLinks.mediaId, first)));
    // A dense batch can use one range of the (user_key, media_id) index.
    // Never broaden a sparse filter to include media the caller did not ask for.
    if (Number.isSafeInteger(last) && last - first === batchIds.length - 1) {
      return db.select().from(mediaStorageLinks).where(and(owner, between(mediaStorageLinks.mediaId, first, last)));
    }
    return db.select(getTableColumns(mediaStorageLinks)).from(requestedMediaIds(batchIds)).crossJoin(mediaStorageLinks)
      .where(and(owner, eq(mediaStorageLinks.mediaId, sql`requested.column1`)));
  });
  return groupStorageLinkRows(rows, presentMediaStorageLink);
}

export async function createMediaStorageLink(db: Database, userKey: string, mediaId: number, value: unknown) {
  await requireOwnedMedia(db, userKey, mediaId);
  const existing = await rawLinks(db, userKey, mediaId);
  let input: MediaStorageLinkInput;
  try {
    input = sanitizeMediaStorageLink(value);
  } catch (error) {
    normalizeStoreError(error);
  }
  ensureDistinctLink(existing, input);
  if (existing.length >= MEDIA_STORAGE_LINK_LIMITS.maxPerMedia) {
    throw new MediaStorageLinkStoreError(`每条媒体最多保存 ${MEDIA_STORAGE_LINK_LIMITS.maxPerMedia} 个存储链接`);
  }
  const isPrimary = input.isPrimary || existing.length === 0;
  const now = new Date();
  const createValues = {
    ...input,
    verifiedAt: input.verifiedAt === null ? null : new Date(input.verifiedAt),
    userKey,
    mediaId,
    isPrimary,
    createdAt: now,
    updatedAt: now,
  };
  if (!isPrimary) {
    let created: typeof mediaStorageLinks.$inferSelect | undefined;
    try {
      [created] = await db.insert(mediaStorageLinks).values(createValues).returning();
    } catch (error) {
      normalizeDatabaseError(error);
    }
    if (!created) throw new MediaStorageLinkStoreError("添加存储链接失败", 500);
    return presentMediaStorageLink(created);
  }
  let created: typeof mediaStorageLinks.$inferSelect | undefined;
  try {
    const [, createdRows] = await db.batch([
      db.update(mediaStorageLinks).set({ isPrimary: false, updatedAt: sql`max(${mediaStorageLinks.updatedAt}+1, ${now.getTime()})` }).where(and(
        eq(mediaStorageLinks.userKey, userKey),
        eq(mediaStorageLinks.mediaId, mediaId),
      )),
      db.insert(mediaStorageLinks).values(createValues).returning(),
    ] as const);
    [created] = createdRows;
  } catch (error) {
    normalizeDatabaseError(error);
  }
  if (!created) throw new MediaStorageLinkStoreError("添加存储链接失败", 500);
  return presentMediaStorageLink(created);
}

export async function updateMediaStorageLink(db: Database, userKey: string, mediaId: number, id: number, value: Record<string, unknown>) {
  await requireOwnedMedia(db, userKey, mediaId);
  const links = await rawLinks(db, userKey, mediaId);
  const existing = links.find((row) => row.id === id);
  if (!existing) throw new MediaStorageLinkStoreError("存储链接不存在或无权修改", 404);
  if (value.expectedUpdatedAt !== existing.updatedAt.getTime()) throw staleLink();
  const fallback: MediaStorageLinkInput = {
    provider: existing.provider,
    label: existing.label,
    url: existing.url,
    path: existing.path,
    isPrimary: Boolean(existing.isPrimary),
    note: existing.note,
    state: existing.state as MediaStorageLinkInput["state"],
    operationKey: existing.operationKey,
    objectCount: existing.objectCount,
    totalBytes: existing.totalBytes,
    manifestSha256: existing.manifestSha256,
    verifiedAt: existing.verifiedAt?.getTime() ?? null,
  };
  let input: MediaStorageLinkInput;
  try {
    input = sanitizeMediaStorageLink(value, fallback);
  } catch (error) {
    normalizeStoreError(error);
  }
  ensureDistinctLink(links, input, id);
  const replacement = links.find((row) => row.id !== id);
  const now = new Date(Math.max(Date.now(), ...links.map(link => link.updatedAt.getTime() + 1)));
  const next = {
    ...input, verifiedAt: input.verifiedAt === null ? null : new Date(input.verifiedAt),
    isPrimary: input.isPrimary || !replacement, updatedAt: now,
  };
  const guard = ensureCurrentLinks(db, userKey, mediaId, links);
  const update = db.update(mediaStorageLinks).set(next).where(linkScope(userKey, mediaId, id)).returning();
  try {
    let rows: (typeof mediaStorageLinks.$inferSelect)[];
    if (next.isPrimary && !existing.isPrimary) {
      const demote = db.update(mediaStorageLinks).set({ isPrimary: false, updatedAt: now }).where(and(
        eq(mediaStorageLinks.userKey, userKey), eq(mediaStorageLinks.mediaId, mediaId), eq(mediaStorageLinks.isPrimary, true),
      ));
      [, , rows] = await db.batch([guard, demote, update] as const);
    } else if (!next.isPrimary && existing.isPrimary && replacement) {
      const promote = db.update(mediaStorageLinks).set({ isPrimary: true, updatedAt: now })
        .where(linkScope(userKey, mediaId, replacement.id));
      [, rows] = await db.batch([guard, update, promote] as const);
    } else {
      [, rows] = await db.batch([guard, update] as const);
    }
    if (!rows[0]) throw staleLink();
    return presentMediaStorageLink(rows[0]);
  } catch (error) {
    normalizeDatabaseError(error);
  }
}

export async function deleteMediaStorageLink(db: Database, userKey: string, mediaId: number, id: number, operation?: number) {
  await requireOwnedMedia(db, userKey, mediaId);
  const links = await rawLinks(db, userKey, mediaId);
  const existing = links.find((row) => row.id === id);
  if (!existing) throw new MediaStorageLinkStoreError("存储链接不存在或无权删除", 404);
  const replacement = links.find((row) => row.id !== id);
  const remove = db.delete(mediaStorageLinks).where(linkScope(userKey, mediaId, id)).returning({ id: mediaStorageLinks.id });
  const promoted = existing.isPrimary && replacement
    ? { id: replacement.id, at: new Date(Math.max(Date.now(), replacement.updatedAt.getTime() + 1)) } : undefined;
  const promote = promoted
    ? [db.update(mediaStorageLinks).set({ isPrimary: true, updatedAt: promoted.at }).where(linkScope(userKey, mediaId, promoted.id))]
    : [];
  try {
    const [, , deletedRows] = await db.batch([
      ensureCurrentLinks(db, userKey, mediaId, links),
      captureDeletion(db, operation, userKey, id, "storage", mediaId, promoted),
      remove, ...promote,
    ] as const);
    if (!deletedRows.length) throw new MediaStorageLinkStoreError("存储链接不存在或无权删除", 404);
    return { id, mediaId };
  } catch (error) {
    normalizeDatabaseError(error);
  }
}
