import { and, eq, getTableColumns, sql, type SQL } from "drizzle-orm";
import type { SQLiteTable } from "drizzle-orm/sqlite-core";
import { getDb } from "../../db";
import { agentOperations, mediaStorageLinks, userDevices, userSubjectImages, userSubjects } from "../../db/schema";

import { cleanupDeletedGalleryAssets } from "./gallery-images";
import { deletedAssets } from "./deletion-assets";

const retention = 30 * 86400000;

// Only business tables are passed here. Never include credentials or auth tables.
function record(table: SQLiteTable) {
  const fields = Object.values(getTableColumns(table)).map(column =>
    sql`${sql.raw("'" + column.name + "'")}, ${sql.identifier(column.name)}`);
  return sql`json_object(${sql.join(fields, sql`, `)})`;
}

export function saveDeletion(db: ReturnType<typeof getDb>, operation: number, user: string, value: SQL | string) {
  return db.update(agentOperations).set({ deletionSnapshot: value, redactAfter: new Date(Date.now() + retention) })
    .where(and(eq(agentOperations.id, operation), eq(agentOperations.userKey, user), eq(agentOperations.statusCode, 102)));
}

export function captureDeletion(db: ReturnType<typeof getDb>, operation: number | undefined, user: string, id: number,
  kind: "media" | "device" | "storage", mediaId?: number, promoted?: { id: number; at: Date }) {
  const table = kind === "media" ? userSubjects : kind === "device" ? userDevices : mediaStorageLinks;
  const scope = kind === "storage" ? sql`AND media_id=${mediaId}` : sql``;
  const row = sql`(SELECT ${record(table)} FROM ${table} WHERE user_key=${user} AND id=${id} ${scope})`;
  const snapshot = kind === "media" ? sql`CASE WHEN ${row} IS NOT NULL THEN json_object('subject',json(${row}),
    'images',json((SELECT json_group_array(${record(userSubjectImages)}) FROM user_subject_images WHERE user_key=${user} AND subject_id=${id})),
    'links',json((SELECT json_group_array(${record(mediaStorageLinks)}) FROM media_storage_links WHERE user_key=${user} AND media_id=${id}))) END`
    : kind === "storage" ? sql`json_set(${row}, '$.parentTitle', (SELECT title FROM user_subjects WHERE id=${mediaId} AND user_key=${user}),
        '$.promotedId', ${promoted?.id ?? null}, '$.promotedAt', ${promoted?.at.getTime() ?? null})`
    : row;
  if (operation === undefined) {
    const now = new Date();
    return db.insert(agentOperations).values({
      userKey: user, agent: "browser", source: "browser", resource: kind, resourceId: id,
      action: "delete", idempotencyKey: crypto.randomUUID(), statusCode: 200,
      deletionSnapshot: snapshot, createdAt: now, redactAfter: new Date(now.getTime() + retention),
    });
  }
  return saveDeletion(db, operation, user, snapshot);
}

// Only new receipts with an explicit expiry are eligible. Preserve identity,
// request digest, result status and every upload receipt used for deduplication.
export async function expireReceipts(db: D1Database, now = Date.now()) {
  const due = `SELECT id FROM agent_operations WHERE redact_after <= ? AND status_code BETWEEN 200 AND 499
      AND action <> 'upload' AND retry_safe=0 ORDER BY redact_after, id LIMIT 100`;
  // Read the exact objects to collect and redact the receipts in the same
  // transaction. Concurrent restores either won before it or cannot start.
  const [expired] = await db.batch<{ user_key: string; deletion_snapshot: string }>([
    db.prepare(`SELECT user_key, deletion_snapshot FROM agent_operations
      WHERE id IN (${due}) AND deletion_snapshot IS NOT NULL`).bind(now),
    db.prepare(`UPDATE agent_operations
      SET deletion_snapshot=NULL, response_json='{"code":"receipt_expired","retryable":false}', redact_after=NULL
      WHERE id IN (${due})`).bind(now),
  ]);
  const byUser = new Map<string, string[]>();
  for (const row of expired.results) {
    try {
      const urls = deletedAssets(JSON.parse(row.deletion_snapshot));
      if (!urls.length) continue;
      const candidates = byUser.get(row.user_key) ?? [];
      candidates.push(...urls);
      byUser.set(row.user_key, candidates);
    } catch { /* Never guess object keys from a damaged legacy snapshot. */ }
  }
  for (const [user, urls] of byUser) await cleanupDeletedGalleryAssets(getDb(), user, urls);
}
