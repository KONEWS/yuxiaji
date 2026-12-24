import { and, asc, eq, sql } from "drizzle-orm";
import { getDb } from "../../db";
import { userSubjectImages, userSubjects } from "../../db/schema";
import { MAX_GALLERY_IMAGES } from "./gallery-images";
import { type GalleryUpload, UploadProblem } from "./gallery-upload-input";

export async function attachUpload(userKey: string, subjectId: number, insertUrl: string | null, input: GalleryUpload) {
  const db = getDb();
  const rows = userSubjectImages;
  const now = Date.now();
  const owned = and(eq(userSubjects.id, subjectId), eq(userSubjects.userKey, userKey), eq(userSubjects.type, "visual"));
  const album = and(eq(rows.subjectId, subjectId), eq(rows.userKey, userKey));
  const match = and(album, eq(rows.imageHash, input.imageHash));
  const selected = sql`(SELECT id FROM ${rows} WHERE ${match} ORDER BY sort_order, id LIMIT 1)`;

  // Each Agent owns its own operation key. Arbitrate cross-Agent writes in
  // D1 itself, including the final slot, cover choice and returned snapshot.
  // A null insertUrl allows promotion but cannot recreate a removed external row.
  const [, , , , images] = await db.batch([
    // Materialize the legacy cover inside the same transaction as the
    // capacity/duplicate checks. Concurrent appends see it exactly once.
    db.insert(rows).select(db.select({
      id: sql`NULL`.as("legacy_id"),
      userKey: userSubjects.userKey,
      subjectId: userSubjects.id,
      thumbnail: userSubjects.thumbnail,
      sourceUrl: sql`''`.as("legacy_sourceUrl"),
      imageHash: sql`''`.as("legacy_imageHash"),
      sortOrder: sql`0`.as("legacy_sortOrder"),
      isCover: sql`1`.as("legacy_isCover"),
      width: sql`NULL`.as("legacy_width"),
      height: sql`NULL`.as("legacy_height"),
      mime: sql`''`.as("legacy_mime"),
      createdAt: userSubjects.updatedAt,
      updatedAt: sql`${now}`.as("legacy_updatedAt"),
    }).from(userSubjects).where(and(owned, sql`${insertUrl} IS NOT NULL AND trim(${userSubjects.thumbnail}) <> ''
      AND NOT EXISTS (SELECT 1 FROM ${rows} WHERE ${album})`))),
    db.insert(rows).select(db.select({
      id: sql`NULL`.as("incoming_id"),
      userKey: sql`${userKey}`.as("incoming_userKey"),
      subjectId: sql`${subjectId}`.as("incoming_subjectId"),
      thumbnail: sql`${insertUrl}`.as("incoming_thumbnail"),
      sourceUrl: sql`${input.sourceUrl.trim().slice(0, 1000)}`.as("incoming_sourceUrl"),
      imageHash: sql`${input.imageHash}`.as("incoming_imageHash"),
      sortOrder: sql`COALESCE(MAX(sort_order), -1) + 1`.as("incoming_sortOrder"),
      isCover: sql`0`.as("incoming_isCover"),
      width: sql`${input.size.width}`.as("incoming_width"),
      height: sql`${input.size.height}`.as("incoming_height"),
      mime: sql`'image/webp'`.as("incoming_mime"),
      createdAt: sql`${now}`.as("incoming_createdAt"),
      updatedAt: sql`${now}`.as("incoming_updatedAt"),
    }).from(rows).where(album).having(sql`
      ${insertUrl} IS NOT NULL AND COUNT(*) < ${MAX_GALLERY_IMAGES}
      AND COUNT(*) FILTER (WHERE image_hash = ${input.imageHash} OR thumbnail = ${insertUrl}) = 0
      AND EXISTS (SELECT 1 FROM ${userSubjects} WHERE ${owned})
    `)),
    db.update(rows).set({ isCover: sql`(id = ${selected})`, updatedAt: new Date(now) }).where(and(
      album, sql`${selected} IS NOT NULL`,
      sql`(${Number(input.isCover)} = 1 OR NOT EXISTS (SELECT 1 FROM ${rows} WHERE ${album} AND is_cover = 1))`,
      sql`is_cover <> (id = ${selected})`,
    )),
    db.update(userSubjects).set({
      thumbnail: sql`(SELECT thumbnail FROM ${rows} WHERE id = ${selected})`, updatedAt: new Date(now),
    }).where(and(owned, sql`EXISTS (SELECT 1 FROM ${rows} WHERE id = ${selected} AND is_cover = 1
      AND thumbnail <> ${userSubjects.thumbnail})`)),
    db.select().from(rows).where(album).orderBy(asc(rows.sortOrder), asc(rows.id)),
  ]);
  const image = images.find(item => item.imageHash === input.imageHash);
  if (!image) throw new UploadProblem(409, "画廊状态或剩余容量已变化，请重新读取");
  return { image, images };
}
