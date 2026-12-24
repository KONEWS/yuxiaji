import { and, eq } from "drizzle-orm";
import type { getDb } from "../../db";
import { userSubjectImages, userSubjects } from "../../db/schema";
import { mediaPatch, TagInputError } from "./media-write";
import type { sanitizeSubject } from "../api/media/route";
import { hasAgentPermission, type AgentIdentity } from "./agent-auth";
import { cleanupDeletedGalleryAssets, GalleryInputError, galleryWithNewCover, planGalleryImageSync, sanitizeGalleryImages, type GalleryImageInput } from "./gallery-images";
import { mediaRevision, MediaConflictError, snapshotGalleryImages, writeMediaSnapshot, type MediaWriteQuery } from "./media-revisions";

export class GalleryPermissionError extends Error {
  constructor() { super("当前身份不能移除已有画廊图片或将画廊转为其他类型"); }
}

export function agentWriteStatus(error: unknown) {
  return error instanceof GalleryInputError || error instanceof TagInputError ? 400 : error instanceof GalleryPermissionError ? 403 : error instanceof MediaConflictError ? 409 : 500;
}

// Some existing clients submit the retained list plus new URLs. Without a
// revision they may only add images, never rewrite or reorder retained rows.
function isGalleryAppend(original: GalleryImageInput[], images: GalleryImageInput[]) {
  if (images.length <= original.length) return false;
  const urls = new Set(original.map(image => image.thumbnail));
  const retained = images.filter(image => urls.has(image.thumbnail));
  return retained.length === original.length && retained.every((image, index) => {
    const old = original[index];
    return image.thumbnail === old.thumbnail && image.sourceUrl === old.sourceUrl && image.imageHash === old.imageHash &&
      image.width === old.width && image.height === old.height && image.mime === old.mime && (!image.isCover || old.isCover);
  });
}

export async function updateAgentSubject(db: ReturnType<typeof getDb>, identity: AgentIdentity,
  existing: typeof userSubjects.$inferSelect & { snapshot: string }, next: ReturnType<typeof sanitizeSubject>, body: Record<string, unknown>) {
  if (body.expectedRevision !== undefined && body.expectedRevision !== await mediaRevision(existing.snapshot)) throw new MediaConflictError();
  const { userKey } = identity;
  const { id } = existing;
  const canRemove = hasAgentPermission(identity, "gallery:delete");
  const rows = snapshotGalleryImages(existing.snapshot);
  const writes: MediaWriteQuery[] = [db.update(userSubjects).set(mediaPatch(next, existing.type, body)).where(and(eq(userSubjects.id, id), eq(userSubjects.userKey, userKey)))];
  const unused: string[] = [];
  if (canRemove && existing.image && existing.image !== next.image) unused.push(existing.image);
  if (canRemove && existing.type !== "visual" && existing.thumbnail && existing.thumbnail !== next.thumbnail) unused.push(existing.thumbnail);
  if (next.type === "visual") {
    let images = body.images;
    if (images === undefined && next.thumbnail && next.thumbnail !== existing.thumbnail) {
      images = galleryWithNewCover(rows, existing.type === "visual" ? existing.thumbnail : "", next.thumbnail);
    }
    // A legacy gallery may still have only a subject thumbnail.
    if (existing.type === "visual" && !rows.length && existing.thumbnail && !canRemove &&
        (images === undefined ? next.thumbnail !== existing.thumbnail :
          !sanitizeGalleryImages(images).some(image => image.thumbnail === existing.thumbnail))) throw new GalleryPermissionError();
    const unversioned = existing.type === "visual" && body.expectedRevision === undefined;
    if (unversioned && images === undefined && !rows.length && existing.thumbnail && !next.thumbnail) throw new MediaConflictError();
    if (images !== undefined) {
      const plan = planGalleryImageSync(db, userKey, id, images, rows, existing.type === "visual" ? existing.thumbnail : "");
      if (plan.removedUrls.length && !canRemove) throw new GalleryPermissionError();
      if (unversioned && body.images !== undefined && !isGalleryAppend(plan.original, plan.images)) throw new MediaConflictError();
      writes.push(...plan.writes);
      unused.push(...plan.removedUrls);
    }
  } else if (existing.type === "visual") {
    if (!canRemove) throw new GalleryPermissionError();
    if (body.expectedRevision === undefined) throw new MediaConflictError();
    writes.push(db.delete(userSubjectImages).where(and(eq(userSubjectImages.subjectId, id), eq(userSubjectImages.userKey, userKey))));
    unused.push(existing.thumbnail, ...rows.map(row => row.thumbnail));
  }
  await writeMediaSnapshot(db, userKey, id, existing.snapshot, writes);
  await cleanupDeletedGalleryAssets(db, userKey, unused);
}
