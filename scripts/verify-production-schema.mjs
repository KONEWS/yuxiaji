import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { initializedVersionsSql, libraryTriggersSql, remoteSchema, verifyOperationHistory } from "./operation-schema.mjs";
import { invalidSnapshotTrigger, versionFields } from "../app/lib/backup/snapshot-versions.ts";

const requiredColumns = {
  agent_operations: ["deletion_snapshot", "redact_after", "upload_confirmed_at", "upload_display_bytes", "upload_preview_bytes"],
  admin_account: ["last_totp_step"],
  library_versions: ["id", "media", "devices", "preferences", "airing"],
  user_state: ["background_transform_json", "tag_aliases_json"],
  user_devices: ["cover_offset_x", "cover_offset_y"],
  mcp_oauth_clients: ["client_id", "client_name", "redirect_uris_json", "created_at"],
  mcp_oauth_grants: ["id", "user_key", "client_id", "resource", "scopes_json", "created_at", "last_used_at", "revoked_at"],
  mcp_oauth_codes: ["code_hash", "grant_id", "client_id", "redirect_uri", "resource", "code_challenge", "scopes_json", "expires_at", "consumed_at"],
  mcp_oauth_tokens: ["token_hash", "grant_id", "client_id", "resource", "token_type", "scopes_json", "created_at", "expires_at", "used_at"],
};

const definitions = {
  "agent_operations.deletion_snapshot": "TEXT",
  "agent_operations.redact_after": "INTEGER",
  "agent_operations.upload_confirmed_at": "INTEGER",
  "agent_operations.upload_display_bytes": "INTEGER",
  "agent_operations.upload_preview_bytes": "INTEGER",
  "admin_account.last_totp_step": "INTEGER",
  "user_state.tag_aliases_json": "TEXT",
};

function checkColumns(tables, results) {
  for (const [index, table] of tables.entries()) {
    const actual = new Map(results[index].map(row => [row.name, row]));
    for (const column of requiredColumns[table]) {
      const name = table + "." + column;
      const field = actual.get(column);
      assert.ok(field, name + " missing");
      if (definitions[name]) {
        assert.ok(field.type?.toUpperCase() === definitions[name] && field.notnull === 0 && field.dflt_value === null,
          name + " must match its nullable migration definition");
      }
    }
  }
}

export async function verifyOAuthSchema(read = remoteSchema) {
  const tables = Object.keys(requiredColumns).filter(name => name.startsWith("mcp_oauth_"));
  const fields = await read(tables.map(table => "PRAGMA table_info('" + table + "');").join(" "));
  checkColumns(tables, fields);
}

async function verifyStorageIndexes(read) {
  // Preserve empty string literals before stripping SQL whitespace and identifier quotes.
  const definition = "replace(replace(replace(replace(replace(replace(replace(lower(trim(sql))," +
    "char(39)||char(39),'@'),char(34),''),char(96),''),'media_storage_links.',''),' ',''),char(10),''),char(13),'')";
  const indexes = {
    media_storage_links_archive_key_idx: "(user_key,media_id,provider,operation_key)whereoperation_key<>@",
    media_storage_links_location_idx: "(user_key,media_id,provider,path,url)wherepath<>@andurl<>@",
  };
  const checks = Object.entries(indexes).map(([name, suffix]) =>
    `SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='media_storage_links' AND name='${name}' ` +
    `AND ${definition}='createuniqueindex${name}onmedia_storage_links${suffix}';`);
  const results = await read(checks.join(" "));
  for (const [i, name] of Object.keys(indexes).entries()) {
    assert.equal(results[i]?.[0]?.name, name, name + " missing or mismatched unique index definition");
  }
}

const lookupMigration = "0037_import_upload_lookups.sql";
const slotMigration = "0038_agent_request_slots.sql";
const snapshotMigration = "0039_deletion_snapshot_lookup.sql";
const coverAliasMigration = "0040_backup_cover_aliases.sql";
const tableVersionMigration = "0041_backup_table_versions.sql";

async function verifyBackupVersions(read, columns, triggers) {
  for (const column of versionFields.filter(name => name.startsWith("backup_"))) {
    const field = columns.find(row => row.name === column);
    assert.ok(field?.type?.toUpperCase() === "TEXT" && field.notnull === 1 && field.dflt_value === "''",
      "library_versions." + column + " missing or mismatched definition");
  }
  const invalid = invalidSnapshotTrigger(triggers);
  assert.ok(!invalid, invalid + " missing or mismatched backup cache trigger");
  const [counts] = await read(initializedVersionsSql);
  assert.equal(counts[0]?.initialized, 1, "backup versions not initialized");
}

async function verifyAgentSlots(read) {
  const expected = readFileSync(new URL("../drizzle/" + slotMigration, import.meta.url), "utf8")
    .trim().replace("IF NOT EXISTS ", "").replace(/;$/, "").replace(/[\r\n\t ]/g, "");
  assert.ok(expected.endsWith("WITHOUTROWID"), "agent_request_slots must use its primary key for storage");
  const [rows] = await read("SELECT name FROM sqlite_master WHERE type='table' AND name='agent_request_slots' " +
    "AND replace(replace(replace(replace(sql,char(13),''),char(10),''),char(9),''),' ','')='" + expected + "';");
  assert.equal(rows.length, 1, "agent_request_slots missing or mismatched definition");
}

function lookupDefinitions(file, count) {
  const migration = readFileSync(new URL("../drizzle/" + file, import.meta.url), "utf8");
  const definitions = migration.split("--> statement-breakpoint").map(part => {
    const match = /^CREATE INDEX IF NOT EXISTS (`(\w+)` ON `\w+` [^;]+);$/.exec(part.trim());
    assert.ok(match, "Unexpected index definition in " + file);
    return { name: match[2], sql: "CREATE INDEX " + match[1] };
  });
  assert.equal(definitions.length, count, "Incomplete " + file);
  return definitions;
}

async function verifyLookupIndexes(read) {
  // PRAGMA index_info cannot distinguish expression keys or partial predicates.
  // SQLite stores these CREATE statements without IF NOT EXISTS or the final ';'.
  // Compare the checked-in definitions, preserving the case of JSON keys and literals.
  const definitions = [...lookupDefinitions(lookupMigration, 8), ...lookupDefinitions(coverAliasMigration, 1)];
  const expected = definitions.map(item => "'" + item.sql.replaceAll("'", "''") + "'").join(",");
  const [indexes, restored, columns] = await read(
    "SELECT name FROM sqlite_master WHERE type='index' AND sql IN (" + expected + "); " +
    "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='restored_cover_hashes' " +
    "AND name='restored_cover_hash_lookup' AND lower(sql) NOT GLOB '*where*'; " +
    "PRAGMA index_info('restored_cover_hash_lookup');",
  );
  for (const { name } of definitions) {
    assert.ok(indexes.some(row => row.name === name), name + " missing or mismatched index definition");
  }
  // The restore lookup explicitly uses INDEXED BY on the existing 0028 index.
  assert.equal(restored.length, 1, "restored_cover_hash_lookup missing or partial");
  assert.deepEqual(columns.map(row => row.name), ["user_key", "source_hash"], "restored_cover_hash_lookup mismatch");
}

export async function verifyProductionSchema(read = remoteSchema) {
  await verifyOperationHistory(false, read);
  const tables = Object.keys(requiredColumns);
  const sql = tables.map(table => "PRAGMA table_info('" + table + "');").join(" ");
  const results = await read(sql + " PRAGMA index_info('user_subjects_user_updated_idx'); PRAGMA index_info('agent_operations_user_upload_idx');");
  assert.equal(results.length, tables.length + 2);
  checkColumns(tables, results);
  assert.deepEqual(results.at(-2).map(row => row.name), ["user_key", "updated_at"]);
  assert.deepEqual(results.at(-1).map(row => row.name), ["user_key", "upload_confirmed_at"], "agent_operations_user_upload_idx mismatch");
  // Protect the case-sensitive action literal before normalizing SQL and identifier quotes.
  const operationIndexSql = "replace(replace(replace(replace(replace(replace(" +
    "lower(trim(replace(sql,'''upload''','@'))),char(34),''),char(96),'')," +
    "'agent_operations.',''),' ',''),char(10),''),char(13),'')";
  const [ledger, triggers, uploadIndexes, redactIndexes, snapshotIndexes] = await read(
    `SELECT name FROM d1_migrations WHERE name LIKE '003%' OR name IN ('${coverAliasMigration}','${tableVersionMigration}'); ` +
    `${libraryTriggersSql}; ` +
    "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='agent_operations' AND name='agent_operations_user_upload_idx' " +
    "AND " + operationIndexSql + " GLOB '*whereupload_confirmed_atisnotnull'; " +
    "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='agent_operations' AND name='agent_operations_redact_idx' " +
    "AND " + operationIndexSql + "='createindexagent_operations_redact_idxonagent_operations" +
    "(redact_after,id,status_code,action,retry_safe)whereredact_afterisnotnull" +
    "andstatus_codebetween200and499andaction<>@andretry_safe=0'; " +
    "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='agent_operations' AND name='agent_operations_snapshot_idx' " +
    "AND " + operationIndexSql + "='createindexagent_operations_snapshot_idxonagent_operations(user_key,id)wheredeletion_snapshotisnotnull';",
  );
  assert.equal(uploadIndexes.length, 1, "agent_operations_user_upload_idx filter mismatch");
  for (const file of [
    "0031_operation_retention.sql", "0032_totp_step.sql", "0033_tag_aliases.sql",
    "0034_agent_upload_usage.sql", "0035_storage_archive_uniqueness.sql", "0036_receipt_redact_index.sql",
    lookupMigration, slotMigration, snapshotMigration, coverAliasMigration, tableVersionMigration,
  ]) {
    assert.ok(ledger.some(row => row.name === file), file + " migration not recorded");
  }
  await verifyStorageIndexes(read);
  assert.equal(redactIndexes.length, 1, "agent_operations_redact_idx missing or mismatched partial index definition");
  await verifyLookupIndexes(read);
  await verifyAgentSlots(read);
  assert.equal(snapshotIndexes.length, 1, "agent_operations_snapshot_idx missing or mismatched partial index definition");
  for (const table of ["user_subjects", "user_subject_images", "media_storage_links", "user_devices", "user_state", "anime_airing_schedule"]) {
    for (const op of ["insert", "update", "delete"]) {
      assert.ok(triggers.some(row => row.name === "library_version_" + table + "_" + op), table + " missing " + op + " cache trigger");
    }
  }
  await verifyBackupVersions(read, results[tables.indexOf("library_versions")], triggers);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await verifyProductionSchema();
  console.log("Verified D1 recovery, receipt expiry, import, upload and backup cover indexes, operation retention, upload usage, storage uniqueness, TOTP, OAuth, tag aliases, background, cover, backup versions, cache columns, indexes and triggers before deployment.");
}
