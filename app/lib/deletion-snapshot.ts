import { and, eq, getTableColumns, sql, type SQL } from "drizzle-orm";
import type { SQLiteTable } from "drizzle-orm/sqlite-core";
import type { getDb } from "../../db";
import { agentOperations, mediaStorageLinks, userDevices, userSubjectImages, userSubjects } from "../../db/schema";

// Only business tables are passed here. Never include credentials or auth tables.
function record(table: SQLiteTable) {
  const fields = Object.values(getTableColumns(table)).map(column =>
    sql`${sql.raw("'" + column.name + "'")}, ${sql.identifier(column.name)}`);
  return sql`json_object(${sql.join(fields, sql`, `)})`;
}

export function saveDeletion(db: ReturnType<typeof getDb>, operation: number, user: string, value: SQL | string) {
  return db.update(agentOperations).set({ deletionSnapshot: value, redactAfter: new Date(Date.now() + 30 * 86400000) })
    .where(and(eq(agentOperations.id, operation), eq(agentOperations.userKey, user), eq(agentOperations.statusCode, 102)));
}

export function captureDeletion(db: ReturnType<typeof getDb>, operation: number, user: string, id: number,
  kind: "media" | "device" | "storage") {
  const table = kind === "media" ? userSubjects : kind === "device" ? userDevices : mediaStorageLinks;
  const row = sql`(SELECT ${record(table)} FROM ${table} WHERE user_key=${user} AND id=${id})`;
  const snapshot = kind === "media" ? sql`json_object('subject',json(${row}),
    'images',json((SELECT json_group_array(${record(userSubjectImages)}) FROM user_subject_images WHERE user_key=${user} AND subject_id=${id})),
    'links',json((SELECT json_group_array(${record(mediaStorageLinks)}) FROM media_storage_links WHERE user_key=${user} AND media_id=${id})))` : row;
  return saveDeletion(db, operation, user, snapshot);
}

// Only new receipts with an explicit expiry are eligible. Preserve identity,
// request digest, result status and every upload receipt used for deduplication.
export async function expireReceipts(db: D1Database, now = Date.now()) {
  await db.prepare(`UPDATE agent_operations
    SET deletion_snapshot=NULL, response_json='{"code":"receipt_expired","retryable":false}', redact_after=NULL
    WHERE id IN (SELECT id FROM agent_operations WHERE redact_after <= ? AND status_code BETWEEN 200 AND 499
      AND action <> 'upload' AND retry_safe=0 ORDER BY redact_after LIMIT 100)`).bind(now).run();
}
