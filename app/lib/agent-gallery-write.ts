import { and, eq } from "drizzle-orm";
import type { getDb } from "../../db";
import { userSubjectImages, userSubjects } from "../../db/schema";
import { mediaPatch } from "./media-write";
import { TagInputError } from "./media-tags";
import type { sanitizeSubject } from "./media-subject";
import { hasAgentPermission, type AgentIdentity } from "./agent-auth";
import { cleanupDeletedGalleryAssets, GalleryInputError, planSubjectGalleryUpdate, type GalleryImageInput } from "./gallery-images";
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
  const patch = mediaPatch(next, existing, body);
  const writes: MediaWriteQuery[] = [];
  let appendOnly = false;
  const unused: string[] = [];
  if (canRemove && existing.image && existing.image !== next.image) unused.push(existing.image);
  if (canRemove && existing.type !== "visual" && existing.thumbnail && existing.thumbnail !== next.thumbnail) unused.push(existing.thumbnail);
  if (next.type === "visual") {
    const plan = planSubjectGalleryUpdate(db, existing, rows, next.thumbnail, body);
    const legacy = existing.type === "visual" && !rows.length && existing.thumbnail;
    const unversioned = existing.type === "visual" && body.expectedRevision === undefined;
    if (!plan && legacy && !next.thumbnail) {
      if (!canRemove) throw new GalleryPermissionError();
      if (unversioned) throw new MediaConflictError();
    }
    if (plan) {
      if (!canRemove && (plan.removedUrls.length || (legacy && !plan.images.some(image => image.thumbnail === legacy)))) throw new GalleryPermissionError();
      // Compatibility is limited to image-only appends. Supplying a full
      // retained list cannot authorize a versionless edit of any other field.
      appendOnly = unversioned && Array.isArray(body.images) &&
        Object.keys(body).every(key => ["id", "galleryId", "images", "idempotencyKey"].includes(key)) &&
        isGalleryAppend(plan.original, plan.images);
      writes.push(...plan.writes);
      patch.thumbnail = plan.thumbnail;
      unused.push(...plan.removedUrls);
    }
  } else if (existing.type === "visual") {
    if (!canRemove) throw new GalleryPermissionError();
    if (body.expectedRevision === undefined) throw new MediaConflictError();
    writes.push(db.delete(userSubjectImages).where(and(eq(userSubjectImages.subjectId, id), eq(userSubjectImages.userKey, userKey))));
    unused.push(existing.thumbnail, ...rows.map(row => row.thumbnail));
  }
  if (body.expectedRevision === undefined && !appendOnly) throw new MediaConflictError();
  writes.unshift(db.update(userSubjects).set(patch).where(and(eq(userSubjects.id, id), eq(userSubjects.userKey, userKey))));
  await writeMediaSnapshot(db, userKey, id, existing.snapshot, writes);
  await cleanupDeletedGalleryAssets(db, userKey, unused);
}
