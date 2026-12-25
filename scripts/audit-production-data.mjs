import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { MAX_ALIAS_LENGTH, MAX_TAG_ALIASES } from "../app/lib/tag-aliases.ts";

// Only static SQL fragments. No supplied SQL, owner, identifiers or filter arguments.
const whitespace = "char(9,10,11,12,13,32,160,12288)";
const blank = column => `(typeof(${column}) <> 'text' OR trim(${column},${whitespace}) = '')`;
const integer = (column, min = 0, max = Number.MAX_SAFE_INTEGER) =>
  `(typeof(${column}) <> 'integer' OR ${column} NOT BETWEEN ${min} AND ${max})`;
const number = (column, min, max) =>
  `(typeof(${column}) NOT IN ('integer','real') OR ${column} NOT BETWEEN ${min} AND ${max})`;
const optional = (column, invalid) => `(${column} IS NOT NULL AND ${invalid})`;
const timestamp = column => integer(column, 0, 8640000000000000);
const invalidHash = column => `(typeof(${column}) <> 'text' OR length(${column}) <> 64 OR ${column} GLOB '*[^0-9a-fA-F]*')`;

// json_type throws for malformed JSON. CASE short-circuits even when a row is damaged.
// Match site-backup-data.ts: plain legacy tags are allowed, broken arrays are not.
const tagText = column => `(typeof(${column}) = 'text' AND NOT json_valid(${column})
  AND substr(ltrim(${column},${whitespace}),1,1) NOT IN ('[','{',char(34)))`;
const invalidJson = (column, shape, tags = false) =>
  `(CASE WHEN typeof(${column}) <> 'text' THEN 1 WHEN json_valid(${column}) THEN json_type(${column}) <> '${shape}'
    ELSE ${tags ? "NOT " + tagText(column) : "1"} END)`;

// Match validAliasName (JS trim and UTF-16 code units). Only strings near
// the limit can need the bounded supplementary-character count.
const aliasSpaces = "char(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279)";
const invalidAliasName = name => `(length(${name}) NOT BETWEEN 1 AND ${MAX_ALIAS_LENGTH}
  OR trim(${name},${aliasSpaces}) <> ${name}
  OR CASE WHEN length(${name}) BETWEEN ${MAX_ALIAS_LENGTH / 2 + 1} AND ${MAX_ALIAS_LENGTH} THEN
    length(${name}) + (WITH RECURSIVE pos(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM pos WHERE i<${MAX_ALIAS_LENGTH})
      SELECT count(*) FROM pos WHERE unicode(substr(${name},i,1)) > 65535) > ${MAX_ALIAS_LENGTH}
    ELSE 0 END)`;
// Guard every JSON operation on untrusted text. Only the aggregate number
// of affected state rows leaves D1, never the aliases themselves.
const invalidAliases = `CASE
  WHEN tag_aliases_json IS NULL THEN 0
  WHEN ${invalidJson("tag_aliases_json", "array")} THEN 1
  WHEN json_array_length(tag_aliases_json) > ${MAX_TAG_ALIASES} THEN 1
  WHEN EXISTS (SELECT 1 FROM json_each(tag_aliases_json) AS pair WHERE CASE
    WHEN pair.type <> 'array' THEN 1
    WHEN json_array_length(pair.value) <> 2 THEN 1
    WHEN json_type(pair.value,'$[0]') <> 'text' OR json_type(pair.value,'$[1]') <> 'text' THEN 1
    ELSE json_extract(pair.value,'$[0]') = json_extract(pair.value,'$[1]')
      OR ${invalidAliasName("json_extract(pair.value,'$[0]')")}
      OR ${invalidAliasName("json_extract(pair.value,'$[1]')")} END) THEN 1
  ELSE json_array_length(tag_aliases_json) <> (SELECT count(DISTINCT json_extract(pair.value,'$[0]'))
    FROM json_each(tag_aliases_json) AS pair) END`;

// Each subquery returns exactly one row, including on empty tables. Keeping a
// single outer SELECT gives all counters the same snapshot and no raw resultsets.
function group(from, review, baseline = {}) {
  const counts = Object.entries({ ...review, ...baseline }).map(([name, condition]) =>
    `count(*)${condition ? " FILTER (WHERE " + condition + ")" : ""} AS ${name}`);
  return { sql: `(SELECT ${counts.join(",\n")} FROM ${from})`, review: Object.keys(review), baseline: Object.keys(baseline) };
}

const groups = [
  // 0030 creates this singleton even before the first media write.
  group("library_versions WHERE id=1", {}, { versionRows: null }),
  // D1 limits each compound SELECT to five terms. User state is optional and
  // the configured owner is a Worker binding, not the administrator username.
  group(`(SELECT user_key FROM (
      SELECT user_key FROM user_subjects UNION SELECT user_key FROM user_subject_images
      UNION SELECT user_key FROM media_storage_links UNION SELECT user_key FROM user_devices)
    UNION SELECT user_key FROM user_state UNION SELECT user_key FROM restored_cover_hashes
    UNION SELECT user_key FROM agent_operations)`, {
    invalidOwnerKeys: `${blank("user_key")} OR user_key <> trim(user_key,${whitespace})`,
  }, { ownerDomains: null }),

  group("user_subjects", {
    mediaIdentity: `${integer("id", 1)} OR ${blank("title")} OR ${optional("subject_id", integer("subject_id"))}`,
    mediaType: "type NOT IN ('anime','movie','tv','game','light_novel','manga','music','visual','video','book','novel')",
    mediaStatus: "status NOT IN ('watching','wish','finished','library','dropped')",
    mediaProgress: `${integer("progress")} OR ${integer("total")}`,
    mediaRating: `(${optional("score", integer("score", 0, 10))} OR ${optional("global_score", number("global_score", 0, 10))})`,
    mediaFlags: integer("anime_song", 0, 1),
    mediaTagsJson: `${invalidJson("tags", "array", true)} OR ${invalidJson("character_tags", "array", true)}`,
    mediaMetadataJson: invalidJson("metadata", "object"),
    mediaUpdatedAt: timestamp("updated_at"),
  }, {
    mediaRows: null,
    mediaLegacyTags: `${tagText("tags")} OR ${tagText("character_tags")}`,
    mediaLegacyTypes: "type IN ('book','novel')",
    mediaProgressAboveTotal: "total > 0 AND progress > total",
  }),

  group("user_subject_images i LEFT JOIN user_subjects s ON s.id=i.subject_id", {
    orphanImages: "s.id IS NULL",
    crossOwnerImages: "s.id IS NOT NULL AND i.user_key IS NOT s.user_key",
    nonGalleryImages: "s.id IS NOT NULL AND i.user_key=s.user_key AND s.type <> 'visual'",
    imageFields: `${integer("i.id", 1)} OR ${blank("i.thumbnail")} OR ${integer("i.sort_order")} OR ${integer("i.is_cover", 0, 1)}`,
    imageDimensions: `${optional("i.width", integer("i.width", 0, 100000))} OR ${optional("i.height", integer("i.height", 0, 100000))}`,
    imageDates: `${timestamp("i.created_at")} OR ${timestamp("i.updated_at")}`,
  }, { imageRows: null }),
  group(`(SELECT count(*) AS n, count(DISTINCT thumbnail) AS addresses,
    count(*) FILTER (WHERE is_cover=1) AS covers FROM user_subject_images GROUP BY user_key,subject_id)`, {
    duplicateImageGroups: "n > addresses",
    multipleCoverGroups: "covers > 1",
    overLimitImageGroups: "n > 60",
  }, { noCoverGroups: "covers = 0" }),

  group("media_storage_links l LEFT JOIN user_subjects s ON s.id=l.media_id", {
    orphanLinks: "s.id IS NULL",
    crossOwnerLinks: "s.id IS NOT NULL AND l.user_key IS NOT s.user_key",
    storageLocation: `${blank("l.provider")} OR (${blank("l.url")} AND ${blank("l.path")})`,
    storageState: "l.state NOT IN ('linked','verified','uncertain','failed')",
    storageFields: `${integer("l.id", 1)} OR ${integer("l.is_primary", 0, 1)}
      OR ${optional("l.object_count", integer("l.object_count"))} OR ${optional("l.total_bytes", integer("l.total_bytes"))}`,
    storageManifest: `l.manifest_sha256 <> '' AND ${invalidHash("l.manifest_sha256")}`,
    storageDates: `${timestamp("l.created_at")} OR ${timestamp("l.updated_at")} OR ${optional("l.verified_at", timestamp("l.verified_at"))}`,
  }, { storageRows: null }),
  group(`(SELECT count(*) AS n, count(*) FILTER (WHERE is_primary=1) AS primaries
    FROM media_storage_links GROUP BY user_key,media_id)`, {
    multiplePrimaryGroups: "primaries > 1",
    overLimitStorageGroups: "n > 12",
  }, { noPrimaryGroups: "primaries = 0" }),
  group(`(SELECT count(*) FILTER (WHERE state='verified' AND manifest_sha256 <> '') AS verified
    FROM media_storage_links WHERE operation_key <> ''
    GROUP BY user_key,media_id,provider,operation_key HAVING count(*) > 1)`,
  { repeatedArchiveKeys: null }, { repeatedUnverifiedKeys: "verified = 0" }),
  group(`(SELECT path,url FROM media_storage_links GROUP BY user_key,media_id,provider,path,url
    HAVING count(*) > 1)`, { repeatedArchiveLocations: "path <> '' AND url <> ''" }, { repeatedStorageLocations: null }),

  group("user_devices", {
    deviceIdentity: `${integer("id", 1)} OR ${blank("name")} OR ${blank("category")}`,
    deviceStatus: "status NOT IN ('active','backup','retired')",
    deviceAmount: optional("price", number("price", 0, Number.MAX_SAFE_INTEGER)),
    deviceRating: optional("rating", integer("rating", 0, 10)),
    deviceFraming: `${integer("cover_position_x", 0, 100)} OR ${integer("cover_position_y", 0, 100)}
      OR ${integer("cover_zoom", 25, 500)} OR ${number("cover_offset_x", -50, 50)} OR ${number("cover_offset_y", -50, 50)}`,
    deviceTagsJson: invalidJson("tags", "array", true),
    deviceUpdatedAt: timestamp("updated_at"),
  }, { deviceRows: null, deviceLegacyTags: tagText("tags") }),
  group("user_state", {
    tagAliasesJson: invalidAliases,
    preferenceArrays: ["collections_json", "bangumi_sync_types_json", "media_order_json"]
      .map(column => invalidJson(column, "array")).join(" OR "),
    preferenceObjects: ["sync_settings_json", "device_subcategories_json", "device_category_labels_json",
      "visual_subtype_labels_json", "video_subtype_labels_json", "background_transform_json"]
      .map(column => invalidJson(column, "object")).join(" OR "),
    preferenceFields: `${number("softness", 0, 100)} OR ${number("background_version", 0, Number.MAX_SAFE_INTEGER)} OR ${timestamp("updated_at")}`,
  }, { preferenceRows: null }),
  group("anime_airing_schedule", {
    scheduleFields: `${integer("id", 1)} OR ${integer("weekday", 1, 7)} OR ${optional("next_episode", integer("next_episode"))}`,
    scheduleMetadataJson: invalidJson("metadata", "object"),
    scheduleDates: `${timestamp("last_checked")} OR ${timestamp("created_at")} OR ${timestamp("updated_at")} OR ${optional("next_air_at", timestamp("next_air_at"))}`,
  }, { scheduleRows: null }),
  group("restored_cover_hashes", {
    restoredCoverFields: `${blank("image")} OR ${invalidHash("source_hash")}`,
  }, { restoredCoverRows: null }),
  group("agent_operations", {
    uploadReceiptFields: `(upload_confirmed_at IS NOT NULL OR upload_display_bytes IS NOT NULL OR upload_preview_bytes IS NOT NULL)
      AND (action <> 'upload' OR resource NOT IN ('gallery_asset','music_cover') OR status_code NOT BETWEEN 200 AND 299
        OR ${timestamp("upload_confirmed_at")} OR ${integer("upload_display_bytes", 1)} OR ${integer("upload_preview_bytes")})`,
    operationFields: `${integer("status_code", 100, 599)} OR ${integer("retry_safe", 0, 1)}`,
    operationReceiptJson: "typeof(response_json) <> 'text' OR NOT json_valid(response_json)",
    deletionSnapshotJson: `deletion_snapshot IS NOT NULL AND CASE WHEN resource='tags'
      THEN ${invalidJson("deletion_snapshot", "array")} ELSE ${invalidJson("deletion_snapshot", "object")} END`,
  }, { operationRows: null }),
];

const baseline = groups.flatMap(g => g.baseline);
const review = groups.flatMap(g => g.review);
const names = [...baseline, ...review];
const sql = `SELECT ${names.join(",")} FROM ${groups.map(g => g.sql).join("\nCROSS JOIN ")}`;
const bin = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url));

export async function auditProductionData(execute = promisify(execFile)) {
  let stdout;
  try {
    ({ stdout } = await execute(process.execPath, [
      bin, "d1", "execute", "yuexiaji-db", "--remote", "--config", "wrangler.jsonc", "--command", sql, "--json",
    ], { encoding: "utf8", timeout: 60000, windowsHide: true, maxBuffer: 256 * 1024 }));
  } catch {
    // Wrangler errors may include SQL, account details and raw response data.
    return { status: "incomplete", reason: "wrangler" };
  }
  const incomplete = { status: "incomplete", reason: "result" };
  let result;
  try { result = JSON.parse(stdout); } catch { return incomplete; }
  if (!Array.isArray(result) || result.length !== 1) return incomplete;
  const [statement] = result;
  if (statement?.success !== true || statement.error || statement.errors?.length ||
      statement.meta?.changed_db || (statement.meta?.rows_written ?? 0) !== 0 ||
      !Array.isArray(statement.results) || statement.results.length !== 1) return incomplete;
  const [row] = statement.results;
  if (!row || Object.keys(row).length !== names.length ||
      !names.every(name => Number.isSafeInteger(row[name]) && row[name] >= 0)) return incomplete;
  if (row.versionRows !== 1 || row.mediaRows < 1 || row.ownerDomains < 1) {
    return { status: "incomplete", reason: "baseline" };
  }
  const pick = keys => Object.fromEntries(keys.map(key => [key, row[key]]));
  const flagged = row.ownerDomains > 1 || review.some(key => row[key] > 0);
  return { status: flagged ? "review" : "ok", baseline: pick(baseline), review: pick(review) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report = process.argv.length === 2 ? await auditProductionData() : { status: "incomplete", reason: "arguments" };
  console.log(JSON.stringify(report));
  if (report.status === "incomplete") process.exitCode = 1;
}
