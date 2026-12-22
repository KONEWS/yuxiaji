import { and, eq } from "drizzle-orm";
import type { getDb } from "../../db";
import { userSubjectImages, userSubjects } from "../../db/schema";
import type { sanitizeSubject } from "../api/media/route";
import { hasAgentPermission, type AgentIdentity } from "./agent-auth";
import { cleanupDeletedGalleryAssets, MAX_GALLERY_IMAGES, planGalleryImageSync, sanitizeGalleryImages } from "./gallery-images";
import { mediaRevision, MediaConflictError, snapshotGalleryImages, writeMediaSnapshot, type MediaWriteQuery } from "./media-revisions";

export class GalleryPermissionError extends Error {
  constructor() { super("当前身份不能移除已有画廊图片或将画廊转为其他类型"); }
}

export function agentWriteStatus(error: unknown) {
  return error instanceof GalleryPermissionError ? 403 : error instanceof MediaConflictError ? 409 : 500;
}

export async function updateAgentSubject(db: ReturnType<typeof getDb>, identity: AgentIdentity,
  existing: typeof userSubjects.$inferSelect & { snapshot: string }, next: ReturnType<typeof sanitizeSubject>, body: Record<string, unknown>) {
  if (body.expectedRevision !== undefined && body.expectedRevision !== await mediaRevision(existing.snapshot)) throw new MediaConflictError();
  const { userKey } = identity;
  const { id } = existing;
  const canRemove = hasAgentPermission(identity, "gallery:delete");
  const rows = snapshotGalleryImages(existing.snapshot);
  const writes: MediaWriteQuery[] = [db.update(userSubjects).set(next).where(and(eq(userSubjects.id, id), eq(userSubjects.userKey, userKey)))];
  const unused: string[] = [];
  if (canRemove && existing.image && existing.image !== next.image) unused.push(existing.image);
  if (canRemove && existing.type !== "visual" && existing.thumbnail && existing.thumbnail !== next.thumbnail) unused.push(existing.thumbnail);
  if (next.type === "visual") {
    let images = body.images;
    if (images === undefined && next.thumbnail && next.thumbnail !== existing.thumbnail) {
      const found = rows.some(row => row.thumbnail === next.thumbnail);
      if (!found && rows.length >= MAX_GALLERY_IMAGES) throw new MediaConflictError();
      const ordered = rows.map(row => ({ ...row, isCover: row.thumbnail === next.thumbnail }));
      images = found ? ordered : [...ordered, { thumbnail: next.thumbnail, isCover: true }];
    }
    // A legacy gallery may still have only a subject thumbnail.
    if (existing.type === "visual" && !rows.length && existing.thumbnail && !canRemove &&
        (images === undefined ? next.thumbnail !== existing.thumbnail :
          !sanitizeGalleryImages(images)?.some(image => image.thumbnail === existing.thumbnail))) throw new GalleryPermissionError();
    if (images !== undefined) {
      const plan = planGalleryImageSync(db, userKey, id, images, rows);
      if (plan.removedUrls.length && !canRemove) throw new GalleryPermissionError();
      writes.push(...plan.writes);
      unused.push(...plan.removedUrls);
    }
  } else if (existing.type === "visual") {
    if (!canRemove) throw new GalleryPermissionError();
    writes.push(db.delete(userSubjectImages).where(and(eq(userSubjectImages.subjectId, id), eq(userSubjectImages.userKey, userKey))));
    unused.push(existing.thumbnail, ...rows.map(row => row.thumbnail));
  }
  await writeMediaSnapshot(db, userKey, id, existing.snapshot, writes);
  await cleanupDeletedGalleryAssets(db, userKey, unused);
}
