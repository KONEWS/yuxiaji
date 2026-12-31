import {
  exportSiteBackup, matchesStoredSnapshot, readSnapshotTables, SITE_BACKUP_TABLE_NAMES,
  snapshotSequences, snapshotTableSql, type SiteBackup, type SiteBackupRow,
} from "../site-backup-data.ts";
import { backupSha256, readRecord, type BackupEnv } from "./archive-store.ts";
import {
  invalidSnapshotTrigger, snapshotColumns, snapshotTriggerSql, validVersions, versionFields,
  type SnapshotStamp, type SnapshotVersions,
} from "./snapshot-versions.ts";

export type ArchiveSnapshot = { data: SiteBackup; versions?: SnapshotVersions };

// Bind the private version hints to this owner, archive and verified business data.
// The public v1 manifest and its fingerprint stay unchanged.
export async function sealSnapshot(user: string, id: string, fingerprint: string, versions: SnapshotVersions): Promise<SnapshotStamp> {
  const scope = ["scheduled-v1", user, id, fingerprint, ...versionFields.map(key => versions[key])];
  return { versions, checksum: await backupSha256(JSON.stringify(scope)) };
}

async function previousSnapshot(bucket: R2Bucket, user: string, id?: string) {
  if (!id) return;
  try {
    const record = await readRecord(bucket, user, id);
    const stamp = record.snapshotStamp;
    if (record.id !== id || record.kind !== "scheduled" || record.status !== "complete" || !validVersions(stamp?.versions)) return;
    const { data, dataSha256 } = record.manifest;
    const expected = await sealSnapshot(user, id, dataSha256, stamp.versions);
    if (stamp.checksum !== expected.checksum || !await matchesStoredSnapshot(data, dataSha256)) return;
    return { data, versions: stamp.versions };
  } catch {
    // A missing, unreadable or invalid optional base must not block a fresh snapshot.
    return;
  }
}

/** Check the versions, triggers and live rows in one D1 transaction. */
export async function scheduledSnapshot(env: BackupEnv, user: string, previousId?: string): Promise<ArchiveSnapshot> {
  const db = env.DB;
  const previous = await previousSnapshot(env.BUCKET, user, previousId);
  const names = SITE_BACKUP_TABLE_NAMES;
  const statements = names.map(table => {
    const { sql, params } = snapshotTableSql(table, user);
    if (!previous || table === "user_state") return db.prepare(sql).bind(...params);
    const column = snapshotColumns[table];
    // A scalar WHERE predicate can still visit every row. LIMIT 0 prevents the scan.
    return db.prepare(`${sql} LIMIT CASE WHEN (SELECT ${column} FROM library_versions WHERE id=1) = ? THEN 0 ELSE -1 END`)
      .bind(...params, previous.versions[column]);
  });
  statements.push(snapshotSequences(db),
    db.prepare(`SELECT ${versionFields.join(",")} FROM library_versions WHERE id=1`),
    db.prepare(snapshotTriggerSql));
  const results = await db.batch<SiteBackupRow>(statements);
  const versionResult = results[names.length + 1];
  const triggerResult = results[names.length + 2];
  const versions = versionResult?.success && versionResult.results?.length === 1 && versionResult.results[0];
  if (!validVersions(versions) || !triggerResult?.success || !Array.isArray(triggerResult.results) || invalidSnapshotTrigger(triggerResult.results)) {
    // Never treat a skipped SELECT as an empty table if the proof is incomplete.
    return { data: previous ? await exportSiteBackup(db, user) : readSnapshotTables(names, results, true) };
  }
  if (previous) {
    names.forEach((table, index) => {
      if (table === "user_state") return;
      const column = snapshotColumns[table];
      // A changed table may legitimately be empty after deletion.
      if (versions[column] === previous.versions[column] && results[index]?.results?.length === 0) {
        results[index].results = previous.data.tables[table];
      }
    });
  }
  return { data: readSnapshotTables(names, results, true), versions };
}
