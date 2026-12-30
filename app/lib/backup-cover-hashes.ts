import { coverAliasFilter, coverReceiptFilter, coverReceiptUrl, coverVersionPrefix } from "../../db/schema.ts";
import { backupJsonChunks, SiteBackupError, type SiteBackup } from "./site-backup-data.ts";

export type CoverHash = { image: string; sourceHash: string };

function coverUrls(data: SiteBackup) {
  return new Set(data.tables.user_subjects.map(row => row.image)
    .filter((image): image is string => typeof image === "string" && image.startsWith("/api/media-assets?")));
}

export function parseCoverHashes(value: unknown, data: SiteBackup): CoverHash[] {
  const urls = coverUrls(data);
  if (!Array.isArray(value)) throw new SiteBackupError("封面原图校验值列表无效");
  return value.map(row => {
    if (!row || typeof row.image !== "string" || !urls.has(row.image)
        || typeof row.sourceHash !== "string" || !/^[a-f0-9]{64}$/.test(row.sourceHash)
        || Object.keys(row).length !== 2) throw new SiteBackupError("封面原图校验值无效");
    return { image: row.image, sourceHash: row.sourceHash };
  });
}

/** Export only original-byte hashes for covers referenced by the snapshot, never audit payloads. */
export async function backupCoverHashes(db: D1Database, user: string, data: SiteBackup): Promise<CoverHash[]> {
  const urls = [...coverUrls(data)];
  const matches: CoverHash[] = [];
  for (const chunk of backupJsonChunks(urls)) {
    const query = db.prepare(BACKUP_HASH_QUERY).bind(chunk, user);
    const rows = await query.all<D1Result<CoverHash>>();
    for (const row of rows.results) {
      if (typeof row.sourceHash === "string" && /^[a-f0-9]{64}$/.test(row.sourceHash)) matches.push(row);
    }
  }
  return matches;
}

// Use the version only as a candidate primary key. Compare both the complete
// URL and the stored receipt so numeric aliases (e.g. ?v=01) cannot match ?v=1.
// Drive each seek from the requested URLs. Keep the two optional sources
// inline so EXISTS can skip their JSON walks without loading all their rows.
const receiptHash = "CASE WHEN json_valid(response_json) THEN json_extract(response_json, '$.imageHash') END";
const BACKUP_HASH_QUERY = `WITH
  aliases AS NOT MATERIALIZED (
    SELECT ${coverReceiptUrl} AS image, ${receiptHash} AS sourceHash
    FROM agent_operations INDEXED BY agent_operations_cover_alias_idx
    WHERE user_key=?2 AND ${coverAliasFilter}
  ),
  restored AS NOT MATERIALIZED (
    SELECT image, source_hash AS sourceHash FROM restored_cover_hashes WHERE user_key=?2
  )
  SELECT DISTINCT image, sourceHash FROM (
    SELECT requested.value AS image, ${receiptHash} AS sourceHash
    FROM json_each(?1) AS requested CROSS JOIN agent_operations
    WHERE agent_operations.id=substr(requested.value,length('${coverVersionPrefix}')+1)
      AND requested.value='${coverVersionPrefix}' || agent_operations.id
      AND user_key=?2 AND ${coverReceiptFilter} AND ${coverReceiptUrl}=requested.value
    UNION ALL
    SELECT aliases.image, aliases.sourceHash
    FROM json_each(CASE WHEN EXISTS (SELECT 1 FROM aliases) THEN ?1 END) AS requested
    CROSS JOIN aliases WHERE aliases.image=requested.value
    UNION ALL
    SELECT restored.image, restored.sourceHash
    FROM json_each(CASE WHEN EXISTS (SELECT 1 FROM restored) THEN ?1 END) AS requested
    CROSS JOIN restored WHERE restored.image=requested.value
  ) ORDER BY image, sourceHash`;
