import { sql, type SQLWrapper } from "drizzle-orm";
import { index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

/** Original upload hashes for restored display images, scoped by owner and immutable URL. */
export const restoredCoverHashes = sqliteTable("restored_cover_hashes", {
  userKey: text("user_key").notNull(),
  image: text("image").notNull(),
  sourceHash: text("source_hash").notNull(),
}, table => [
  primaryKey({ columns: [table.userKey, table.image, table.sourceHash] }),
  index("restored_cover_hash_lookup").on(table.userKey, table.sourceHash),
]);

// Single-admin installation. SQLite triggers advance these opaque tokens in
// the same transaction as each change, including Agent writes and restores.
export const libraryVersions = sqliteTable("library_versions", {
  id: integer("id").primaryKey(),
  media: text("media").notNull(),
  devices: text("devices").notNull(),
  preferences: text("preferences").notNull(),
  airing: text("airing").notNull(),
  // The browser's media and airing tokens span multiple tables. Scheduled
  // snapshots can reuse a table only when that table itself is unchanged.
  backupSubjects: text("backup_subjects").notNull().default(""),
  backupImages: text("backup_images").notNull().default(""),
  backupLinks: text("backup_links").notNull().default(""),
  backupAiring: text("backup_airing").notNull().default(""),
});

export const userState = sqliteTable("user_state", {
  userKey: text("user_key").primaryKey(),
  animeJson: text("anime_json").notNull(),
  collectionsJson: text("collections_json").notNull().default("[]"),
  bangumiSyncTypesJson: text("bangumi_sync_types_json").notNull().default("[]"),
  syncSettingsJson: text("sync_settings_json").notNull().default('{"bangumi":{"cover":true,"title":false,"overview":false,"score":true},"vndb":{"cover":true,"title":false,"overview":false,"score":true}}'),
  mediaOrderJson: text("media_order_json").notNull().default("[]"),
  deviceSubcategoriesJson: text("device_subcategories_json").notNull().default("{}"),
  deviceCategoryLabelsJson: text("device_category_labels_json").notNull().default("{}"),
  visualSubtypeLabelsJson: text("visual_subtype_labels_json").notNull().default("{}"),
  videoSubtypeLabelsJson: text("video_subtype_labels_json").notNull().default("{}"),
  // NULL distinguishes an installation with no cloud aliases from an intentional reset.
  tagAliasesJson: text("tag_aliases_json"),
  avatarImage: text("avatar_image").notNull().default(""),
  openClawUrl: text("openclaw_url").notNull().default(""),
  openClawAgent: text("openclaw_agent").notNull().default("hikari"),
  font: text("font").notNull().default("modern"),
  softness: integer("softness").notNull().default(72),
  backgroundVersion: integer("background_version").notNull().default(0),
  backgroundTransformJson: text("background_transform_json").notNull().default("{}"),
  primaryColor: text("primary_color").notNull().default("#66CCFF"),
  accentColor: text("accent_color").notNull().default("#8B8CD8"),
  titleMode: text("title_mode").notNull().default("cn"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

// A normalized image hash can be sought directly. Keep unusual legacy JSON
// (escaped/duplicate keys or values requiring JS trim/slice) in the empty-key
// bucket for an exact parse. Missing hashes yield NULL and are not candidates.
export function galleryHashKey(metadata: SQLWrapper) {
  const hash = sql`(${metadata} ->> '$.imageHash')`;
  return sql<string>`CASE WHEN NOT json_valid(${metadata}) OR ${metadata} GLOB '*\\u*' OR ${metadata} GLOB '*"imageHash"*"imageHash"*' THEN '' WHEN length(${hash}) > 128 OR ${hash} GLOB '*[^a-zA-Z0-9_-]*' THEN '' ELSE ${hash} END`;
}

/**
 * 媒体收藏条目（user_subjects）。
 * `type` 支持 9 大分类：
 *   anime        动画
 *   movie        电影
 *   tv           电视剧
 *   game         游戏
 *   light_novel  书籍（兼容既有轻小说记录）
 *   manga        漫画
 *   music        音乐
 *   visual       画廊视觉收藏
 *   video        视频元数据收藏
 * 媒体记录以该表为规范化主数据；user_state.anime_json 仅作为旧 schema 的
 * 非管理兼容列保留，状态 API 不再读取或写入媒体快照。
 */
export const userSubjects = sqliteTable(
  "user_subjects",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userKey: text("user_key").notNull(),
    type: text("type").notNull(), // anime | movie | tv | game | light_novel | manga | music | visual | video
    subjectId: integer("subject_id"),
    title: text("title").notNull(),
    jp: text("jp").notNull().default(""),
    note: text("note").notNull().default(""),
    progress: integer("progress").notNull().default(0),
    total: integer("total").notNull().default(12),
    status: text("status").notNull().default("watching"),
    kind: text("kind").notNull().default("coral"),
    score: integer("score"),
    next: text("next"),
    image: text("image"),
    globalScore: real("global_score"),
    source: text("source").notNull().default("manual"), // bangumi | vndb | manual | local
    collection: text("collection").notNull().default(""),
    tags: text("tags").notNull().default("[]"),
    musicAlbum: text("music_album").notNull().default(""),
    musicArtist: text("music_artist").notNull().default(""),
    lyricist: text("lyricist").notNull().default(""),
    composer: text("composer").notNull().default(""),
    animeSong: integer("anime_song", { mode: "boolean" }).notNull().default(false),
    visualSubtype: text("visual_subtype").notNull().default("other"),
    videoSubtype: text("video_subtype").notNull().default("other"),
    thumbnail: text("thumbnail").notNull().default(""),
    sourceUrl: text("source_url").notNull().default(""),
    pixivPid: text("pixiv_pid").notNull().default(""),
    author: text("author").notNull().default(""),
    twitterSource: text("twitter_source").notNull().default(""),
    characterTags: text("character_tags").notNull().default("[]"),
    metadata: text("metadata").notNull().default("{}"),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("user_subjects_user_updated_idx").on(table.userKey, table.updatedAt),
    index("user_subjects_user_type_idx").on(table.userKey, table.type),
    index("user_subjects_image_owner_idx").on(table.image, table.userKey)
      .where(sql`${table.image} IS NOT NULL`),
    index("user_subjects_visual_source_idx").on(table.sourceUrl, table.userKey)
      .where(sql`${table.type} = 'visual' AND ${table.sourceUrl} <> ''`),
    index("user_subjects_visual_twitter_idx").on(table.twitterSource, table.userKey)
      .where(sql`${table.type} = 'visual' AND ${table.twitterSource} <> ''`),
    index("user_subjects_visual_pixiv_idx").on(table.pixivPid, table.userKey)
      .where(sql`${table.type} = 'visual' AND ${table.pixivPid} <> ''`),
    index("user_subjects_visual_hash_idx").on(galleryHashKey(sql.identifier(table.metadata.name)), table.userKey)
      .where(sql`${table.type} = 'visual'`),
  ],
);

/**
 * Images owned by a visual gallery entry. `user_subjects.thumbnail` remains
 * the compatibility/main-cover field; this table is the normalized source of
 * truth for galleries that contain more than one image.
 */
export const userSubjectImages = sqliteTable(
  "user_subject_images",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userKey: text("user_key").notNull(),
    subjectId: integer("subject_id").notNull().references(() => userSubjects.id, { onDelete: "cascade" }),
    thumbnail: text("thumbnail").notNull(),
    sourceUrl: text("source_url").notNull().default(""),
    imageHash: text("image_hash").notNull().default(""),
    sortOrder: integer("sort_order").notNull().default(0),
    isCover: integer("is_cover", { mode: "boolean" }).notNull().default(false),
    width: integer("width"),
    height: integer("height"),
    mime: text("mime").notNull().default(""),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("user_subject_images_user_idx").on(table.userKey),
    index("user_subject_images_hash_owner_idx").on(table.imageHash, table.userKey),
    index("user_subject_images_subject_order_idx").on(table.subjectId, table.sortOrder),
    uniqueIndex("user_subject_images_subject_thumbnail_idx").on(table.subjectId, table.thumbnail),
  ],
);

/** Provider-neutral locations where a media entry can be accessed. */
export const mediaStorageLinks = sqliteTable(
  "media_storage_links",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userKey: text("user_key").notNull(),
    mediaId: integer("media_id").notNull().references(() => userSubjects.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    label: text("label").notNull().default(""),
    url: text("url").notNull().default(""),
    path: text("path").notNull().default(""),
    isPrimary: integer("is_primary", { mode: "boolean" }).notNull().default(false),
    note: text("note").notNull().default(""),
    state: text("state").notNull().default("linked"),
    operationKey: text("operation_key").notNull().default(""),
    objectCount: integer("object_count"),
    totalBytes: integer("total_bytes"),
    manifestSha256: text("manifest_sha256").notNull().default(""),
    verifiedAt: integer("verified_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("media_storage_links_user_idx").on(table.userKey),
    index("media_storage_links_media_idx").on(table.userKey, table.mediaId),
    // Foreign-key cascades and bulk reconciliation also look up the parent ID alone.
    index("media_storage_links_parent_idx").on(table.mediaId),
    index("media_storage_links_provider_path_lookup_idx").on(table.userKey, table.mediaId, table.provider, table.path),
    uniqueIndex("media_storage_links_archive_key_idx")
      .on(table.userKey, table.mediaId, table.provider, table.operationKey)
      .where(sql`${table.operationKey} <> ''`),
    uniqueIndex("media_storage_links_location_idx")
      .on(table.userKey, table.mediaId, table.provider, table.path, table.url)
      .where(sql`${table.path} <> '' AND ${table.url} <> ''`),
    uniqueIndex("media_storage_links_primary_idx")
      .on(table.userKey, table.mediaId)
      .where(sql`${table.isPrimary} = 1`),
  ],
);

/**
 * 装备库（user_devices）。
 * `category` 4 大类：
 *   audio               音频
 *   gaming_wearable     游戏穿戴
 *   pc_hardware         电脑硬件
 *   mobile_accessories  移动配件
 * `status`：active（在役）/ backup（备用）/ retired（退役）
 * `price` 为入手价，`currency` 默认 CNY；`purchaseDate` 为入手日期（YYYY-MM-DD）。
 * `receiptImage` 为购买凭证截图地址；`tags` 以 JSON 数组字符串存储（如平头塞/3DoF/LDAC）。
 */
export const userDevices = sqliteTable(
  "user_devices",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userKey: text("user_key").notNull(),
    name: text("name").notNull(),
    category: text("category").notNull(), // audio | gaming_wearable | pc_hardware | mobile_accessories
    subCategory: text("sub_category").notNull().default(""),
    status: text("status").notNull().default("active"), // active | backup | retired
    price: real("price"),
    currency: text("currency").notNull().default("CNY"),
    purchaseDate: text("purchase_date"),
    receiptImage: text("receipt_image"),
    coverImage: text("cover_image"),
    coverPositionX: integer("cover_position_x").notNull().default(50),
    coverPositionY: integer("cover_position_y").notNull().default(50),
    coverZoom: integer("cover_zoom").notNull().default(100),
    coverOffsetX: real("cover_offset_x").notNull().default(0),
    coverOffsetY: real("cover_offset_y").notNull().default(0),
    tags: text("tags").notNull().default("[]"),
    rating: integer("rating"),
    review: text("review").notNull().default(""),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("user_devices_user_key_idx").on(table.userKey),
    index("user_devices_user_category_idx").on(table.userKey, table.category),
    index("user_devices_user_status_idx").on(table.userKey, table.status),
  ],
);

// SQLite matches expression indexes structurally. Use the same expression and
// fixed eligibility predicate in the index and in both upload lookups.
export function uploadReceiptHash(response: SQLWrapper) {
  return sql<string>`CASE WHEN json_valid(${response}) THEN ${response} ->> '$.imageHash' END`;
}

export function successfulImageUpload(row: { action: SQLWrapper; resource: SQLWrapper; statusCode: SQLWrapper }) {
  return sql`${row.action} = 'upload' AND ${row.resource} IN ('music_cover', 'gallery_asset') AND ${row.statusCode} >= 200 AND ${row.statusCode} < 300`;
}

// Static SQL shared by the backup lookup and its partial expression index.
// Preserve the legacy inclusive status range and image-before-thumbnail precedence.
export const coverReceiptFilter = "action = 'upload' AND resource IN ('music_cover', 'gallery_asset') AND status_code BETWEEN 200 AND 299";
// Drizzle Kit splits expression keys on commas. CASE keeps this a single key.
export const coverReceiptUrl = "CASE WHEN NOT json_valid(response_json) THEN NULL " +
  "WHEN response_json ->> '$.image' IS NULL THEN response_json ->> '$.thumbnailUrl' ELSE response_json ->> '$.image' END";
export const coverVersionPrefix = "/api/media-assets?v=";
// New uploads already have a unique lookup key (their operation ID). Only
// reused and legacy local URLs need a second path. A GLOB prefix here can
// make SQLite choose a range scan over the exact URL when data is skewed.
export const coverAliasFilter = `${coverReceiptFilter} AND ${coverReceiptUrl} <> '${coverVersionPrefix}' || id AND instr(${coverReceiptUrl}, '/api/media-assets?') = 1`;

/**
 * OpenClaw Agent 操作审计与幂等记录。
 * 所有 Agent 写入都保留 source=openclaw、Agent 名称和请求幂等键。
 */
export const agentOperations = sqliteTable(
  "agent_operations",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userKey: text("user_key").notNull(),
    source: text("source").notNull().default("openclaw"),
    agent: text("agent").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    requestHash: text("request_hash"),
    retrySafe: integer("retry_safe", { mode: "boolean" }).notNull().default(false),
    startedAt: integer("started_at", { mode: "timestamp_ms" }),
    resource: text("resource").notNull(),
    action: text("action").notNull(),
    resourceId: integer("resource_id"),
    statusCode: integer("status_code").notNull().default(200),
    responseJson: text("response_json").notNull().default("{}"),
    deletionSnapshot: text("deletion_snapshot"),
    redactAfter: integer("redact_after", { mode: "timestamp_ms" }),
    // Only newly stored images receive these fields in the final receipt update.
    uploadConfirmedAt: integer("upload_confirmed_at", { mode: "timestamp_ms" }),
    uploadDisplayBytes: integer("upload_display_bytes"),
    uploadPreviewBytes: integer("upload_preview_bytes"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    uniqueIndex("agent_operations_idempotency_idx").on(table.userKey, table.agent, table.idempotencyKey),
    index("agent_operations_user_created_idx").on(table.userKey, table.createdAt),
    index("agent_operations_snapshot_idx").on(table.userKey, table.id)
      .where(sql`${table.deletionSnapshot} IS NOT NULL`),
    index("agent_operations_image_hash_idx")
      .on(uploadReceiptHash(sql.identifier(table.responseJson.name)), table.userKey, table.resource)
      .where(successfulImageUpload(table)),
    index("agent_operations_cover_alias_idx")
      .on(table.userKey, sql.raw(coverReceiptUrl))
      .where(sql.raw(coverAliasFilter)),
    index("agent_operations_user_upload_idx").on(table.userKey, table.uploadConfirmedAt)
      .where(sql`${table.uploadConfirmedAt} IS NOT NULL`),
    // Match the expiry batch's ORDER BY even when many deadlines coincide.
    // Keep ineligible receipts out of the index and cover all remaining checks.
    index("agent_operations_redact_idx")
      .on(table.redactAfter, table.id, table.statusCode, table.action, table.retrySafe)
      .where(sql`${table.redactAfter} IS NOT NULL AND ${table.statusCode} BETWEEN 200 AND 499 AND ${table.action} <> 'upload' AND ${table.retrySafe} = 0`),
  ],
);

/** The single web administrator account. There is intentionally no user table. */
export const adminAccount = sqliteTable("admin_account", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  username: text("username").notNull(),
  passwordHash: text("password_hash").notNull(),
  totpSecret: text("totp_secret").notNull().default(""),
  lastTotpStep: integer("last_totp_step"),
  twoFactorEnabled: integer("two_factor_enabled", { mode: "boolean" }).notNull().default(false),
  backupCodes: text("backup_codes").notNull().default("[]"),
  sessionDuration: integer("session_duration").notNull().default(2592000),
  mustChangePassword: integer("must_change_password", { mode: "boolean" }).notNull().default(false),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
}, (table) => [uniqueIndex("admin_account_username_idx").on(table.username)]);

/** Browser sessions. Pending rows are short-lived 2FA challenges, not usable sessions. */
export const adminSessions = sqliteTable("admin_sessions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  sessionTokenHash: text("session_token_hash").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  lastUsedAt: integer("last_used_at", { mode: "timestamp_ms" }).notNull(),
  userAgent: text("user_agent").notNull().default(""),
  deviceName: text("device_name").notNull().default(""),
  ip: text("ip").notNull().default(""),
  pending: integer("pending", { mode: "boolean" }).notNull().default(false),
}, (table) => [
  index("admin_sessions_token_idx").on(table.sessionTokenHash),
  index("admin_sessions_expires_idx").on(table.expiresAt),
]);

export const adminAuthLogs = sqliteTable("admin_auth_logs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  event: text("event").notNull(),
  username: text("username").notNull().default(""),
  sessionId: integer("session_id"),
  ip: text("ip").notNull().default(""),
  userAgent: text("user_agent").notNull().default(""),
  metadata: text("metadata").notNull().default("{}"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
}, (table) => [index("admin_auth_logs_event_created_idx").on(table.event, table.createdAt)]);

// Short-lived pre-dispatch reservations only. Migration 0038 uses WITHOUT
// ROWID so the time-ordered primary key is also the only storage tree.
export const agentRequestSlots = sqliteTable("agent_request_slots", {
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  requestId: text("request_id").notNull(),
  ip: text("ip").notNull(),
  username: text("username").notNull(),
}, table => [primaryKey({ columns: [table.createdAt, table.requestId] })]);

/** Public OAuth clients can request consent, but registration grants no access. */
export const mcpOAuthClients = sqliteTable("mcp_oauth_clients", {
  clientId: text("client_id").primaryKey(),
  clientName: text("client_name").notNull(),
  redirectUrisJson: text("redirect_uris_json").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

/** A content-only consent grant belongs to the configured singleton owner. */
export const mcpOAuthGrants = sqliteTable("mcp_oauth_grants", {
  id: text("id").primaryKey(),
  userKey: text("user_key").notNull(),
  clientId: text("client_id").notNull().references(() => mcpOAuthClients.clientId),
  resource: text("resource").notNull(),
  scopesJson: text("scopes_json").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  lastUsedAt: integer("last_used_at", { mode: "timestamp_ms" }),
  revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
}, (table) => [index("mcp_oauth_grants_owner_idx").on(table.userKey, table.createdAt)]);

/** Only hashes of one-time authorization codes are stored. */
export const mcpOAuthCodes = sqliteTable("mcp_oauth_codes", {
  codeHash: text("code_hash").primaryKey(),
  grantId: text("grant_id").notNull().references(() => mcpOAuthGrants.id, { onDelete: "cascade" }),
  clientId: text("client_id").notNull().references(() => mcpOAuthClients.clientId),
  redirectUri: text("redirect_uri").notNull(),
  resource: text("resource").notNull(),
  codeChallenge: text("code_challenge").notNull(),
  scopesJson: text("scopes_json").notNull(),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  consumedAt: integer("consumed_at", { mode: "timestamp_ms" }),
}, (table) => [index("mcp_oauth_codes_grant_idx").on(table.grantId)]);

/** Used refresh hashes are retained so replay revokes the whole grant family. */
export const mcpOAuthTokens = sqliteTable("mcp_oauth_tokens", {
  tokenHash: text("token_hash").primaryKey(),
  grantId: text("grant_id").notNull().references(() => mcpOAuthGrants.id, { onDelete: "cascade" }),
  clientId: text("client_id").notNull().references(() => mcpOAuthClients.clientId),
  resource: text("resource").notNull(),
  tokenType: text("token_type").notNull(),
  scopesJson: text("scopes_json").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  usedAt: integer("used_at", { mode: "timestamp_ms" }),
}, (table) => [
  index("mcp_oauth_tokens_grant_idx").on(table.grantId),
  index("mcp_oauth_tokens_expires_idx").on(table.expiresAt),
]);

/** Encrypted Bangumi credentials for the single administrator. */
export const bangumiAccount = sqliteTable("bangumi_account", {
  adminId: integer("admin_id").primaryKey(),
  bangumiUserId: integer("bangumi_user_id").notNull(),
  username: text("username").notNull(),
  tokenCiphertext: text("token_ciphertext").notNull(),
  tokenExpiresAt: integer("token_expires_at", { mode: "timestamp_ms" }),
  lastSyncAt: integer("last_sync_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

/** Encrypted third-party credentials configured by the single administrator. */
export const externalServiceCredentials = sqliteTable("external_service_credentials", {
  provider: text("provider").primaryKey(),
  adminId: integer("admin_id").notNull(),
  tokenCiphertext: text("token_ciphertext").notNull(),
  metadata: text("metadata").notNull().default("{}"),
  lastVerifiedAt: integer("last_verified_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
}, (table) => [index("external_service_credentials_admin_idx").on(table.adminId)]);

/**
 * Normalized broadcast schedule data. `subjectId` is the external Bangumi
 * subject id; a user's `user_subjects.subject_id` is joined at read time so
 * schedules stay independent from personal collection records.
 */
export const animeAiringSchedule = sqliteTable(
  "anime_airing_schedule",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    subjectId: integer("subject_id").notNull(),
    title: text("title").notNull(),
    jpTitle: text("jp_title").notNull().default(""),
    weekday: integer("weekday").notNull(),
    airTime: text("air_time").notNull().default(""),
    timezone: text("timezone").notNull().default("Asia/Tokyo"),
    nextEpisode: integer("next_episode"),
    nextAirAt: integer("next_air_at", { mode: "timestamp_ms" }),
    season: text("season").notNull(),
    year: integer("year").notNull(),
    source: text("source").notNull(),
    metadata: text("metadata").notNull().default("{}"),
    lastChecked: integer("last_checked", { mode: "timestamp_ms" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    uniqueIndex("anime_airing_schedule_source_subject_season_idx").on(table.source, table.subjectId, table.season, table.year),
    index("anime_airing_schedule_year_season_idx").on(table.year, table.season),
    index("anime_airing_schedule_weekday_idx").on(table.weekday),
  ],
);
