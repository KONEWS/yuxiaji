import { env } from "cloudflare:workers";
import { and, eq, getTableColumns, getTableName, sql } from "drizzle-orm";
import { getDb } from "../../db";
import { mediaStorageLinks, userSubjectImages, userSubjects } from "../../db/schema";
import type { GalleryImageRow } from "./gallery-images";
import { groupGalleryImageRows } from "./gallery-image-batches";

const subjectColumns = getTableColumns(userSubjects);
const imageColumns = getTableColumns(userSubjectImages);
// Drizzle strips Column qualifiers inside a single-table SELECT projection.
// This correlated subquery must retain them: a bare `id` would bind to the
// image row instead of the outer subject. Identifiers come only from schema.
const quoteIdentifier = (value: string) => `"${value.replaceAll('"', '""')}"`;
const subjectColumn = (name: string) => sql.raw(`${quoteIdentifier(getTableName(userSubjects))}.${quoteIdentifier(name)}`);
const imageColumn = (name: string) => sql.raw(`${quoteIdentifier(getTableName(userSubjectImages))}.${quoteIdentifier(name)}`);
const subjectValues = sql.join(Object.values(subjectColumns).map(column => subjectColumn(column.name)), sql`, `);
const imageArray = sql<string>`json_array(${sql.join(Object.values(imageColumns).map(column => imageColumn(column.name)), sql`, `)})`;

// One SQLite expression captures the row and its ordered image rows in the
// same read snapshot. Neither timestamps nor a second SELECT can identify
// concurrent edits reliably (including two edits within the same millisecond).
export const mediaSnapshot = sql<string>`json_array(
  ${subjectValues},
  json(coalesce((SELECT json_group_array(json(image_value)) FROM (
    SELECT ${imageArray} AS image_value
    FROM ${userSubjectImages}
    WHERE ${imageColumn(userSubjectImages.subjectId.name)} = ${subjectColumn(userSubjects.id.name)}
      AND ${imageColumn(userSubjectImages.userKey.name)} = ${subjectColumn(userSubjects.userKey.name)}
    ORDER BY ${imageColumn(userSubjectImages.sortOrder.name)}, ${imageColumn(userSubjectImages.id.name)}
  )), '[]'))
)`;

export const mediaSnapshotSelection = { ...subjectColumns, snapshot: mediaSnapshot };

const subjectFields = Object.entries(subjectColumns);
const imageFields = Object.entries(imageColumns);

function decodeFields(fields: typeof subjectFields | typeof imageFields, values: unknown[]) {
  const row: Record<string, unknown> = {};
  for (let i = 0; i < fields.length; i++) {
    const [key, column] = fields[i];
    row[key] = values[i] === null ? null : column.mapFromDriverValue(values[i] as never);
  }
  return row;
}

function decodeImages(values: unknown[]): GalleryImageRow[] {
  const images = values[subjectFields.length] as unknown[][];
  return images.map(row => decodeFields(imageFields, row) as GalleryImageRow);
}

export function snapshotGalleryImages(snapshot: string) {
  return decodeImages(JSON.parse(snapshot));
}

// The list can read just the canonical snapshot. Decode it in the same schema
// order used above, keeping the original bytes for the optimistic write guard.
export function decodeMediaSnapshot(snapshot: string) {
  const values: unknown[] = JSON.parse(snapshot);
  const subject = decodeFields(subjectFields, values) as typeof userSubjects.$inferSelect;
  return { subject, images: decodeImages(values), snapshot };
}

/** The two unfiltered lists need every owned gallery image. Read them once
 * in the same D1 transaction instead of probing the index per subject.
 * Retain SQLite's JSON bytes (including REAL values) for the write guard. */
export async function readCollectionSnapshots(db: ReturnType<typeof getDb>, key: string, scope: "library" | "gallery") {
  const subjects = db.select({ id: userSubjects.id, fields: sql<string>`json_array(${subjectValues})` })
    .from(userSubjects).where(and(eq(userSubjects.userKey, key), scope === "gallery" ? eq(userSubjects.type, "visual") : undefined));
  const images = db.select({
    id: userSubjectImages.id, subjectId: userSubjectImages.subjectId, sortOrder: userSubjectImages.sortOrder, fields: imageArray,
  }).from(userSubjectImages).where(eq(userSubjectImages.userKey, key));
  const start = performance.now();
  const [rows, children, links] = scope === "library"
    ? await db.batch([subjects, images, db.select().from(mediaStorageLinks).where(eq(mediaStorageLinks.userKey, key))])
    : await db.batch([subjects, images]);
  const d1Ms = performance.now() - start;
  const grouped = groupGalleryImageRows(children);
  const records = rows.map(({ id, fields }) => {
    const list = grouped.get(id)?.map(image => image.fields).join(",") ?? "";
    return decodeMediaSnapshot(`${fields.slice(0, -1)},[${list}]]`);
  });
  // Match the descending (user_key, updated_at, rowid) index even for ties.
  records.sort((a, b) => b.subject.updatedAt.getTime() - a.subject.updatedAt.getTime() || b.subject.id - a.subject.id);
  return { records, links, d1Ms };
}

const encoder = new TextEncoder();
const hex = Array.from({ length: 256 }, (_, byte) => byte.toString(16).padStart(2, "0"));

export async function mediaRevision(snapshot: string) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(snapshot));
  let revision = "";
  for (const byte of new Uint8Array(digest)) revision += hex[byte];
  return revision;
}

export type MediaWriteQuery = { toSQL(): { sql: string; params: unknown[] } };

export class MediaConflictError extends Error {
  constructor() { super("此收藏已在其他页面或 AI 中更新，请重新读取最新内容后再保存。"); }
}

/** D1 batches are transactions: a failed guard rolls back every following write. */
export async function writeMediaSnapshot(db: ReturnType<typeof getDb>, userKey: string, id: number, snapshot: string, writes: MediaWriteQuery[]) {
  const current = db.select({ snapshot: mediaSnapshot }).from(userSubjects).where(and(
    eq(userSubjects.id, id), eq(userSubjects.userKey, userKey),
  )).toSQL();
  const guard = env.DB.prepare(`SELECT CASE WHEN (${current.sql}) = ? THEN 1 ELSE json('media_write_conflict') END`).bind(...current.params, snapshot);
  const statements = writes.map((query) => {
    const compiled = query.toSQL();
    return env.DB.prepare(compiled.sql).bind(...compiled.params);
  });
  try {
    await env.DB.batch([guard, ...statements]);
  } catch (error) {
    // Only the guard invokes JSON on a literal. Values in mutation statements
    // are parameterized, so malformed JSON here means the snapshot changed.
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("malformed JSON")) throw new MediaConflictError();
    throw error;
  }
}
