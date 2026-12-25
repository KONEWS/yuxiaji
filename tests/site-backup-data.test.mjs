import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { after, before, beforeEach, test } from "node:test";
import wrangler from "wrangler";
import { siteBackupWriteError } from "../app/lib/site-backup-data.ts";

const { unstable_splitSqlQuery: splitSqlQuery, unstable_dev } = wrangler;
const owner = "site-backup-owner";
const currentPassword = randomUUID();
let worker;
let cookie;

async function api(path, body, options = {}) {
  const response = await worker.fetch(path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}), ...options.headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const payload = await response.json();
  return { status: response.status, body: payload };
}

async function sql(statements) {
  const result = await api("/__test/sql", statements);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return result.body.results;
}

async function snapshot() {
  const result = await api("/__test/site/export");
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return result.body;
}

async function fingerprint(backup) {
  const result = await api("/__test/site/fingerprint", backup);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return result.body.fingerprint;
}

async function collection() {
  const result = await api("/api/backup/export", { currentPassword });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return result.body;
}

function recountCollection(backup) {
  backup.counts = {
    subjects: backup.subjects.length,
    images: backup.subjects.reduce((sum, subject) => sum + subject.images.length, 0),
    storageLinks: backup.subjects.reduce((sum, subject) => sum + subject.storageLinks.length, 0),
  };
  return backup;
}

function businessContent(backup) {
  const copy = structuredClone(backup);
  delete copy.exportedAt;
  return copy;
}

before(async () => {
  worker = await unstable_dev("tests/fixtures/site-backup-data-worker.mjs", {
    config: "tests/fixtures/site-backup-data-wrangler.jsonc", envFiles: ["tests/fixtures/.env.test"],
    persist: false, local: true, logLevel: "error",
    experimental: { disableExperimentalWarning: true, disableDevRegistry: true, showInteractiveDevSession: false, testMode: true, watch: false },
  });
  const migrations = (await readdir("drizzle")).filter((name) => name.endsWith(".sql")).sort();
  for (const name of migrations) await sql(splitSqlQuery(await readFile(`drizzle/${name}`, "utf8")));
  const setup = await worker.fetch("/__test/setup", { method: "POST", body: currentPassword });
  assert.equal(setup.status, 200, await setup.text());
  cookie = setup.headers.get("set-cookie")?.split(";")[0];
});

after(async () => { await worker?.stop(); });

test("ambiguous D1 service errors never claim the restore definitely rolled back", () => {
  const error = siteBackupWriteError(new Error("D1_ERROR: internal error"));
  assert.equal(error.code, "backup_outcome_unknown");
  assert.equal(error.rolledBack, false);
  assert.equal(siteBackupWriteError(new Error("D1_ERROR: UNIQUE constraint failed: user_subjects.id: SQLITE_CONSTRAINT")).rolledBack, true);
});

beforeEach(async () => {
  await sql([
    "DROP TRIGGER IF EXISTS fail_site_backup_restore",
    "DROP TRIGGER IF EXISTS fail_collection_backup_import",
    "DELETE FROM user_subject_images", "DELETE FROM media_storage_links", "DELETE FROM user_subjects",
    "DELETE FROM user_devices", "DELETE FROM user_state", "DELETE FROM anime_airing_schedule",
    {
      sql: "INSERT INTO user_subjects (id,user_key,type,subject_id,title,note,progress,total,score,tags,character_tags,metadata,updated_at) VALUES (10,?,'anime',1000,'备份动画','原备注',4,12,9,?,?,?,1700000000000)",
      params: [owner, JSON.stringify(["普通标签"]), JSON.stringify(["历史角色标签"]), JSON.stringify({ coverZoom: 125, coverOffsetX: 12.5 })],
    },
    { sql: "INSERT INTO user_subjects (id,user_key,type,title,thumbnail,updated_at) VALUES (20,?,'visual','备份画廊','/api/media-assets?v=fixture_gallery_001',1700000000000)", params: [owner] },
    { sql: "INSERT INTO user_subject_images (id,user_key,subject_id,thumbnail,sort_order,is_cover,width,height,mime,created_at,updated_at) VALUES (201,?,20,'/api/media-assets?v=fixture_gallery_001',0,1,800,600,'image/webp',1700000000000,1700000000000)", params: [owner] },
    { sql: "INSERT INTO media_storage_links (id,user_key,media_id,provider,url,path,is_primary,state,object_count,total_bytes,manifest_sha256,verified_at,created_at,updated_at) VALUES (301,?,20,'mega','https://example.com/share','/archive/fixture',1,'verified',1,1024,?,1700000000000,1700000000000,1700000000000)", params: [owner, "a".repeat(64)] },
    { sql: "INSERT INTO user_devices (id,user_key,name,category,price,tags,rating,review,cover_image,cover_offset_x,cover_offset_y,updated_at) VALUES (401,?,'测试耳机','audio',199.5,?,8,'原评测','/api/media-assets?v=fixture_device_001',12.5,-5,1700000000000)", params: [owner, JSON.stringify(["有线"])] },
    { sql: "INSERT INTO user_state (user_key,anime_json,collections_json,media_order_json,avatar_image,primary_color,accent_color,updated_at) VALUES (?,'[]',?,?,'/api/avatar?v=fixture_avatar_001','#66CCFF','#8B8CD8',1700000000000)", params: [owner, JSON.stringify(["珍藏"]), JSON.stringify(["anime", "music"])] },
    "INSERT INTO anime_airing_schedule (id,subject_id,title,weekday,air_time,season,year,source,last_checked,created_at,updated_at) VALUES (501,1000,'自定义放送',2,'22:00','autumn',2026,'custom',1700000000000,1700000000000,1700000000000)",
    "INSERT INTO user_subjects (id,user_key,type,title,updated_at) VALUES (9010,'other-owner','anime','其他账户收藏',1700000000000)",
    "INSERT INTO user_subject_images (id,user_key,subject_id,thumbnail,created_at,updated_at) VALUES (9201,'other-owner',9010,'/private/other.webp',1700000000000,1700000000000)",
    "INSERT INTO media_storage_links (id,user_key,media_id,provider,path,created_at,updated_at) VALUES (9301,'other-owner',9010,'mega','/private/other',1700000000000,1700000000000)",
    "INSERT INTO user_devices (id,user_key,name,category,updated_at) VALUES (9401,'other-owner','其他账户设备','audio',1700000000000)",
    "INSERT INTO user_state (user_key,anime_json,updated_at) VALUES ('other-owner','[]',1700000000000)",
  ]);
});

test("site and legacy import preflight identify duplicate associations without exposing their values or changing live rows", async () => {
  const before = await snapshot();
  const legacy = await collection();
  for (const byKey of [true, false]) {
    const backup = structuredClone(before);
    delete backup.sequences;
    const link = backup.tables.media_storage_links[0];
    link.operation_key = byKey ? "private-share-key" : "";
    backup.tables.media_storage_links.push({ ...link, id: 302, is_primary: 0, note: "keep this difference",
      provider: " MEGA ", url: "https://EXAMPLE.com:443/share",
      path: byKey ? "/unrelated" : " " + link.path + " " });
    backup.counts.storageLinks++;
    backup.tables.user_subjects[0].note = "must not apply";
    const payload = structuredClone(legacy);
    const links = payload.subjects.find(row => row.id === 20).storageLinks;
    links[0].operationKey = link.operation_key;
    links.push({ ...links[0], provider: " MEGA ", isPrimary: false, note: "keep this difference",
      url: "https://EXAMPLE.com:443/share", path: byKey ? "/unrelated" : links[0].path });
    recountCollection(payload);
    const responses = [
      await api("/__test/site/parse", backup),
      await api("/__test/site/restore", { backup, expectedCurrent: before }),
      await api("/api/backup/import", { mode: "preview", currentPassword, backup: payload }),
      await api("/api/backup/import", { mode: "import", backup: payload, currentPassword, confirmed: true }),
    ];
    for (const [i, result] of responses.entries()) {
      assert.equal(result.status, 400, JSON.stringify(result.body));
      assert.equal(result.body.code, "backup_storage_conflict");
      assert.match(result.body.error, i < 2 ? /#20.*#301.*#302/ : /备份画廊.*第 1 和第 2 条/);
      assert.match(result.body.error, /备份画廊.*恢复未开始，当前数据未改变.*不会自动合并.*保留原包.*仍可下载/);
      assert.match(result.body.error, byKey ? /归档操作键/ : /路径和分享链接/);
      assert.doesNotMatch(result.body.error, /private-share-key|https:|\/archive|keep this difference/);
      assert.equal(result.body.preImportBackup, undefined);
    }
    assert.deepEqual(businessContent(await snapshot()), businessContent(before));
  }
});

test("v1 site and collection backups keep distinct providers, alternate destinations and incomplete locations", async () => {
  const current = await snapshot();
  const backup = structuredClone(current);
  delete backup.sequences;
  const links = backup.tables.media_storage_links;
  links[0].operation_key = "one";
  for (const change of [
    { provider: "baidu" }, { path: "/other", operation_key: "two" },
    { url: "https://example.com/another", operation_key: "three" },
    { url: "", operation_key: "" }, { url: "", operation_key: "" },
    { path: "", operation_key: "" }, { path: "", operation_key: "" },
  ]) links.push({ ...links[0], id: 301 + links.length, is_primary: 0, ...change });
  backup.counts.storageLinks = links.length;
  const restored = await api("/__test/site/restore", { backup, expectedCurrent: current });
  assert.equal(restored.status, 200, JSON.stringify(restored.body));
  const after = await snapshot();
  assert.deepEqual(after.tables.media_storage_links, links);
  assert.ok(after.sequences.media_storage_links >= links.at(-1).id);
  const payload = await collection();
  const imported = await api("/api/backup/import", { mode: "import", confirmed: true, currentPassword, backup: payload });
  assert.equal(imported.status, 200, JSON.stringify(imported.body));
  assert.equal((await snapshot()).counts.storageLinks, links.length);
});

test("site export captures all business tables, historical tags and settings without credentials or other owners", async () => {
  const backup = await snapshot();
  assert.equal(backup.format, "yuexiaji-site-backup");
  assert.equal(backup.version, 1);
  assert.deepEqual(backup.counts, { subjects: 2, images: 1, storageLinks: 1, devices: 1, settings: 1, schedules: 1 });
  assert.deepEqual(Object.keys(backup.tables).sort(), ["anime_airing_schedule", "media_storage_links", "user_devices", "user_state", "user_subject_images", "user_subjects"]);
  assert.equal(backup.tables.user_subjects[0].character_tags, '["历史角色标签"]');
  assert.equal(backup.tables.user_devices[0].cover_offset_x, 12.5);
  assert.equal(backup.tables.user_state[0].primary_color, "#66CCFF");
  assert.equal(backup.tables.anime_airing_schedule[0].source, "custom");
  for (const row of Object.values(backup.tables).flat()) assert.equal("user_key" in row, false);
  for (const key of ["anime_json", "openclaw_url", "openclaw_agent"]) assert.equal(key in backup.tables.user_state[0], false);
  const serialized = JSON.stringify(backup);
  for (const excluded of [currentPassword, "pbkdf2-sha256", "admin_account", "admin_sessions", "other-owner", "其他账户"]) assert.equal(serialized.includes(excluded), false, excluded);
  assert.equal(await fingerprint(backup), await fingerprint({ ...backup, exportedAt: "2026-11-24T12:00:00.000Z" }));
});

test("restoring a business backup neither imports nor rewinds upload accounting", async () => {
  const backup = await snapshot();
  await sql([{
    sql: `INSERT INTO agent_operations(user_key,agent,idempotency_key,resource,action,status_code,
      upload_confirmed_at,upload_display_bytes,upload_preview_bytes,created_at)
      VALUES(?,'nova','usage-after-snapshot','gallery_asset','upload',201,10,456,123,1)`,
    params: [owner],
  }]);
  const latest = await snapshot();
  assert.deepEqual(businessContent(latest), businessContent(backup));
  for (let i = 0; i < 2; i++) {
    const restored = await api("/__test/site/restore", { backup, expectedCurrent: await snapshot() });
    assert.equal(restored.status, 200);
    const [usage] = await sql(["SELECT COUNT(upload_confirmed_at) AS n, SUM(upload_display_bytes) AS d, SUM(upload_preview_bytes) AS p FROM agent_operations"]);
    assert.deepEqual(usage.results, [{ n: 1, d: 456, p: 123 }]);
  }
});

test("restores background placement and accepts original v1 fingerprints without that field", async () => {
  const backup = await snapshot();
  const transform = JSON.stringify({ coverZoom: 150, coverOffsetX: -18, mirrorY: true });
  backup.tables.user_state[0].background_transform_json = transform;
  assert.equal((await api("/__test/site/restore", { backup, expectedCurrent: await snapshot() })).status, 200);
  assert.equal((await snapshot()).tables.user_state[0].background_transform_json, transform);
  delete backup.tables.user_state[0].background_transform_json;
  delete backup.sequences;
  const { format, version, tables, counts } = backup;
  const oldFingerprint = createHash("sha256").update(JSON.stringify({ format, version, tables, counts })).digest("hex");
  assert.equal(await fingerprint(backup), oldFingerprint);
  assert.equal((await api("/__test/site/restore", { backup, expectedCurrent: await snapshot() })).status, 200);
  assert.equal((await snapshot()).tables.user_state[0].background_transform_json, "{}");
});

test("alias restore preserves v1 fingerprints and existing aliases with old, uninitialized or absent settings", async () => {
  const original = await snapshot();
  const aliases = JSON.stringify([["普通标签", "主题"], ["__proto__", "原型"], ["token", "口令"]]);
  await sql([{ sql: "UPDATE user_state SET tag_aliases_json=?,font='round' WHERE user_key=?", params: [aliases, owner] }]);
  const updated = await snapshot();
  assert.notEqual(await fingerprint(original), await fingerprint(updated));
  assert.equal(updated.tables.user_state[0].tag_aliases_json, aliases);
  assert.equal(JSON.stringify(await collection()).includes("tag_aliases_json"), false);
  const restore = async backup => api("/__test/site/restore", { backup, expectedCurrent: await snapshot() });
  for (const variant of ["uninitialized", "old", "oldest", "no-row"]) {
    const legacy = structuredClone(original);
    const { format, version, tables, counts } = legacy;
    if (variant !== "uninitialized") delete tables.user_state[0].tag_aliases_json;
    if (variant === "oldest") {
      delete tables.user_state[0].background_transform_json;
      delete legacy.sequences;
    }
    if (variant === "no-row") {
      tables.user_state = [];
      counts.settings = 0;
    }
    const oldHash = createHash("sha256").update(JSON.stringify({ format, version, tables, counts, sequences: legacy.sequences })).digest("hex");
    assert.equal(await fingerprint(legacy), oldHash);
    const response = await restore(legacy);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const after = await snapshot();
    assert.equal(after.tables.user_state[0].tag_aliases_json, aliases);
    assert.equal(after.tables.user_state[0].font, "modern");
    if (variant === "no-row") assert.equal(after.tables.user_state[0].avatar_image, "");
    for (const table of ["user_subjects", "media_storage_links", "user_subject_images"]) {
      assert.deepEqual(after.tables[table], original.tables[table]);
    }
  }
  const cleared = structuredClone(updated);
  cleared.tables.user_state[0].tag_aliases_json = "[]";
  assert.equal((await restore(cleared)).status, 200);
  assert.equal((await snapshot()).tables.user_state[0].tag_aliases_json, "[]");
  assert.equal((await restore(updated)).status, 200);
  assert.deepEqual(businessContent(await snapshot()), businessContent(updated));
});

test("malformed alias entries and alias-only edits after preview stop a restore before replacing data", async () => {
  const original = await snapshot();
  for (const aliases of ["bad", "{}", "[1]", '[["x","x"]]', '[["x","a"],["x","b"]]', '[["x",{}]]',
    '[["x",""]]', '[["x","y",1]]', JSON.stringify([["x".repeat(81), "y"]]),
    JSON.stringify(Array.from({ length: 301 }, (_, i) => [String(i), "label"]))]) {
    const backup = structuredClone(original);
    backup.tables.user_state[0].tag_aliases_json = aliases;
    backup.tables.user_subjects[0].note = "must not apply";
    assert.equal((await api("/__test/site/restore", { backup, expectedCurrent: original })).status, 400);
  }
  assert.deepEqual(businessContent(await snapshot()), businessContent(original));
  await sql([{ sql: "UPDATE user_state SET tag_aliases_json='[]' WHERE user_key=?", params: [owner] }]);
  const result = await api("/__test/site/restore", { backup: original, expectedCurrent: original });
  assert.equal(result.status, 409);
  assert.equal((await snapshot()).tables.user_state[0].tag_aliases_json, "[]");
});

test("backup preserves supported legacy X handles and fractional preferences", async () => {
  await sql([
    { sql: "UPDATE user_subjects SET twitter_source='@example_artist' WHERE id=20 AND user_key=?", params: [owner] },
    { sql: "UPDATE user_state SET softness=72.5 WHERE user_key=?", params: [owner] },
  ]);
  const backup = await snapshot();
  assert.equal(backup.tables.user_subjects.find((row) => row.id === 20).twitter_source, "@example_artist");
  assert.equal(backup.tables.user_state[0].softness, 72.5);
  const json = await collection();
  assert.equal(json.subjects.find((row) => row.id === 20).twitterSource, "@example_artist");
  const restored = await api("/__test/site/restore", { backup, expectedCurrent: backup });
  assert.equal(restored.status, 200, JSON.stringify(restored.body));
  assert.deepEqual(businessContent(await snapshot()), businessContent(backup));
});

const multilineSources = [
  "https://example.com/source-one\nhttp://example.com/source-two",
  "https://example.com/source-one\r\nhttps://example.com/source-two",
  "  https://example.com/source-one  \r\n https://example.com/source-two   ",
];

test("site export and exact restore preserve multiline source URLs including original line endings and surrounding spaces", async () => {
  for (const source of multilineSources) {
    await sql([
      { sql: "UPDATE user_subjects SET source_url=? WHERE user_key=? AND id=10", params: [source, owner] },
      { sql: "UPDATE user_subject_images SET source_url=? WHERE user_key=? AND id=201", params: [source, owner] },
    ]);
    const backup = await snapshot();
    assert.equal(backup.tables.user_subjects.find((row) => row.id === 10).source_url, source);
    assert.equal(backup.tables.user_subject_images[0].source_url, source);
    await sql([
      { sql: "UPDATE user_subjects SET source_url='https://example.com/edited' WHERE user_key=? AND id=10", params: [owner] },
      { sql: "UPDATE user_subject_images SET source_url='https://example.com/edited' WHERE user_key=? AND id=201", params: [owner] },
    ]);
    const restored = await api("/__test/site/restore", { backup, expectedCurrent: await snapshot() });
    assert.equal(restored.status, 200, JSON.stringify(restored.body));
    assert.deepEqual(businessContent(await snapshot()), businessContent(backup));
    const saved = await sql([
      { sql: "SELECT source_url FROM user_subjects WHERE user_key=? AND id=10", params: [owner] },
      { sql: "SELECT source_url FROM user_subject_images WHERE user_key=? AND id=201", params: [owner] },
    ]);
    assert.deepEqual(saved.map((result) => result.results[0].source_url), [source, source]);
  }
});

test("legacy JSON export and merge import preserve multiline source URLs byte for byte", async () => {
  for (const source of multilineSources) {
    await sql([
      { sql: "UPDATE user_subjects SET source_url=? WHERE user_key=? AND id=10", params: [source, owner] },
      { sql: "UPDATE user_subject_images SET source_url=? WHERE user_key=? AND subject_id=20", params: [source, owner] },
    ]);
    const backup = await collection();
    assert.equal(backup.subjects.find((row) => row.id === 10).sourceUrl, source);
    assert.equal(backup.subjects.find((row) => row.id === 20).images[0].sourceUrl, source);
    await sql([
      { sql: "UPDATE user_subjects SET source_url='https://example.com/edited' WHERE user_key=? AND id=10", params: [owner] },
      { sql: "UPDATE user_subject_images SET source_url='https://example.com/edited' WHERE user_key=? AND subject_id=20", params: [owner] },
    ]);
    const imported = await api("/api/backup/import", { mode: "import", currentPassword, confirmed: true, backup });
    assert.equal(imported.status, 200, JSON.stringify(imported.body));
    const after = await collection();
    assert.equal(after.subjects.find((row) => row.id === 10).sourceUrl, source);
    assert.equal(after.subjects.find((row) => row.id === 20).images[0].sourceUrl, source);
    const saved = await sql([
      { sql: "SELECT source_url FROM user_subjects WHERE user_key=? AND id=10", params: [owner] },
      { sql: "SELECT source_url FROM user_subject_images WHERE user_key=? AND subject_id=20", params: [owner] },
    ]);
    assert.deepEqual(saved.map((result) => result.results[0].source_url), [source, source]);
  }
});

test("unsafe source lines and multiline image or storage addresses reject both import formats without writes", async () => {
  const current = await snapshot();
  const legacy = await collection();
  const cases = [
    {
      site: (backup) => { backup.tables.user_subjects[0].source_url = "https://example.com/source\njavascript:alert(1)"; },
      collection: (backup) => { backup.subjects[0].sourceUrl = "https://example.com/source\njavascript:alert(1)"; },
    },
    {
      site: (backup) => { backup.tables.user_subject_images[0].source_url = "https://example.com/source\r\n data:text/html,unsafe "; },
      collection: (backup) => { backup.subjects.find((row) => row.id === 20).images[0].sourceUrl = "https://example.com/source\r\n data:text/html,unsafe "; },
    },
    {
      site: (backup) => { backup.tables.user_subject_images[0].thumbnail = multilineSources[0]; },
      collection: (backup) => { backup.subjects.find((row) => row.id === 20).images[0].thumbnail = multilineSources[0]; },
    },
    {
      site: (backup) => { backup.tables.media_storage_links[0].url = multilineSources[0]; },
      collection: (backup) => { backup.subjects.find((row) => row.id === 20).storageLinks[0].url = multilineSources[0]; },
    },
  ];
  for (const invalid of cases) {
    const fullBackup = structuredClone(current);
    fullBackup.tables.user_subjects[0].note = "invalid import must not apply this valid edit";
    invalid.site(fullBackup);
    const restored = await api("/__test/site/restore", { backup: fullBackup, expectedCurrent: current });
    assert.equal(restored.status, 400, JSON.stringify(restored.body));
    assert.deepEqual(businessContent(await snapshot()), businessContent(current));
    const collectionBackup = structuredClone(legacy);
    collectionBackup.subjects[0].note = "invalid import must not apply this valid edit";
    invalid.collection(collectionBackup);
    const imported = await api("/api/backup/import", { mode: "import", currentPassword, confirmed: true, backup: collectionBackup });
    assert.equal(imported.status, 400, JSON.stringify(imported.body));
    assert.deepEqual(businessContent(await snapshot()), businessContent(current));
  }
});

test("full restore exactly restores business data and removes later additions while preserving other owners and authentication", async () => {
  const backup = await snapshot();
  const beforeOthers = await sql([
    "SELECT * FROM user_subjects WHERE user_key='other-owner'",
    "SELECT * FROM user_subject_images WHERE user_key='other-owner'",
    "SELECT * FROM media_storage_links WHERE user_key='other-owner'",
    "SELECT * FROM user_devices WHERE user_key='other-owner'",
    "SELECT * FROM user_state WHERE user_key='other-owner'",
    "SELECT * FROM admin_account", "SELECT * FROM admin_sessions",
  ]);
  await sql([
    { sql: "UPDATE user_subjects SET title='已修改',character_tags='[]' WHERE user_key=?", params: [owner] },
    { sql: "DELETE FROM user_subject_images WHERE user_key=?", params: [owner] },
    { sql: "DELETE FROM media_storage_links WHERE user_key=?", params: [owner] },
    { sql: "INSERT INTO user_subjects (id,user_key,type,title,updated_at) VALUES (30,?,'music','后加歌曲',1700000000001)", params: [owner] },
    { sql: "UPDATE user_devices SET cover_offset_x=0,review='变更' WHERE user_key=?", params: [owner] },
    { sql: "UPDATE user_state SET primary_color='#FFFFFF' WHERE user_key=?", params: [owner] },
    "UPDATE anime_airing_schedule SET title='变更的放送'",
  ]);
  const current = await snapshot();
  const restored = await api("/__test/site/restore", { backup, expectedCurrent: current });
  assert.equal(restored.status, 200, JSON.stringify(restored.body));
  assert.deepEqual(businessContent(await snapshot()), businessContent(backup));
  const afterOthers = await sql([
    "SELECT * FROM user_subjects WHERE user_key='other-owner'",
    "SELECT * FROM user_subject_images WHERE user_key='other-owner'",
    "SELECT * FROM media_storage_links WHERE user_key='other-owner'",
    "SELECT * FROM user_devices WHERE user_key='other-owner'",
    "SELECT * FROM user_state WHERE user_key='other-owner'",
    "SELECT * FROM admin_account", "SELECT * FROM admin_sessions",
  ]);
  assert.deepEqual(afterOthers.map((result) => result.results), beforeOthers.map((result) => result.results));
});

test("a SQL failure after deletes and earlier inserts rolls the complete site restore back", async () => {
  const backup = await snapshot();
  await sql([{ sql: "UPDATE user_subjects SET title='导入前现状' WHERE user_key=? AND id=10", params: [owner] }]);
  const current = await snapshot();
  await sql(["CREATE TRIGGER fail_site_backup_restore BEFORE INSERT ON user_devices WHEN NEW.user_key='site-backup-owner' BEGIN SELECT RAISE(ABORT,'injected device restore failure'); END"]);
  const result = await api("/__test/site/restore", { backup, expectedCurrent: current });
  assert.ok(result.status >= 400, JSON.stringify(result.body));
  await sql(["DROP TRIGGER fail_site_backup_restore"]);
  assert.deepEqual(businessContent(await snapshot()), businessContent(current));
});

test("a concurrent change immediately before the write batch rejects restore without overwriting that change", async () => {
  const backup = await snapshot();
  await sql([{ sql: "UPDATE user_subjects SET note='当前备注' WHERE user_key=? AND id=10", params: [owner] }]);
  const current = await snapshot();
  const result = await api("/__test/site/restore-with-race", { backup, expectedCurrent: current });
  assert.equal(result.body.raced, true, JSON.stringify(result.body));
  assert.equal(result.status, 409, JSON.stringify(result.body));
  const expected = structuredClone(current);
  expected.tables.user_devices[0].review = "concurrent edit before commit";
  assert.deepEqual(businessContent(await snapshot()), businessContent(expected));
});

test("site validation rejects unknown data, duplicate IDs, orphan relations and unsafe URLs before any write", async () => {
  const valid = await snapshot();
  const mutations = [
    (backup) => { backup.tables.admin_account = []; },
    (backup) => { backup.sequences.admin_account = 1; },
    (backup) => { delete backup.sequences.user_devices; },
    (backup) => { backup.sequences.user_subjects = -1; },
    (backup) => { backup.sequences.user_subjects = 1.5; },
    (backup) => { backup.sequences.user_subjects = "50"; },
    (backup) => { backup.sequences.user_subjects = Number.MAX_SAFE_INTEGER; },
    (backup) => { backup.tables.user_subjects[0].user_key = "other-owner"; },
    (backup) => { backup.tables.user_subjects[1].id = backup.tables.user_subjects[0].id; },
    (backup) => { backup.tables.user_subject_images[0].subject_id = 9999; },
    (backup) => { backup.tables.media_storage_links[0].media_id = 9999; },
    (backup) => { backup.tables.media_storage_links[0].url = "javascript:alert(1)"; },
    (backup) => { backup.tables.user_subject_images[0].thumbnail = "https://account:password@example.com/x.webp"; },
    (backup) => { backup.tables.user_subjects[0].id = "10"; },
  ];
  for (const mutate of mutations) {
    const invalid = structuredClone(valid);
    mutate(invalid);
    const parsed = await api("/__test/site/parse", invalid);
    assert.equal(parsed.status, 400, JSON.stringify(parsed.body));
    const restored = await api("/__test/site/restore", { backup: invalid, expectedCurrent: valid });
    assert.equal(restored.status, 400, JSON.stringify(restored.body));
  }
  assert.deepEqual(businessContent(await snapshot()), businessContent(valid));
});

test("restoring IDs occupied by another owner fails atomically instead of replacing that owner's data", async () => {
  const before = await snapshot();
  const collision = structuredClone(before);
  collision.tables.user_subjects[0].id = 9010;
  const result = await api("/__test/site/restore", { backup: collision, expectedCurrent: before });
  assert.ok(result.status >= 400, JSON.stringify(result.body));
  assert.deepEqual(businessContent(await snapshot()), businessContent(before));
  const [other] = await sql(["SELECT title FROM user_subjects WHERE id=9010 AND user_key='other-owner'"]);
  assert.equal(other.results[0].title, "其他账户收藏");
});

test("malformed cross-owner foreign keys are rejected before a restore can cascade into another owner's rows", async () => {
  const backup = await snapshot();
  await sql([
    "INSERT INTO user_subject_images (id,user_key,subject_id,thumbnail,created_at,updated_at) VALUES (9990,'other-owner',20,'/private/cross-owner.webp',1700000000000,1700000000000)",
    "INSERT INTO media_storage_links (id,user_key,media_id,provider,path,created_at,updated_at) VALUES (9991,'other-owner',20,'mega','/private/cross-owner',1700000000000,1700000000000)",
  ]);
  const current = await snapshot();
  const result = await api("/__test/site/restore", { backup, expectedCurrent: current });
  assert.equal(result.status, 409, JSON.stringify(result.body));
  // The other owner's inserts already advanced the two shared sequences.
  assert.deepEqual(businessContent(await snapshot()), businessContent(current));
  const others = await sql([
    "SELECT id FROM user_subject_images WHERE id=9990 AND user_key='other-owner'",
    "SELECT id FROM media_storage_links WHERE id=9991 AND user_key='other-owner'",
  ]);
  assert.deepEqual(others.map((item) => item.results), [[{ id: 9990 }], [{ id: 9991 }]]);
});

test("site restore handles more than one D1 parameter batch while preserving every image and storage reference", async () => {
  const generated = JSON.stringify(Array.from({ length: 140 }, (_, index) => index));
  await sql([
    {
      sql: "INSERT INTO user_subjects (id,user_key,type,title,source,updated_at) SELECT 10000+value,?,'visual','批量画廊 '||value,'manual',1700000000000 FROM json_each(?)",
      params: [owner, generated],
    },
    {
      sql: "INSERT INTO user_subject_images (id,user_key,subject_id,thumbnail,created_at,updated_at) SELECT 20000+value,?,10000+value,'/api/media-assets?v=bulk_backup_'||value,1700000000000,1700000000000 FROM json_each(?)",
      params: [owner, generated],
    },
    {
      sql: "INSERT INTO media_storage_links (id,user_key,media_id,provider,path,created_at,updated_at) SELECT 30000+value,?,10000+value,'mega','/bulk/'||value,1700000000000,1700000000000 FROM json_each(?)",
      params: [owner, generated],
    },
  ]);
  const backup = await snapshot();
  assert.equal(backup.counts.subjects, 142);
  assert.equal(backup.counts.images, 141);
  assert.equal(backup.counts.storageLinks, 141);
  await sql([{ sql: "UPDATE user_subjects SET note='批量改动' WHERE user_key=?", params: [owner] }]);
  const result = await api("/__test/site/restore", { backup, expectedCurrent: await snapshot() });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.deepEqual(businessContent(await snapshot()), businessContent(backup));
});

test("legacy JSON exports retain historical character tags, and merge import preserves unrelated records", async () => {
  const backup = await collection();
  const original = backup.subjects.find((subject) => subject.id === 10);
  assert.deepEqual(new Set(original.tags), new Set(["普通标签", "历史角色标签"]));
  const next = structuredClone(backup);
  next.subjects = [next.subjects.find((subject) => subject.id === 10)];
  next.subjects[0].note = "恢复后的备注";
  recountCollection(next);
  const preview = await api("/api/backup/import", { mode: "preview", currentPassword, backup: next });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.equal(preview.body.plan.update, 1);
  const imported = await api("/api/backup/import", { mode: "import", currentPassword, confirmed: true, backup: next });
  assert.equal(imported.status, 200, JSON.stringify(imported.body));
  assert.equal(imported.body.updated, 1);
  assert.ok(imported.body.preImportBackup);
  const after = await collection();
  assert.equal(after.subjects.length, 2);
  assert.equal(after.subjects.find((subject) => subject.id === 10).note, "恢复后的备注");
  assert.deepEqual(new Set(after.subjects.find((subject) => subject.id === 10).tags), new Set(original.tags));
});

test("legacy merge assigns fresh IDs and keeps each newly created gallery's images and storage links together", async () => {
  const backup = await collection();
  const gallery = backup.subjects.find((subject) => subject.id === 20);
  backup.subjects = [1, 2].map((index) => ({
    ...structuredClone(gallery), id: 0, subjectId: 7000 + index, title: `新画廊 ${index}`,
    images: [{ ...structuredClone(gallery.images[0]), thumbnail: `/api/media-assets?v=new_gallery_${index}` }],
    storageLinks: [{ ...structuredClone(gallery.storageLinks[0]), url: `https://example.com/share-${index}`, path: `/new-gallery/${index}` }],
  }));
  recountCollection(backup);
  const result = await api("/api/backup/import", { mode: "import", currentPassword, confirmed: true, backup });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.created, 2);
  assert.equal(result.body.updated, 0);
  const after = await collection();
  assert.equal(after.subjects.length, 4);
  const createdIds = [];
  for (const index of [1, 2]) {
    const row = after.subjects.find((subject) => subject.title === `新画廊 ${index}`);
    assert.ok(row.id > 0);
    createdIds.push(row.id);
    assert.deepEqual(row.images.map((image) => image.thumbnail), [`/api/media-assets?v=new_gallery_${index}`]);
    assert.deepEqual(row.storageLinks.map((link) => link.path), [`/new-gallery/${index}`]);
  }
  assert.equal(new Set(createdIds).size, 2);
});

test("legacy import rejects a stale preview revision and preserves the intervening edit", async () => {
  const backup = await collection();
  backup.subjects[0].note = "旧预览中的更改";
  const preview = await api("/api/backup/import", { mode: "preview", currentPassword, backup });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.equal(typeof preview.body.revision, "string");
  await sql([{ sql: "UPDATE user_subjects SET note='预览后的新编辑' WHERE id=10 AND user_key=?", params: [owner] }]);
  const current = await snapshot();
  const result = await api("/api/backup/import", {
    mode: "import", currentPassword, confirmed: true, backup, expectedRevision: preview.body.revision,
  });
  assert.equal(result.status, 409, JSON.stringify(result.body));
  assert.deepEqual(businessContent(await snapshot()), businessContent(current));
});

test("legacy import database failures return the pre-import snapshot and leave every collection row unchanged", async () => {
  const before = await snapshot();
  const original = await collection();
  const incoming = structuredClone(original);
  incoming.subjects[0].note = "should roll back";
  incoming.subjects.push({ ...structuredClone(incoming.subjects[0]), id: 0, subjectId: 7777, title: "Import should fail", images: [], storageLinks: [] });
  recountCollection(incoming);
  await sql(["CREATE TRIGGER fail_collection_backup_import BEFORE INSERT ON user_subjects WHEN NEW.title='Import should fail' BEGIN SELECT RAISE(ABORT,'injected collection import failure'); END"]);
  const result = await api("/api/backup/import", { mode: "import", currentPassword, confirmed: true, backup: incoming });
  assert.ok(result.status >= 400, JSON.stringify(result.body));
  assert.equal(result.body.rolledBack, true);
  assert.equal(result.body.created, 0);
  assert.equal(result.body.updated, 0);
  assert.equal(typeof result.body.error, "string");
  assert.deepEqual(businessContent(result.body.preImportBackup), businessContent(original));
  await sql(["DROP TRIGGER fail_collection_backup_import"]);
  assert.deepEqual(businessContent(await snapshot()), businessContent(before));
});

test("invalid legacy storage links fail validation without silently skipping them or changing any data", async () => {
  const before = await snapshot();
  const backup = await collection();
  backup.subjects[0].note = "must remain unchanged";
  backup.subjects.find((subject) => subject.storageLinks.length).storageLinks[0].url = "javascript:alert(1)";
  const result = await api("/api/backup/import", { mode: "import", currentPassword, confirmed: true, backup });
  assert.equal(result.status, 400, JSON.stringify(result.body));
  assert.deepEqual(businessContent(await snapshot()), businessContent(before));
});

test("legacy plain tags survive snapshot guards and restore as separate JSON arrays", async () => {
  await sql(["UPDATE user_subjects SET tags='电影, 音 乐，旧、经典', character_tags='甲，乙' WHERE id=10",
    "UPDATE user_devices SET tags='设备，便携' WHERE id=401"]);
  const before = await snapshot();
  const legacy = await collection();
  const restored = await api("/__test/site/restore", { backup: before, expectedCurrent: before });
  assert.equal(restored.status, 200, JSON.stringify(restored.body));
  const after = await snapshot();
  assert.deepEqual(JSON.parse(after.tables.user_subjects[0].tags), ["电影","音 乐","旧","经典"]);
  assert.deepEqual(JSON.parse(after.tables.user_subjects[0].character_tags), ["甲","乙"]);
  assert.deepEqual(JSON.parse(after.tables.user_devices[0].tags), ["设备","便携"]);
  await sql(["UPDATE user_subjects SET tags='电影，音乐' WHERE id=10"]);
  const preview = await api("/api/backup/import", { mode: "preview", currentPassword, backup: legacy });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  const imported = await api("/api/backup/import", { mode: "import", currentPassword, confirmed: true, expectedRevision: preview.body.revision, backup: legacy });
  assert.equal(imported.status, 200, JSON.stringify(imported.body));
});

test("legacy collection round-trip keeps the full union of two historical tag columns", async () => {
  const primary = Array.from({ length: 30 }, (_, i) => "tag-" + i);
  const extra = ["Project Sekai", "朝、夕"];
  await sql([{ sql: "UPDATE user_subjects SET tags=?, character_tags=? WHERE id=10 AND user_key=?",
    params: [JSON.stringify(primary), JSON.stringify(extra), owner] }]);
  const backup = await collection();
  assert.deepEqual(backup.subjects.find(row => row.id === 10).tags, [...primary, ...extra]);
  const result = await api("/api/backup/import", { mode: "import", currentPassword, confirmed: true, backup });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.deepEqual((await collection()).subjects.find(row => row.id === 10).tags, [...primary, ...extra]);
});

test("legacy JSON preview and unverified import never expose a collection snapshot", async () => {
  const backup = await collection();
  assert.equal((await api("/api/backup/export", {})).status, 401);
  for (const mode of ["preview", undefined]) {
    const denied = await api("/api/backup/import", { mode, backup });
    assert.equal(denied.status, 401);
    assert.equal(denied.body.plan, undefined);
  }
  const preview = await api("/api/backup/import", { mode: "preview", currentPassword, backup });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.preImportBackup, undefined);
  for (const confirmed of [true, false]) {
    const denied = await api("/api/backup/import", { mode: "import", backup, confirmed });
    assert.equal(denied.status, 401);
    assert.equal(denied.body.preImportBackup, undefined);
  }
  assert.deepEqual(businessContent(await collection()), businessContent(backup));
});
