import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "../../db";
import { userDevices, userSubjectImages, userSubjects } from "../../db/schema";
import { removeOwnedAsset, assetIdentity } from "./media-storage";
import { groupGalleryImageRows, normalizeGallerySubjectIds, queryGalleryImageBatches } from "./gallery-image-batches";
import { mediaSnapshotSelection, snapshotGalleryImages, writeMediaSnapshot, type MediaWriteQuery } from "./media-revisions";

export const MAX_GALLERY_IMAGES = 60;

export type GalleryImageInput = {
  id?: number;
  thumbnail: string;
  sourceUrl: string;
  imageHash: string;
  sortOrder: number;
  isCover: boolean;
  width: number | null;
  height: number | null;
  mime: string;
};

export type GalleryImageRow = typeof userSubjectImages.$inferSelect;
type Database = ReturnType<typeof getDb>;

function textValue(value: unknown, max: number) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function positiveDimension(value: unknown) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 100_000 ? parsed : null;
}

function imageMime(value: unknown) {
  const mime = textValue(value, 80).toLowerCase();
  return ["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"].includes(mime) ? mime : "";
}

export function sanitizeGalleryImages(value: unknown): GalleryImageInput[] | null {
  if (!Array.isArray(value)) return null;
  const unique = new Set<string>();
  const images: GalleryImageInput[] = [];
  for (const candidate of value.slice(0, MAX_GALLERY_IMAGES)) {
    if (!candidate || Array.isArray(candidate)) continue;
    const record = typeof candidate === "string" ? { thumbnail: candidate } : typeof candidate === "object" ? candidate as Record<string, unknown> : null;
    if (!record) continue;
    const thumbnail = textValue(record.thumbnail ?? record.url, 500);
    if (!thumbnail || unique.has(thumbnail)) continue;
    unique.add(thumbnail);
    const rawId = Number(record.id);
    images.push({
      ...(Number.isInteger(rawId) && rawId > 0 ? { id: rawId } : {}),
      thumbnail,
      sourceUrl: textValue(record.sourceUrl, 1000),
      imageHash: textValue(record.imageHash, 128),
      sortOrder: images.length,
      isCover: Boolean(record.isCover),
      width: positiveDimension(record.width),
      height: positiveDimension(record.height),
      mime: imageMime(record.mime ?? record.contentType),
    });
  }
  const requestedCover = images.findIndex((image) => image.isCover);
  const coverIndex = requestedCover >= 0 ? requestedCover : images.length ? 0 : -1;
  return images.map((image, index) => ({ ...image, sortOrder: index, isCover: index === coverIndex }));
}

export function presentGalleryImage(row: GalleryImageRow) {
  return {
    id: row.id,
    subjectId: row.subjectId,
    thumbnail: row.thumbnail,
    url: row.thumbnail,
    sourceUrl: row.sourceUrl || undefined,
    imageHash: row.imageHash || undefined,
    sortOrder: row.sortOrder,
    isCover: Boolean(row.isCover),
    width: row.width || undefined,
    height: row.height || undefined,
    mime: row.mime || undefined,
    createdAt: row.createdAt instanceof Date ? row.createdAt.getTime() : row.createdAt,
    updatedAt: row.updatedAt instanceof Date ? row.updatedAt.getTime() : row.updatedAt,
  };
}

/** Build a read-only compatibility image for a pre-migration cover. */
export function presentLegacyGalleryImage(subject: typeof userSubjects.$inferSelect) {
  if (!subject.thumbnail) return null;
  return {
    id: 0,
    subjectId: subject.id,
    thumbnail: subject.thumbnail,
    url: subject.thumbnail,
    sortOrder: 0,
    isCover: true,
    createdAt: subject.updatedAt instanceof Date ? subject.updatedAt.getTime() : subject.updatedAt,
    updatedAt: subject.updatedAt instanceof Date ? subject.updatedAt.getTime() : subject.updatedAt,
  };
}

export async function galleryImagesBySubjectIds(db: Database, userKey: string, subjectIds: number[]) {
  const ids = normalizeGallerySubjectIds(subjectIds);
  const grouped = new Map<number, GalleryImageRow[]>();
  if (!ids.length) return grouped;
  const rows = await queryGalleryImageBatches(ids, (batchIds) => db.select().from(userSubjectImages).where(and(
    eq(userSubjectImages.userKey, userKey),
    inArray(userSubjectImages.subjectId, batchIds),
  )).orderBy(asc(userSubjectImages.subjectId), asc(userSubjectImages.sortOrder), asc(userSubjectImages.id)));
  return groupGalleryImageRows(rows);
}

export async function galleryImagesForSubject(db: Database, userKey: string, subjectId: number) {
  return db.select().from(userSubjectImages).where(and(
    eq(userSubjectImages.userKey, userKey),
    eq(userSubjectImages.subjectId, subjectId),
  )).orderBy(asc(userSubjectImages.sortOrder), asc(userSubjectImages.id));
}

async function removeUnusedAssets(db: Database, userKey: string, candidates: string[]) {
  const remaining = new Map<string, string>();
  for (const url of candidates) {
    const key = assetIdentity(url);
    if (key) remaining.set(key, url);
  }
  if (!remaining.size) return;
  // A restored object may have several URLs differing by ref or query order.
  // Parse with the same rules as deletion. A failed check must retain the object.
  try {
    const referenceColumns = [
      [userSubjectImages, userSubjectImages.userKey, userSubjectImages.thumbnail],
      [userSubjects, userSubjects.userKey, userSubjects.thumbnail],
      [userSubjects, userSubjects.userKey, userSubjects.image],
      [userSubjects, userSubjects.userKey, sql<string>`json_extract(CASE WHEN json_valid(${userSubjects.metadata}) THEN ${userSubjects.metadata} ELSE '{}' END, '$.backdropImage')`],
      [userDevices, userDevices.userKey, userDevices.coverImage],
      [userDevices, userDevices.userKey, userDevices.receiptImage],
    ] as const;
    for (const [table, owner, image] of referenceColumns) {
      const refs = await db.select({ url: image }).from(table)
        .where(and(eq(owner, userKey), sql`trim(${image}) LIKE '/api/%'`));
      for (const { url } of refs) remaining.delete(assetIdentity(url) ?? "");
      if (!remaining.size) return;
    }
  } catch {
    return;
  }
  for (const url of remaining.values()) await removeOwnedAsset(url, userKey);
}

/** AUTOINCREMENT makes the new subject the highest id. D1 serializes the
 * entire batch, so no other subject can be inserted between these statements.
 * Separate child inserts stay below D1's per-statement parameter limit. */
export async function createWithGallery(db: Database, subject: typeof userSubjects.$inferInsert, value: unknown) {
  const images = subject.type === "visual"
    ? sanitizeGalleryImages(value === undefined ? (subject.thumbnail ? [subject.thumbnail] : []) : value)
    : [];
  if (!images) throw new Error("images 必须是数组");
  const thumbnail = subject.type === "visual" ? images.find(image => image.isCover)?.thumbnail ?? "" : subject.thumbnail;
  const insert = db.insert(userSubjects).values({ ...subject, thumbnail }).returning();
  const now = new Date();
  const children = images.map(image => db.insert(userSubjectImages).values({
    ...image, id: undefined, userKey: subject.userKey, subjectId: sql`(SELECT MAX(id) FROM user_subjects)`,
    createdAt: now, updatedAt: now,
  }));
  const [created] = await db.batch([insert, ...children]);
  if (!created[0]) throw new Error("写入媒体记录失败");
  return created[0];
}

async function gallerySnapshot(db: Database, userKey: string, id: number) {
  const [row] = await db.select(mediaSnapshotSelection).from(userSubjects).where(and(
    eq(userSubjects.userKey, userKey), eq(userSubjects.id, id), eq(userSubjects.type, "visual"),
  )).limit(1);
  if (!row) throw new Error("画廊不存在");
  return { snapshot: row.snapshot, rows: snapshotGalleryImages(row.snapshot) };
}

async function applyImages(db: Database, userKey: string, subjectId: number,
  current: Awaited<ReturnType<typeof gallerySnapshot>>, value: unknown) {
  const plan = planGalleryImageSync(db, userKey, subjectId, value, current.rows);
  await writeMediaSnapshot(db, userKey, subjectId, current.snapshot, plan.writes);
  await removeUnusedAssets(db, userKey, plan.removedUrls);
  return galleryImagesForSubject(db, userKey, subjectId);
}

export async function syncGalleryImages(db: Database, userKey: string, subjectId: number, value: unknown) {
  return applyImages(db, userKey, subjectId, await gallerySnapshot(db, userKey, subjectId), value);
}

/** Plan the browser's explicit image replacement without executing any writes.
 * The caller commits this together with its media snapshot guard in one D1
 * batch, so an Agent append cannot be mistaken for an intentional deletion.
 */
export function planGalleryImageSync(db: Database, userKey: string, subjectId: number, value: unknown, existing: GalleryImageRow[]) {
  const images = sanitizeGalleryImages(value);
  if (!images) throw new Error("images 必须是数组");
  const existingById = new Map(existing.map((row) => [row.id, row]));
  const existingByUrl = new Map(existing.map((row) => [row.thumbnail, row]));
  const retainedIds = new Set<number>();
  const writes: MediaWriteQuery[] = [];
  const now = new Date();
  for (const image of images) {
    const byId = image.id ? existingById.get(image.id) : undefined;
    const match = byId?.thumbnail === image.thumbnail ? byId : existingByUrl.get(image.thumbnail);
    const values = {
      sourceUrl: image.sourceUrl, imageHash: image.imageHash, sortOrder: image.sortOrder,
      isCover: image.isCover, width: image.width, height: image.height, mime: image.mime, updatedAt: now,
    };
    if (match) {
      retainedIds.add(match.id);
      writes.push(db.update(userSubjectImages).set(values).where(and(
        eq(userSubjectImages.id, match.id), eq(userSubjectImages.userKey, userKey), eq(userSubjectImages.subjectId, subjectId),
      )));
    } else {
      writes.push(db.insert(userSubjectImages).values({ ...values, userKey, subjectId, thumbnail: image.thumbnail, createdAt: now }));
    }
  }
  const removed = existing.filter((row) => !retainedIds.has(row.id));
  if (removed.length) writes.push(db.delete(userSubjectImages).where(and(
    eq(userSubjectImages.userKey, userKey), eq(userSubjectImages.subjectId, subjectId),
    inArray(userSubjectImages.id, removed.map((row) => row.id)),
  )));
  writes.push(db.update(userSubjects).set({
    thumbnail: images.find((image) => image.isCover)?.thumbnail || images[0]?.thumbnail || "", updatedAt: now,
  }).where(and(eq(userSubjects.id, subjectId), eq(userSubjects.userKey, userKey), eq(userSubjects.type, "visual"))));
  return { writes, removedUrls: removed.map((row) => row.thumbnail) };
}

export async function appendGalleryImages(db: Database, userKey: string, subjectId: number, values: unknown[]) {
  const current = await gallerySnapshot(db, userKey, subjectId);
  const next: GalleryImageInput[] = [...current.rows];
  const chosen: string[] = [];
  const added = new Set<string>();
  let changed = false;
  for (const value of values) {
    const [image] = sanitizeGalleryImages([value]) ?? [];
    if (!image) throw new Error("缺少有效的画廊图片地址");
    const duplicate = next.find(row => row.thumbnail === image.thumbnail || Boolean(image.imageHash && row.imageHash === image.imageHash));
    const chosenUrl = duplicate?.thumbnail ?? image.thumbnail;
    chosen.push(chosenUrl);
    if (!duplicate) {
      if (next.length >= MAX_GALLERY_IMAGES) throw new Error(`每个画廊条目最多保存 ${MAX_GALLERY_IMAGES} 张图片`);
      next.push({ ...image, id: undefined, isCover: !next.length });
      changed = true;
      added.add(chosenUrl);
    }
    if ((value as { isCover?: boolean })?.isCover) {
      next.forEach((row, index) => { next[index] = { ...row, isCover: row.thumbnail === chosenUrl }; });
      changed = true;
    }
  }
  const images = changed ? await applyImages(db, userKey, subjectId, current, next) : current.rows;
  return { images, added: images.filter(row => added.has(row.thumbnail)), chosen };
}

export async function appendGalleryImage(db: Database, userKey: string, subjectId: number, value: unknown) {
  const { images, added, chosen } = await appendGalleryImages(db, userKey, subjectId, [value]);
  const image = images.find(row => row.thumbnail === chosen[0]);
  if (!image) throw new Error("添加画廊图片失败");
  return { image, images, duplicate: !added.length };
}

export async function removeGalleryImage(db: Database, userKey: string, imageId: number) {
  const [existing] = await db.select().from(userSubjectImages).where(and(
    eq(userSubjectImages.id, imageId), eq(userSubjectImages.userKey, userKey),
  )).limit(1);
  if (!existing) return null;
  const current = await gallerySnapshot(db, userKey, existing.subjectId);
  const remaining = current.rows.filter(row => row.id !== imageId);
  if (remaining.length === current.rows.length) return null;
  return { subjectId: existing.subjectId, images: await applyImages(db, userKey, existing.subjectId, current, remaining) };
}

/** Read cleanup candidates only. Foreign keys cascade when the parent DELETE commits. */
export async function galleryDeletionCandidates(db: Database, userKey: string, subjectIds: number[]) {
  const grouped = await galleryImagesBySubjectIds(db, userKey, subjectIds);
  return Array.from(grouped.values()).flat().map(row => row.thumbnail);
}

export async function cleanupDeletedGalleryAssets(db: Database, userKey: string, urls: string[]) {
  await removeUnusedAssets(db, userKey, urls);
}

export function cleanupDeviceAssets(db: Database, user: string, old: { coverImage: string | null; receiptImage: string | null },
  next?: { coverImage: string | null; receiptImage: string | null }) {
  return removeUnusedAssets(db, user, [old.coverImage, old.receiptImage].filter((url): url is string =>
    Boolean(url) && url !== next?.coverImage && url !== next?.receiptImage));
}
