import type { SiteBackupTable } from "../site-backup-data.ts";

// The browser's media and airing versions include changes to related tables.
// Each of these tokens tracks writes to a single table. Always read user_state.
export const snapshotColumns = {
  user_subjects: "backup_subjects",
  user_subject_images: "backup_images",
  media_storage_links: "backup_links",
  user_devices: "devices",
  anime_airing_schedule: "backup_airing",
} as const satisfies Record<Exclude<SiteBackupTable, "user_state">, string>;

export const versionFields = Object.values(snapshotColumns);
export type SnapshotVersions = Record<typeof versionFields[number], string>;
export type SnapshotStamp = { versions: SnapshotVersions; checksum: string };

export function validVersions(row: unknown): row is SnapshotVersions {
  if (!row || typeof row !== "object") return false;
  return versionFields.every(key => {
    const value = (row as Record<string, unknown>)[key];
    return typeof value === "string" && /^[0-9A-F]{32}$/.test(value);
  });
}

// Check the actual AFTER triggers, including the legacy cache invalidation in
// 0030. A same-named trigger without the version update is unsafe for reuse.
const triggers = new Map<string, string>();
for (const [table, column] of Object.entries(snapshotColumns)) {
  for (const op of ["INSERT", "UPDATE", "DELETE"]) {
    const name = `library_version_${table}_${op.toLowerCase()}`;
    const sets = [`${column} = hex(randomblob(16))`];
    if (table !== "user_devices") {
      const cache = table === "anime_airing_schedule" ? "airing" : "media";
      sets.push(`${cache} = hex(randomblob(16))`);
    }
    if (table === "user_subjects") {
      const affectsAnime = [op !== "INSERT" && "OLD.type = 'anime'", op !== "DELETE" && "NEW.type = 'anime'"].filter(Boolean).join(" OR ");
      sets.push(`airing = CASE WHEN ${affectsAnime} THEN hex(randomblob(16)) ELSE airing END`);
    }
    triggers.set(name, `CREATE TRIGGER ${name} AFTER ${op} ON ${table} BEGIN UPDATE library_versions SET ${sets.join(", ")} WHERE id = 1; END`);
  }
}

// Look up only these definitions, most recently created first. Never depend on
// a particular sqlite_master rowid, or assume a result count proves coverage.
export const snapshotTriggerSql = "SELECT name, sql FROM sqlite_master WHERE type='trigger' AND name IN (" +
  [...triggers.keys()].map(name => `'${name}'`).join(",") + `) ORDER BY rowid DESC LIMIT ${triggers.size}`;

export function invalidSnapshotTrigger(rows: { name?: unknown; sql?: unknown }[]) {
  for (const [name, expected] of triggers) {
    const sql = rows.find(row => row.name === name)?.sql;
    if (typeof sql !== "string" || sql.replace(/\s+/g, " ").trim() !== expected) return name;
  }
}
