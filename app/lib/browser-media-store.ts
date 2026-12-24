import { and, desc, eq, type SQL } from "drizzle-orm";
import type { getDb } from "../../db";
import { mediaStorageLinks, userSubjectImages, userSubjects } from "../../db/schema";
import { mediaPatch } from "./media-write";
import { cleanupDeletedGalleryAssets, planSubjectGalleryUpdate } from "./gallery-images";
import { mediaStorageLinksByMediaIds } from "./media-storage-link-store";
import { groupStorageLinkRows } from "./media-storage-link-batches";
import { presentMediaStorageLink } from "./media-storage-links";
import {
  decodeMediaSnapshot,
  mediaSnapshot,
  MediaConflictError,
  mediaRevision,
  mediaSnapshotSelection,
  snapshotGalleryImages,
  writeMediaSnapshot,
  type MediaWriteQuery,
} from "./media-revisions";
import { browserSubjectUpdate, presentSubject } from "./media-subject";

export async function readBrowserSubjects(
  db: ReturnType<typeof getDb>,
  key: string,
  id?: number,
  filters: SQL[] = [],
) {
  const subjectsQuery = db
    .select({ snapshot: mediaSnapshot })
    .from(userSubjects)
    .where(and(eq(userSubjects.userKey, key), id === undefined ? undefined : eq(userSubjects.id, id), ...filters))
    .orderBy(desc(userSubjects.updatedAt));

  // For a full library or one ID, both queries have a known scope up front.
  // Other filters need the matching IDs before requesting links in bounded batches.
  const start = performance.now();
  const [rows, links] =
    id !== undefined || !filters.length
      ? await db.batch([
          subjectsQuery,
          db
            .select()
            .from(mediaStorageLinks)
            .where(
              and(
                eq(mediaStorageLinks.userKey, key),
                id === undefined ? undefined : eq(mediaStorageLinks.mediaId, id),
              ),
            ),
        ])
      : ([await subjectsQuery, null] as const);
  // Report only complete D1 batches. Filtered reads may fetch more links later.
  const d1Ms = links ? performance.now() - start : null;
  const records = rows.map(({ snapshot }) => decodeMediaSnapshot(snapshot));
  const storageMap = links
    ? groupStorageLinkRows(links, presentMediaStorageLink)
    : await mediaStorageLinksByMediaIds(
        db,
        key,
        records.map(({ subject }) => subject.id),
      );
  const subjects = await Promise.all(
    records.map(async ({ subject, images, snapshot }) => ({
      ...presentSubject(subject, images, storageMap.get(subject.id)),
      revision: await mediaRevision(snapshot),
    })),
  );
  return { subjects, d1Ms };
}

export async function readSavedSubject(db: ReturnType<typeof getDb>, key: string, id: number) {
  const {
    subjects: [saved],
  } = await readBrowserSubjects(db, key, id);
  if (!saved) throw new MediaConflictError();
  return saved;
}

/** Check the browser revision and commit the row and gallery against the same D1 snapshot. */
export async function updateBrowserSubject(
  db: ReturnType<typeof getDb>,
  key: string,
  requestedId: number,
  body: Record<string, unknown>,
) {
  const [existing] = await db
    .select(mediaSnapshotSelection)
    .from(userSubjects)
    .where(and(eq(userSubjects.id, requestedId), eq(userSubjects.userKey, key)))
    .limit(1);
  if (!existing) return undefined;
  const expectedRevision = body.expectedRevision;
  // Older single-field edits remain compatible. Full form posts and image
  // replacement must prove which snapshot was edited.
  const fields = Object.keys(body).filter((name) => !["id", "expectedRevision", "idempotencyKey"].includes(name));
  if (
    expectedRevision !== undefined
      ? expectedRevision !== (await mediaRevision(existing.snapshot))
      : fields.length > 1 || ["images", "type", "mediaType"].some((name) => Object.hasOwn(body, name))
  )
    throw new MediaConflictError();
  const existingImages = snapshotGalleryImages(existing.snapshot);
  const updated = browserSubjectUpdate(existing, body);
  const writes: MediaWriteQuery[] = [
    db
      .update(userSubjects)
      .set(mediaPatch(updated, existing.type, body))
      .where(and(eq(userSubjects.id, requestedId), eq(userSubjects.userKey, key))),
  ];
  const unusedUrls: string[] = existing.image && updated.image !== existing.image ? [existing.image] : [];
  if (updated.type === "visual") {
    const plan = planSubjectGalleryUpdate(db, existing, existingImages, updated.thumbnail, body);
    if (
      !plan &&
      !existingImages.length &&
      existing.thumbnail &&
      !updated.thumbnail &&
      expectedRevision === undefined
    )
      throw new MediaConflictError();
    if (plan) {
      writes.push(...plan.writes);
      unusedUrls.push(...plan.removedUrls);
    }
  } else if (existing.type === "visual") {
    writes.push(
      db
        .delete(userSubjectImages)
        .where(and(eq(userSubjectImages.userKey, key), eq(userSubjectImages.subjectId, requestedId))),
    );
    unusedUrls.push(...existingImages.map((image) => image.thumbnail));
    if (existing.thumbnail) unusedUrls.push(existing.thumbnail);
  } else if (existing.thumbnail && existing.thumbnail !== updated.thumbnail) {
    unusedUrls.push(existing.thumbnail);
  }
  await writeMediaSnapshot(db, key, requestedId, existing.snapshot, writes);
  await cleanupDeletedGalleryAssets(db, key, unusedUrls);
  return readSavedSubject(db, key, requestedId);
}
