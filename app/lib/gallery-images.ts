import { and, asc, eq, getTableColumns, gt, inArray, isNotNull, or, sql, type SQLWrapper } from "drizzle-orm";
import { requestedMediaIds } from "./media-id-query";
import { getDb } from "../../db";
import { agentOperations, mediaStorageLinks, userDevices, userSubjectImages, userSubjects } from "../../db/schema";
import { deletedAssets, protectMentions } from "./deletion-assets";
import { removeOwnedAsset, assetIdentity } from "./media-storage";
import { groupGalleryImageRows, normalizeGallerySubjectIds, queryGalleryImageBatches } from "./gallery-image-batches";
import { MediaConflictError, mediaRevision, mediaSnapshotSelection, snapshotGalleryImages, writeMediaSnapshot, type MediaWriteQuery } from "./media-revisions";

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

export class GalleryInputError extends Error {}

export function galleryImageAddress(value: unknown) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > 500) {
    throw new GalleryInputError("画廊图片地址不能为空或超过 500 个字符");
  }
  return value.trim();
}

export function sanitizeGalleryImages(value: unknown, existing: GalleryImageInput[] = []): GalleryImageInput[] {
  if (!Array.isArray(value)) throw new GalleryInputError("images 必须是数组");
  const byUrl = new Map(existing.map(row => [row.thumbnail, row]));
  const unique = new Set<string>();
  const images: GalleryImageInput[] = [];
  for (const candidate of value) {
    const record = typeof candidate === "string" ? { thumbnail: candidate }
      : candidate && typeof candidate === "object" && !Array.isArray(candidate) ? candidate as Record<string, unknown> : null;
    if (!record) throw new GalleryInputError("画廊图片必须提供图片地址");
    const address = record.thumbnail ?? record.url;
    // Imported URLs can predate the input limit. Only exact matches in this
    // subject's own snapshot can be retained without validating a new URL.
    const thumbnail = typeof address === "string" && byUrl.has(address) ? address : galleryImageAddress(address);
    if (unique.has(thumbnail)) continue;
    if (images.length >= MAX_GALLERY_IMAGES) throw new GalleryInputError(`每个画廊条目最多保存 ${MAX_GALLERY_IMAGES} 张图片`);
    unique.add(thumbnail);
    // A URL is unique within a gallery. Never inherit metadata by ID alone
    // when the request actually replaces an image with a different URL.
    const old = byUrl.get(thumbnail);
    images.push({
      id: old?.id,
      thumbnail,
      sourceUrl: old && record.sourceUrl === undefined ? old.sourceUrl : textValue(record.sourceUrl, 1000),
      imageHash: old && record.imageHash === undefined ? old.imageHash : textValue(record.imageHash, 128),
      sortOrder: images.length,
      isCover: Boolean(record.isCover),
      width: old && record.width === undefined ? old.width : positiveDimension(record.width),
      height: old && record.height === undefined ? old.height : positiveDimension(record.height),
      mime: old && record.mime === undefined && record.contentType === undefined ? old.mime : imageMime(record.mime ?? record.contentType),
    });
  }
  const cover = images.find(image => image.isCover) ?? images.find(image => byUrl.get(image.thumbnail)?.isCover) ?? images[0];
  for (const image of images) image.isCover = image === cover;
  return images;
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
  const rows = await queryGalleryImageBatches(ids, (batchIds) => batchIds.length === 1
    ? galleryImagesForSubject(db, userKey, batchIds[0])
    : db.select(getTableColumns(userSubjectImages)).from(requestedMediaIds(batchIds)).crossJoin(userSubjectImages)
      .where(and(eq(userSubjectImages.userKey, userKey), eq(userSubjectImages.subjectId, sql`requested.column1`))));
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
    // Check recovery data first. Any later restore moves references into
    // the live tables, which are checked below as well.
    const protectSnapshots = async () => {
      let cursor = 0;
      for (;;) {
        const snapshots = await db.select({ id: agentOperations.id, value: agentOperations.deletionSnapshot })
          .from(agentOperations).where(and(eq(agentOperations.userKey, userKey), gt(agentOperations.id, cursor),
            isNotNull(agentOperations.deletionSnapshot), sql`instr(${agentOperations.deletionSnapshot}, '/api/') > 0`))
          .orderBy(asc(agentOperations.id)).limit(25);
        for (const { id, value } of snapshots) {
          cursor = id;
          if (!value) continue;
          for (const url of deletedAssets(JSON.parse(value))) remaining.delete(assetIdentity(url) ?? "");
          protectMentions(remaining, value);
        }
        if (!remaining.size || snapshots.length < 25) break;
      }
    };
    await protectSnapshots();
    if (!remaining.size) return;
    // Check each live table once. Keep direct URL identity and links in
    // prose separate, and don't return unrelated notes or storage paths.
    const local = (field: SQLWrapper) => sql`trim(${field}) LIKE '/api/%'`;
    const mentions = (field: SQLWrapper) => sql<string | null>`CASE WHEN instr(${field}, '/api/') > 0 THEN ${field} END`;
    const protect = (url: unknown) => remaining.delete(assetIdentity(url) ?? "");
    const images = await db.select({ url: userSubjectImages.thumbnail }).from(userSubjectImages)
      .where(and(eq(userSubjectImages.userKey, userKey), local(userSubjectImages.thumbnail)));
    for (const { url } of images) protect(url);
    if (!remaining.size) return;

    const backdrop = sql<string>`json_extract(CASE WHEN json_valid(${userSubjects.metadata}) THEN ${userSubjects.metadata} ELSE '{}' END, '$.backdropImage')`;
    const note = mentions(userSubjects.note);
    const subjects = await db.select({ thumbnail: userSubjects.thumbnail, image: userSubjects.image, backdrop, note })
      .from(userSubjects).where(and(eq(userSubjects.userKey, userKey),
        or(local(userSubjects.thumbnail), local(userSubjects.image), local(backdrop), isNotNull(note))));
    for (const row of subjects) {
      protect(row.thumbnail);
      protect(row.image);
      protect(row.backdrop);
      protectMentions(remaining, row.note);
    }
    if (!remaining.size) return;

    const review = mentions(userDevices.review);
    const devices = await db.select({ cover: userDevices.coverImage, receipt: userDevices.receiptImage, review })
      .from(userDevices).where(and(eq(userDevices.userKey, userKey),
        or(local(userDevices.coverImage), local(userDevices.receiptImage), isNotNull(review))));
    for (const row of devices) {
      protect(row.cover);
      protect(row.receipt);
      protectMentions(remaining, row.review);
    }
    if (!remaining.size) return;

    const fields = { note: mentions(mediaStorageLinks.note), url: mentions(mediaStorageLinks.url), path: mentions(mediaStorageLinks.path) };
    const links = await db.select(fields).from(mediaStorageLinks).where(and(eq(mediaStorageLinks.userKey, userKey),
      or(isNotNull(fields.note), isNotNull(fields.url), isNotNull(fields.path))));
    for (const row of links) for (const value of Object.values(row)) protectMentions(remaining, value);
    if (!remaining.size) return;
    // A deletion can move a live reference into a reserved receipt
    // while the live tables are being examined.
    await protectSnapshots();
  } catch {
    return;
  }
  for (const url of remaining.values()) await removeOwnedAsset(url, userKey);
}

export function initialGalleryImages(subject: typeof userSubjects.$inferInsert, value: unknown) {
  if (subject.type !== "visual") return [];
  return sanitizeGalleryImages(value === undefined ? (subject.thumbnail ? [subject.thumbnail] : []) : value);
}

/** AUTOINCREMENT makes the new subject the highest id. D1 serializes the
 * entire batch, so no other subject can be inserted between these statements.
 * Separate child inserts stay below D1's per-statement parameter limit. */
export async function createWithGallery(db: Database, subject: typeof userSubjects.$inferInsert, images: GalleryImageInput[]) {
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

export async function gallerySnapshot(db: Database, userKey: string, id: number) {
  const [row] = await db.select(mediaSnapshotSelection).from(userSubjects).where(and(
    eq(userSubjects.userKey, userKey), eq(userSubjects.id, id), eq(userSubjects.type, "visual"),
  )).limit(1);
  if (!row) throw new MediaConflictError();
  const rows = snapshotGalleryImages(row.snapshot);
  return { snapshot: row.snapshot, rows, legacy: !rows.length ? presentLegacyGalleryImage(row) : null };
}

async function applyImages(db: Database, userKey: string, subjectId: number,
  current: Awaited<ReturnType<typeof gallerySnapshot>>, value: unknown) {
  const original = storedImages(current.rows, current.legacy?.thumbnail);
  const plan = planGalleryImageSync(db, userKey, subjectId, value, current.rows, original);
  plan.writes.push(db.update(userSubjects).set({ thumbnail: plan.thumbnail, updatedAt: new Date() }).where(and(
    eq(userSubjects.id, subjectId), eq(userSubjects.userKey, userKey), eq(userSubjects.type, "visual"),
  )));
  await writeMediaSnapshot(db, userKey, subjectId, current.snapshot, plan.writes);
  await removeUnusedAssets(db, userKey, plan.removedUrls);
  return galleryImagesForSubject(db, userKey, subjectId);
}

export async function syncGalleryImages(db: Database, userKey: string, subjectId: number, value: unknown, expectedRevision: unknown) {
  const current = await gallerySnapshot(db, userKey, subjectId);
  if (expectedRevision !== await mediaRevision(current.snapshot)) throw new MediaConflictError();
  return applyImages(db, userKey, subjectId, current, value);
}

function storedImages(rows: GalleryImageRow[], ...covers: (string | null | undefined)[]): GalleryImageInput[] {
  if (rows.length) return [...rows];
  // These are existing references, not new input. In particular, a user
  // must be able to remove an old URL that no longer meets the write limit.
  const urls = new Set(covers.filter((url): url is string => Boolean(url?.trim())));
  return Array.from(urls, (thumbnail, sortOrder) => ({
    thumbnail, sortOrder, isCover: sortOrder === 0, imageHash: "", sourceUrl: "", width: null, height: null, mime: "",
  }));
}

export function hasGalleryCoverInput(body: Record<string, unknown>) {
  return ["thumbnail", "thumbnailUrl", "image", "cover"].some(key => Object.hasOwn(body, key));
}

/** Both browser and Agent edits must carry the source artwork into a
 * gallery before any cleanup can consider the old media cover unused. */
export function planSubjectGalleryUpdate(db: Database, existing: typeof userSubjects.$inferSelect,
  rows: GalleryImageRow[], thumbnail: string, body: Record<string, unknown>) {
  const converting = existing.type !== "visual";
  const original = storedImages(rows, existing.thumbnail, converting ? existing.image : null);
  let images = body.images;
  if (images === undefined) {
    if (converting) {
      images = hasGalleryCoverInput(body) ? (thumbnail ? [thumbnail] : []) : original;
    } else {
      if (!thumbnail || thumbnail === existing.thumbnail) return;
      const ordered = original.map(image => ({ ...image, isCover: image.thumbnail === thumbnail }));
      images = ordered.some(image => image.isCover) ? ordered : [...ordered, { thumbnail, isCover: true }];
    }
  }
  return planGalleryImageSync(db, existing.userKey, existing.id, images, rows, original);
}

/** Plan image replacement without executing any writes.
 * The caller commits this together with its media snapshot guard in one D1
 * batch, so an Agent append cannot be mistaken for an intentional deletion.
 */
function planGalleryImageSync(db: Database, userKey: string, subjectId: number, value: unknown,
  existing: GalleryImageRow[], original: GalleryImageInput[]) {
  const images = sanitizeGalleryImages(value, original);
  const byId = new Map(existing.map(row => [row.id, row]));
  const retainedIds = new Set<number>();
  const writes: MediaWriteQuery[] = [];
  const now = new Date();
  for (const image of images) {
    const values = {
      sourceUrl: image.sourceUrl, imageHash: image.imageHash, sortOrder: image.sortOrder,
      isCover: image.isCover, width: image.width, height: image.height, mime: image.mime,
    };
    if (image.id) {
      retainedIds.add(image.id);
      // Compare against the actual stored row (including historical sort
      // gaps). A retained image must not churn its indexes or cache version.
      const stored = byId.get(image.id);
      const changed = Object.fromEntries(Object.entries(values).filter(([key, value]) =>
        stored?.[key as keyof typeof values] !== value));
      if (!Object.keys(changed).length) continue;
      writes.push(db.update(userSubjectImages).set({ ...changed, updatedAt: now }).where(and(
        eq(userSubjectImages.id, image.id), eq(userSubjectImages.userKey, userKey), eq(userSubjectImages.subjectId, subjectId),
      )));
    } else {
      writes.push(db.insert(userSubjectImages).values({ ...values, userKey, subjectId, thumbnail: image.thumbnail, createdAt: now, updatedAt: now }));
    }
  }
  const removed = existing.filter((row) => !retainedIds.has(row.id));
  if (removed.length) writes.push(db.delete(userSubjectImages).where(and(
    eq(userSubjectImages.userKey, userKey), eq(userSubjectImages.subjectId, subjectId),
    inArray(userSubjectImages.id, removed.map((row) => row.id)),
  )));
  const thumbnail = images.find(image => image.isCover)?.thumbnail || images[0]?.thumbnail || "";
  return { original, images, writes, thumbnail, removedUrls: removed.map(row => row.thumbnail) };
}

export async function appendGalleryImages(db: Database, userKey: string, subjectId: number, values: unknown[]) {
  const current = await gallerySnapshot(db, userKey, subjectId);
  const next = storedImages(current.rows, current.legacy?.thumbnail);
  const chosen: string[] = [];
  const added = new Set<string>();
  let changed = Boolean(current.legacy && values.length);
  for (const value of values) {
    const [image] = sanitizeGalleryImages([value], next);
    const duplicate = next.find(row => row.thumbnail === image.thumbnail || Boolean(image.imageHash && row.imageHash === image.imageHash));
    const chosenUrl = duplicate?.thumbnail ?? image.thumbnail;
    chosen.push(chosenUrl);
    if (!duplicate) {
      if (next.length >= MAX_GALLERY_IMAGES) throw new GalleryInputError(`每个画廊条目最多保存 ${MAX_GALLERY_IMAGES} 张图片`);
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

export async function cleanupDeletedGalleryAssets(db: Database, userKey: string, urls: string[]) {
  await removeUnusedAssets(db, userKey, urls);
}

export function cleanupDeviceAssets(db: Database, user: string, old: { coverImage: string | null; receiptImage: string | null },
  next?: { coverImage: string | null; receiptImage: string | null }) {
  return removeUnusedAssets(db, user, [old.coverImage, old.receiptImage].filter((url): url is string =>
    Boolean(url) && url !== next?.coverImage && url !== next?.receiptImage));
}
