import { env } from "cloudflare:workers";
import { getTableColumns, getTableName } from "drizzle-orm";
import { mediaStorageLinks, userDevices, userSubjectImages, userSubjects } from "../../db/schema";
import { deletedAssets } from "./deletion-assets";
import { assetIdentity, mediaAssetObjectKey } from "./media-storage";
import { mergeTags, parseTags } from "./media-tags";
import { MEDIA_STORAGE_LINK_LIMITS } from "./media-storage-links";

type Fields = Record<string, unknown>;
type Receipt = {
  id: number; resource: string; resource_id: number | null; agent: string; created_at: number;
  redact_after: number; deletion_snapshot: string;
};
const eligible = `user_key=? AND status_code BETWEEN 200 AND 299 AND deletion_snapshot IS NOT NULL
  AND ((action='delete' AND resource IN ('media','gallery','video','device','storage')) OR (action='remove' AND resource='tags'))
  AND redact_after>?`;
const selectReceipts = `SELECT id,resource,resource_id,agent,created_at,redact_after,deletion_snapshot
  FROM agent_operations WHERE ${eligible}`;

export class RecoveryError extends Error {
  constructor(message = "原编号、关联对象或标签已变化，未恢复任何条目，请刷新核对。") { super(message); }
}

function check(condition: unknown): asserts condition {
  if (!condition) throw new RecoveryError("快照不完整或归属不符，无法恢复。");
}

function object(item: unknown): Fields {
  check(item && typeof item === "object" && !Array.isArray(item));
  return item as Fields;
}

function readSnapshot(receipt: Receipt, user: string) {
  let value: unknown;
  try { value = JSON.parse(receipt.deletion_snapshot); } catch { throw new RecoveryError("快照无法读取。"); }
  const kind = receipt.resource;
  if (kind === "tags") {
    check(Array.isArray(value) && value.length);
    const tags = value.map(item => {
      const row = object(item);
      check(Number.isSafeInteger(row.id) && Number(row.id) > 0 && typeof row.tags === "string" && typeof row.characterTags === "string" && Array.isArray(row.next));
      const next = parseTags(row.next);
      const removed = mergeTags(row.tags, row.characterTags).filter(tag => !next.includes(tag));
      check(removed.length === 1);
      return { id: row.id, tag: removed[0], tags: row.tags, characters: row.characterTags,
        after: JSON.stringify(next.length <= 30 ? next : parseTags(row.tags).filter(t => t !== removed[0])),
        afterCharacters: JSON.stringify(next.length <= 30 ? [] : parseTags(row.characterTags).filter(t => t !== removed[0])) };
    });
    check(tags.every(row => row.tag === tags[0].tag) && new Set(tags.map(row => row.id)).size === tags.length);
    return { kind: "tags" as const, tags, title: "标签「" + tags[0].tag + "」", count: tags.length };
  }
  const data = object(value);
  const owned = (v: unknown) => {
    const row = object(v);
    check(row.user_key === user && Number.isSafeInteger(row.id) && Number(row.id) > 0);
    return row;
  };
  if (kind === "storage" || kind === "device") {
    const row = owned(data);
    check(row.id === receipt.resource_id);
    if (kind === "storage") {
      check(Number.isSafeInteger(row.media_id));
      return { kind: "storage" as const, row, title: String(row.label || row.provider), count: 1 };
    }
    return { kind: "device" as const, row, title: String(row.name), count: 1 };
  }
  const row = owned(data.subject);
  check(row.id === receipt.resource_id && Array.isArray(data.images) && Array.isArray(data.links));
  const images = data.images.map(owned);
  const links = data.links.map(owned);
  check(images.every(i => i.subject_id === row.id) && links.every(l => l.media_id === row.id));
  return { kind: "media" as const, row, images, links, title: String(row.title), count: 1 };
}

// The list is deliberately a projection, never the operation response, raw
// archive paths, source credentials or the underlying snapshot.
export async function recentDeletions(user: string, before: number) {
  const rows = (await env.DB.prepare(selectReceipts + " AND id<? ORDER BY id DESC LIMIT 21")
    .bind(user, Date.now(), before).all<D1Result<Receipt>>()).results;
  const items = rows.slice(0, 20).map(receipt => {
    const summary = { id: receipt.id, agent: receipt.agent, target: receipt.resource_id, time: receipt.created_at, expires: receipt.redact_after };
    try {
      const entry = readSnapshot(receipt, user);
      const row = entry.kind === "tags" ? null : entry.row;
      return { ...summary, kind: entry.kind, title: entry.title, count: entry.count,
        images: entry.kind === "media" ? entry.images.length : 0, links: entry.kind === "media" ? entry.links.length : 0,
        parentId: entry.kind === "storage" ? entry.row.media_id : undefined,
        note: String(row?.note ?? row?.review ?? ""), tags: mergeTags(row?.tags, row?.character_tags),
        score: row?.type === "visual" ? undefined : row?.score ?? row?.rating, collection: row?.collection };
    } catch { return { ...summary, title: "无法读取的快照", kind: "invalid" }; }
  });
  return { items, before: rows.length > 20 ? items.at(-1)?.id : null };
}

type BusinessTable = typeof userSubjects | typeof userDevices | typeof mediaStorageLinks | typeof userSubjectImages;

function restoredVersion(value: unknown, now: number) {
  return Math.max(now, Number(value) + 1);
}

// Column names come exclusively from the deployed schema. Never REPLACE a row:
// even a child ID conflict must roll back the entire selected set.
function insertRows(table: BusinessTable, rows: Fields[], now: number) {
  const fields = Object.values(getTableColumns(table)).map(column => column.name);
  const values = rows.map(row => fields.map(field => {
    const value = row[field];
    check(typeof value === "string" || typeof value === "number" || value === null);
    return field === "updated_at" ? restoredVersion(value, now) : value;
  }));
  return env.DB.prepare(`INSERT INTO ${getTableName(table)} (${fields.join(",")})
    SELECT ${fields.map((_, i) => "json_extract(value, '$[" + i + "]')").join(",")} FROM json_each(?)`).bind(JSON.stringify(values));
}

function guard(condition: string, ...args: unknown[]) {
  return env.DB.prepare(`SELECT CASE WHEN ${condition} THEN 1 ELSE json('restore_conflict') END`).bind(...args);
}

function restoreLinks(user: string, row: Fields, now: number, restored: Map<unknown, Fields>) {
  const parent = row.media_id;
  const statements = [
    guard(`EXISTS(SELECT 1 FROM user_subjects WHERE user_key=? AND id=? AND (? IS NULL OR title=?))
        AND (SELECT COUNT(*) FROM media_storage_links WHERE user_key=? AND media_id=?) < ?
        AND NOT EXISTS(SELECT 1 FROM media_storage_links WHERE user_key=? AND media_id=? AND provider=?
          AND ((?<>'' AND path=?) OR (?<>'' AND url=?) OR (?<>'' AND operation_key=?)))`,
      user, parent, row.parentTitle ?? null, row.parentTitle ?? null, user, parent, MEDIA_STORAGE_LINK_LIMITS.maxPerMedia,
      user, parent, row.provider, row.path, row.path, row.url, row.url, row.operation_key, row.operation_key),
  ];
  // Never demote a primary link chosen after the deletion. Undo only the
  // automatic promotion recorded by the same deletion.
  if (row.is_primary && row.promotedId && row.promotedAt) {
    // A later deletion of the promoted link (or its parent) may be part
    // of this very recovery. Compare against the new clock only when the
    // snapshot proves the automatic promotion was still untouched.
    const prior = restored.get(row.promotedId);
    const expected = prior && prior.media_id === parent && prior.is_primary && prior.updated_at === row.promotedAt
      ? restoredVersion(prior.updated_at, now) : row.promotedAt;
    statements.push(env.DB.prepare(`UPDATE media_storage_links SET is_primary=0, updated_at=max(updated_at+1, ?)
      WHERE user_key=? AND media_id=? AND id=? AND updated_at=? AND is_primary=1`)
      .bind(now, user, parent, row.promotedId, expected));
  }
  statements.push(insertRows(mediaStorageLinks, [{ ...row, is_primary: 0 }], now));
  statements.push(env.DB.prepare(`UPDATE media_storage_links SET is_primary=1 WHERE id=? AND user_key=? AND media_id=?
    AND NOT EXISTS(SELECT 1 FROM media_storage_links WHERE user_key=? AND media_id=? AND is_primary=1)`)
    .bind(row.id, user, parent, user, parent));
  return statements;
}

async function verifyObjects(user: string, urls: Set<string>) {
  const keys = new Set<string>();
  for (const url of urls) {
    const identity = assetIdentity(url);
    const key = identity?.startsWith("device/") ? "device-assets/" + encodeURIComponent(user) + "/" + identity.slice(7)
      : await mediaAssetObjectKey(url, user);
    if (key) keys.add(key);
  }
  const pending = [...keys];
  while (pending.length) {
    const available = await Promise.all(pending.splice(0, 8).map(key => env.BUCKET.head(key)));
    if (available.some(item => !item)) throw new RecoveryError("快照引用的展示图或凭证已丢失，未恢复任何条目。请使用完整备份。");
  }
}

// Read and validate the selected receipts before spending a one-use factor.
// Keep the receipt and expiry guards in the write batch in case they change.
export async function prepareDeletionRecovery(user: string, ids: number[]) {
  const rows = (await env.DB.prepare(selectReceipts + " AND id IN (SELECT value FROM json_each(?)) ORDER BY id DESC")
    .bind(user, Date.now(), JSON.stringify(ids)).all<D1Result<Receipt>>()).results;
  if (rows.length !== ids.length) throw new RecoveryError("部分记录已过期或已恢复，请刷新核对。");
  const now = Date.now();
  const checks: D1PreparedStatement[] = [], parents: D1PreparedStatement[] = [], children: D1PreparedStatement[] = [];
  const urls = new Set<string>();
  const restoredLinks = new Map<unknown, Fields>();
  for (const receipt of rows) {
    const entry = readSnapshot(receipt, user);
    checks.push(guard(`EXISTS(SELECT 1 FROM agent_operations WHERE id=? AND user_key=? AND deletion_snapshot=?
      AND status_code BETWEEN 200 AND 299 AND redact_after>(julianday('now')-2440587.5)*86400000)`, receipt.id, user, receipt.deletion_snapshot));
    if (entry.kind === "media" || entry.kind === "device") {
      for (const url of deletedAssets(JSON.parse(receipt.deletion_snapshot))) urls.add(url);
      parents.push(insertRows(entry.kind === "media" ? userSubjects : userDevices, [entry.row], now));
      if (entry.kind === "media") {
        if (entry.images.length) parents.push(insertRows(userSubjectImages, entry.images, now));
        if (entry.links.length) parents.push(insertRows(mediaStorageLinks, entry.links, now));
        for (const link of entry.links) restoredLinks.set(link.id, link);
      }
    } else if (entry.kind === "storage") {
      children.push(...restoreLinks(user, entry.row, now, restoredLinks));
      restoredLinks.set(entry.row.id, entry.row);
    } else {
      const tags = JSON.stringify(entry.tags);
      children.push(guard(`(SELECT COUNT(*) FROM json_each(?) j JOIN user_subjects s ON s.user_key=? AND s.id=json_extract(j.value,'$.id')
        AND s.tags=json_extract(j.value,'$.after') AND s.character_tags=json_extract(j.value,'$.afterCharacters'))=?`, tags, user, entry.tags.length));
      children.push(env.DB.prepare(`UPDATE user_subjects SET tags=json_extract(j.value,'$.tags'),
        character_tags=json_extract(j.value,'$.characters'),updated_at=?
        FROM json_each(?) j WHERE user_key=? AND user_subjects.id=json_extract(j.value,'$.id')`).bind(now, tags, user));
    }
  }
  await verifyObjects(user, urls);
  return async () => {
    try {
      await env.DB.batch([...checks, ...parents, ...children, env.DB.prepare(`UPDATE agent_operations SET deletion_snapshot=NULL
        WHERE user_key=? AND id IN (SELECT value FROM json_each(?))`).bind(user, JSON.stringify(ids))]);
    } catch (error) {
      if (/constraint|malformed JSON|link limit/i.test(String(error))) throw new RecoveryError();
      throw error;
    }
  };
}
