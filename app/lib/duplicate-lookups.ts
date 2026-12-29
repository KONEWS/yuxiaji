import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { getDb } from "../../db";
import {
  agentOperations, galleryHashKey, restoredCoverHashes, successfulImageUpload,
  uploadReceiptHash, userSubjectImages, userSubjects,
} from "../../db/schema.ts";

type Database = ReturnType<typeof getDb>;

/** Construct queries lazily. The standalone lookup only runs after all attached matches fail. */
export function uploadDuplicateQueries(db: Database, userKey: string, hash: string, targetId: number | null) {
  const receipt = sql`CASE WHEN json_valid(${agentOperations.responseJson}) THEN ${agentOperations.responseJson} ELSE '{}' END`;
  const receiptImage = sql<string>`coalesce(json_extract(${receipt}, '$.image'), json_extract(${receipt}, '$.thumbnailUrl'))`;
  const operationScope = and(
    eq(agentOperations.userKey, userKey), successfulImageUpload(agentOperations),
    eq(uploadReceiptHash(agentOperations.responseJson), hash),
  );
  return {
    galleries: db.select({ existingId: userSubjectImages.subjectId, existingImageId: userSubjectImages.id, image: userSubjectImages.thumbnail })
      .from(userSubjectImages).innerJoin(userSubjects, and(eq(userSubjects.id, userSubjectImages.subjectId), eq(userSubjects.userKey, userKey), eq(userSubjects.type, "visual")))
      .where(and(eq(userSubjectImages.userKey, userKey), eq(userSubjectImages.imageHash, hash)))
      .orderBy(sql`CASE WHEN ${userSubjectImages.subjectId} = ${targetId} THEN 0 ELSE 1 END`, asc(userSubjectImages.id)),
    covers: db.selectDistinct({ existingId: userSubjects.id, image: userSubjects.image }).from(agentOperations)
      .innerJoin(userSubjects, and(eq(userSubjects.userKey, userKey), eq(userSubjects.image, receiptImage)))
      .where(operationScope).orderBy(sql`CASE WHEN ${userSubjects.id} = ${targetId} THEN 0 ELSE 1 END`, asc(userSubjects.id)),
    // The covering primary key starts with (user_key, image). Without statistics
    // it can scan every restored URL instead of seeking the supplied source hash.
    restored: db.select({ existingId: userSubjects.id, image: userSubjects.image }).from(userSubjects)
      .where(and(eq(userSubjects.userKey, userKey), inArray(userSubjects.image, sql`(
        SELECT image FROM ${restoredCoverHashes} INDEXED BY restored_cover_hash_lookup
        WHERE user_key = ${userKey} AND source_hash = ${hash}
      )`)))
      .orderBy(asc(userSubjects.id)),
    standalone: db.selectDistinct({ image: receiptImage }).from(agentOperations)
      .where(and(operationScope, eq(agentOperations.resource, "gallery_asset"))).orderBy(receiptImage),
  };
}

export function galleryDuplicateQueries(db: Database, userKey: string) {
  // These fixed predicates match the nonempty visual-only indexes.
  const owner = and(eq(userSubjects.userKey, userKey), sql`${userSubjects.type} = 'visual'`);
  const lookup = (column: typeof userSubjects.sourceUrl | typeof userSubjects.twitterSource | typeof userSubjects.pixivPid, value: string) =>
    db.select({ id: userSubjects.id }).from(userSubjects).where(and(owner, sql`${column} <> ''`, eq(column, value)));
  // A single OR scans every visual record. Seek both columns, then take the
  // earliest match across them, including a URL saved in the other field.
  const lookupUrl = (value: string) => lookup(userSubjects.sourceUrl, value)
    .unionAll(lookup(userSubjects.twitterSource, value)).orderBy(asc(userSubjects.id)).limit(1);
  const byHash = (key: string) => db.select({ id: userSubjects.id, metadata: userSubjects.metadata })
    .from(userSubjects).where(and(owner, eq(galleryHashKey(userSubjects.metadata), key)));
  return {
    pixiv: (id: string) => lookup(userSubjects.pixivPid, id).orderBy(asc(userSubjects.id)).limit(1),
    url: lookupUrl,
    // Seek each key separately so ORDER BY does not invite a scan of all visual items.
    hash: (key: string) => byHash(key).unionAll(byHash("")).orderBy(asc(userSubjects.id)),
  };
}
