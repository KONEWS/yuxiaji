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
  readCollectionSnapshots,
  snapshotGalleryImages,
  writeMediaSnapshot,
  type MediaWriteQuery,
} from "./media-revisions";
import { browserSubjectUpdate, presentSubject } from "./media-subject";

async function readRows(
  db: ReturnType<typeof getDb>,
  key: string,
  id?: number,
  filters: SQL[] = [],
) {
  if (id === undefined && !filters.length) return readCollectionSnapshots(db, key, "library");
  const subjectsQuery = db
    .select({ snapshot: mediaSnapshot })
    .from(userSubjects)
    .where(and(eq(userSubjects.userKey, key), id === undefined ? undefined : eq(userSubjects.id, id), ...filters))
    .orderBy(desc(userSubjects.updatedAt));

  // For one ID, the link scope is known up front. Other filters need
  // the matching IDs before requesting links in bounded batches.
  const start = performance.now();
  const [rows, links] =
    id !== undefined
      ? await db.batch([
          subjectsQuery,
          db
            .select()
            .from(mediaStorageLinks)
            .where(
              and(
                eq(mediaStorageLinks.userKey, key),
                eq(mediaStorageLinks.mediaId, id),
              ),
            ),
        ])
      : ([await subjectsQuery, null] as const);
  // Report only complete D1 batches. Filtered reads may fetch more links later.
  const d1Ms = links ? performance.now() - start : null;
  return { records: rows.map(({ snapshot }) => decodeMediaSnapshot(snapshot)), links, d1Ms };
}

export async function readBrowserSubjects(
  db: ReturnType<typeof getDb>, key: string, id?: number, filters: SQL[] = [],
) {
  const { records, links, d1Ms } = await readRows(db, key, id, filters);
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
  if (body.expectedRevision !== await mediaRevision(existing.snapshot)) throw new MediaConflictError();
  const existingImages = snapshotGalleryImages(existing.snapshot);
  const updated = browserSubjectUpdate(existing, body);
  const patch = mediaPatch(updated, existing, body);
  const writes: MediaWriteQuery[] = [];
  const unusedUrls: string[] = existing.image && updated.image !== existing.image ? [existing.image] : [];
  if (updated.type === "visual") {
    const plan = planSubjectGalleryUpdate(db, existing, existingImages, updated.thumbnail, body);
    if (plan) {
      patch.thumbnail = plan.thumbnail;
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
  writes.unshift(db.update(userSubjects).set(patch).where(and(eq(userSubjects.id, requestedId), eq(userSubjects.userKey, key))));
  await writeMediaSnapshot(db, key, requestedId, existing.snapshot, writes);
  await cleanupDeletedGalleryAssets(db, key, unusedUrls);
  return readSavedSubject(db, key, requestedId);
}
