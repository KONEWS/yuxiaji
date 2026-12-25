import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import wrangler from "wrangler";
import { auditProductionData } from "../scripts/audit-production-data.mjs";

const migrations = readdirSync("drizzle").filter(name => name.endsWith(".sql")).sort()
  .map(name => readFileSync(join("drizzle", name), "utf8"));

function fixture(t) {
  const file = resolve(".audit-" + randomUUID() + ".sqlite");
  const db = new DatabaseSync(file);
  t.after(() => { db.close(); unlinkSync(file); });
  for (const migration of migrations) db.exec(migration);
  async function audit(expectIncomplete = false) {
    const before = readFileSync(file);
    const changes = () => db.prepare("SELECT total_changes() AS n").get().n;
    const writes = changes();
    db.exec("PRAGMA query_only=ON");
    let command;
    const report = await auditProductionData(async (node, args, options) => {
      command = { node, args, options };
      const results = db.prepare(args[args.indexOf("--command") + 1]).all();
      return { stdout: JSON.stringify([{ success: true, results }]) };
    });
    db.exec("PRAGMA query_only=OFF");
    assert.equal(changes(), writes);
    assert.ok(readFileSync(file).equals(before), "all SQLite bytes must be unchanged");
    assert.equal(command.node, process.execPath);
    assert.equal(command.options.windowsHide, true);
    const [bin, ...args] = command.args;
    const sql = args[7];
    assert.equal(bin, resolve("node_modules/wrangler/bin/wrangler.js"));
    assert.deepEqual(args, ["d1", "execute", "yuexiaji-db", "--remote", "--config", "wrangler.jsonc", "--command", sql, "--json"]);
    assert.ok(Buffer.byteLength(sql) < 30000);
    assert.match(sql, /^SELECT /);
    assert.doesNotMatch(sql, /;|\b(?:UPDATE|INSERT|REPLACE|ALTER|CREATE|DROP|DELETE|PRAGMA|ATTACH|VACUUM)\b|admin_|mcp_oauth_|bangumi_account|external_service_credentials|anime_json|SELECT \*/i);
    if (!expectIncomplete) assert.notEqual(report.status, "incomplete");
    assert.doesNotMatch(JSON.stringify(report), /private-fixture|735014|other-domain|\.invalid|secret/i);
    return report;
  }
  return { db, audit };
}

test("empty, wrong or uninitialized databases never pass the production positive control", async t => {
  const { db, audit } = fixture(t);
  const incomplete = { status: "incomplete", reason: "baseline" };
  assert.deepEqual(await audit(true), incomplete);
  db.exec("INSERT INTO user_subjects(user_key,type,title,updated_at) VALUES('fixture','anime','x',1)");
  assert.equal((await audit()).status, "ok");
  db.exec("DELETE FROM library_versions");
  assert.deepEqual(await audit(true), incomplete);
  db.exec("DROP TABLE library_versions");
  assert.deepEqual(await audit(true), { status: "incomplete", reason: "wrangler" });
});

test("alias counts match backup validation for malformed pairs, duplicate names and capacity", async t => {
  const { db, audit } = fixture(t);
  db.exec(`INSERT INTO user_subjects(user_key,type,title,updated_at) VALUES('fixture','anime','x',1);
    INSERT INTO user_state(user_key,anime_json,updated_at) VALUES('fixture','[]',1)`);
  const set = db.prepare("UPDATE user_state SET tag_aliases_json=?");
  const pairs = Array.from({ length: 300 }, (_, i) => [String(i), "same label"]);
  for (const value of [null, "[]", JSON.stringify(pairs), JSON.stringify([["__proto__", "🌙".repeat(40)]])]) {
    set.run(value);
    assert.equal((await audit()).status, "ok");
  }
  for (const value of ["{", "{}", '[null]', '["bad"]', '[[1,"b"]]', '[["a",true]]', '[["a"]]', '[["a","b","c"]]',
    '[["a","a"]]', '[["a",""]]', '[["a ","b"]]', '[["a","　b"]]', '[["a","b"],["a","c"]]',
    JSON.stringify([["🌙".repeat(41), "b"]]), JSON.stringify([["a", "b".repeat(81)]]), JSON.stringify([...pairs, ["extra","label"]])]) {
    set.run(value);
    const report = await audit();
    assert.equal(report.status, "review", value.slice(0, 50));
    assert.equal(report.review.tagAliasesJson, 1);
  }
});

test("historical visual scores are checked against the same ranges as backup export", async t => {
  const { db, audit } = fixture(t);
  db.exec("INSERT INTO user_subjects(user_key,type,title,updated_at) VALUES('fixture','visual','x',1)");
  for (const [score, global, invalid] of [[null,null,0],[10,9.5,0],[99,0,1],[1.5,0,1],[1,-1,1]]) {
    db.prepare("UPDATE user_subjects SET score=?,global_score=?").run(score,global);
    const report = await audit();
    assert.equal(report.review.mediaRating, invalid);
    assert.equal(report.status, invalid ? "review" : "ok");
  }
});

test("custom-owner and historical data are counted without exposing values or changing the database", async t => {
  const { db, audit } = fixture(t);
  db.exec(`
    INSERT INTO user_subjects (id,user_key,type,title,tags,character_tags,updated_at,progress,total,score,global_score,thumbnail) VALUES
      (735014,'private-fixture','visual','private-fixture','plain，tag','[]',1,0,1,9,8.2,'/old-cover'),
      (2,'private-fixture','visual','private-fixture','[]','[]',1,0,1,NULL,NULL,''),
      (3,'private-fixture','visual','private-fixture','[]','[]',1,0,1,NULL,NULL,''),
      (4,'private-fixture','book','private-fixture','[]','old tag',1,13,12,0,0,'');
    INSERT INTO user_subject_images (user_key,subject_id,thumbnail,image_hash,created_at,updated_at) VALUES
      ('private-fixture',2,'https://private-fixture.invalid/a','legacy',1,1),
      ('private-fixture',3,'https://private-fixture.invalid/a','legacy',1,1);
    INSERT INTO media_storage_links (user_key,media_id,provider,path,operation_key,state,created_at,updated_at) VALUES
      ('private-fixture',2,'p','private-fixture','same','verified',1,1),
      ('private-fixture',2,'p2','private-fixture','same','linked',1,1),
      ('private-fixture',3,'p','private-fixture','same','uncertain',1,1),
      ('private-fixture',3,'p','private-fixture','','failed',1,1);
    INSERT INTO user_devices (user_key,name,category,price,rating,tags,cover_offset_x,updated_at)
      VALUES ('private-fixture','private-fixture','my_category',1.25,0,'tag、tag',-49.5,1);
    INSERT INTO anime_airing_schedule (subject_id,title,weekday,season,year,source,last_checked,created_at,updated_at)
      VALUES (999,'private-fixture',7,'summer',2026,'custom',1,1,1);
    INSERT INTO restored_cover_hashes VALUES ('private-fixture','/unused','${"a".repeat(64)}');
    INSERT INTO agent_operations (user_key,agent,idempotency_key,resource,action,resource_id,status_code,response_json,deletion_snapshot,created_at) VALUES
      ('private-fixture','nova','secret-key','media','delete',999,200,'{"code":"receipt_expired"}',NULL,1),
      ('private-fixture','nova','secret-key-2','media','update',999,102,'{"pending":true}',NULL,1),
      ('private-fixture','nova','secret-key-3','tags','remove',NULL,200,'{}','[{"id":999}]',1);
  `);
  assert.equal((await audit()).status, "ok", "user_state need not exist");
  db.exec("INSERT INTO user_state(user_key,anime_json,softness,updated_at) VALUES ('private-fixture','unused legacy value',44.5,1)");
  const report = await audit();
  assert.equal(report.status, "ok");
  assert.ok(Object.values(report.review).every(n => n === 0));
  assert.deepEqual(report.baseline, {
    versionRows: 1, ownerDomains: 1, mediaRows: 4, mediaLegacyTags: 2, mediaLegacyTypes: 1, mediaProgressAboveTotal: 1,
    imageRows: 2, noCoverGroups: 2, storageRows: 4, noPrimaryGroups: 2, repeatedStorageLocations: 1, repeatedUnverifiedKeys: 0,
    deviceRows: 1, deviceLegacyTags: 1, preferenceRows: 1, scheduleRows: 1, restoredCoverRows: 1, operationRows: 3,
  });
});

test("0035 preserves old links and the sequence, then enforces both identities even outside the API", t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const upgrade = "0035_storage_archive_uniqueness.sql";
  for (const file of readdirSync("drizzle").filter(file => file.endsWith(".sql") && file < upgrade).sort()) {
    db.exec(readFileSync(join("drizzle", file), "utf8"));
  }
  db.exec(`
    INSERT INTO user_subjects(id,user_key,type,title,updated_at) VALUES (1,'fixture','visual','a',1),(2,'fixture','visual','b',1);
    INSERT INTO media_storage_links(user_key,media_id,provider,path,url,operation_key,note,is_primary,created_at,updated_at) VALUES
      ('fixture',1,'p','/a','https://example.invalid/a','archive-a','keep',1,1,1),
      ('fixture',1,'p','/b','https://example.invalid/b','','other',0,1,1),
      ('fixture',1,'p','/a','','','private',0,1,1),
      ('fixture',2,'p','/a','https://example.invalid/a','archive-a','other media',1,1,1),
      ('fixture',1,'p2','/a','https://example.invalid/a','archive-a','second provider',0,1,1);
    UPDATE sqlite_sequence SET seq=50 WHERE name='media_storage_links';
  `);
  const rows = () => db.prepare("SELECT * FROM media_storage_links ORDER BY id").all();
  const original = rows();
  db.exec(readFileSync(join("drizzle", upgrade), "utf8"));
  assert.deepEqual(rows(), original);
  assert.throws(() => db.exec("UPDATE media_storage_links SET operation_key='archive-a' WHERE id=2"), /UNIQUE.*operation_key/);
  assert.throws(() => db.exec("UPDATE media_storage_links SET url='https://example.invalid/a' WHERE id=3"), /UNIQUE.*path.*url/);
  assert.deepEqual(rows(), original);
  const saved = db.prepare("INSERT INTO media_storage_links(user_key,media_id,provider,path,created_at,updated_at) VALUES('fixture',1,'p','/a',1,1)").run();
  assert.equal(saved.lastInsertRowid, 51);
});

test("0035 fails on duplicates and retries safely after each conflict is corrected", t => {
  const { db } = fixture(t);
  const migrate = () => db.exec(readFileSync("drizzle/0035_storage_archive_uniqueness.sql", "utf8"));
  db.exec(`DROP INDEX media_storage_links_archive_key_idx;
    DROP INDEX media_storage_links_location_idx;
    INSERT INTO user_subjects(id,user_key,type,title,updated_at) VALUES (1,'fixture','visual','x',1);
    INSERT INTO media_storage_links(id,user_key,media_id,provider,path,url,operation_key,created_at,updated_at) VALUES
      (1,'fixture',1,'p','/a','https://fixture.invalid','k',1,1),
      (2,'fixture',1,'p','/a','https://fixture.invalid','k',1,1)`);
  assert.throws(migrate, /UNIQUE.*operation_key/);
  db.exec("UPDATE media_storage_links SET operation_key='different' WHERE id=2");
  assert.throws(migrate, /UNIQUE.*path.*url/);
  assert.throws(() => db.exec("UPDATE media_storage_links SET operation_key='k' WHERE id=2"), /UNIQUE/);
  db.exec("UPDATE media_storage_links SET path='/b' WHERE id=2");
  migrate();
  migrate();
  assert.equal(db.prepare("SELECT count(*) AS n FROM media_storage_links").get().n, 2);
  assert.throws(() => db.exec("UPDATE media_storage_links SET path='/a' WHERE id=2"), /UNIQUE.*path.*url/);
});

test("the audit reports both 0035 blockers before migration, including unverified keys", async t => {
  const { db, audit } = fixture(t);
  db.exec(`
    DROP INDEX media_storage_links_archive_key_idx;
    DROP INDEX media_storage_links_location_idx;
    INSERT INTO user_subjects(id,user_key,type,title,updated_at) VALUES (1,'fixture','visual','a',1);
    INSERT INTO media_storage_links(user_key,media_id,provider,path,url,operation_key,created_at,updated_at) VALUES
      ('fixture',1,'p','/a','','unverified',1,1),('fixture',1,'p','/b','','unverified',1,1),
      ('fixture',1,'p','/c','https://private-fixture.invalid/share','',1,1),
      ('fixture',1,'p','/c','https://private-fixture.invalid/share','',1,1);
  `);
  const report = await audit();
  assert.equal(report.status, "review");
  assert.equal(report.review.repeatedArchiveKeys, 1);
  assert.equal(report.review.repeatedArchiveLocations, 1);
  assert.equal(report.baseline.repeatedUnverifiedKeys, 1);
  assert.equal(report.baseline.repeatedStorageLocations, 1);
});

test("upload statistics cover confirmed rows only and partial legacy rows are flagged", async t => {
  const { db, audit } = fixture(t);
  db.exec(`INSERT INTO user_subjects(user_key,type,title,updated_at) VALUES('fixture','visual','x',1);
    INSERT INTO agent_operations (user_key,agent,idempotency_key,resource,action,status_code,response_json,created_at)
    VALUES ('fixture','nova','test','gallery_asset','upload',201,'{}',1)`);
  assert.equal((await audit()).review.uploadReceiptFields, 0);
  db.exec("UPDATE agent_operations SET upload_confirmed_at=10");
  assert.equal((await audit()).review.uploadReceiptFields, 1);
  db.exec("UPDATE agent_operations SET upload_display_bytes=5, upload_preview_bytes=1");
  assert.equal((await audit()).review.uploadReceiptFields, 0);
  db.exec("UPDATE agent_operations SET status_code=409");
  assert.equal((await audit()).review.uploadReceiptFields, 1);
});

test("orphaned children, cross-owner references and duplicate groups stay distinct at both capacity limits", async t => {
  const { db, audit } = fixture(t);
  db.exec(`
    INSERT INTO user_subjects(id,user_key,type,title,updated_at) VALUES (1,'private-fixture','visual','a',1),(2,'private-fixture','anime','b',1);
    WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<60)
    INSERT INTO user_subject_images(user_key,subject_id,thumbnail,is_cover,created_at,updated_at)
      SELECT 'private-fixture',1,'/'||n,n=1,1,1 FROM seq;
    WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<12)
    INSERT INTO media_storage_links(user_key,media_id,provider,path,is_primary,operation_key,created_at,updated_at)
      SELECT 'private-fixture',1,'p','/'||n,n=1,'op'||n,1,1 FROM seq;
  `);
  assert.equal((await audit()).status, "ok");
  // Simulate an older or damaged database outside the read-only audit.
  db.exec(`
    PRAGMA foreign_keys=OFF;
    DROP INDEX user_subject_images_subject_thumbnail_idx;
    DROP INDEX media_storage_links_primary_idx;
    DROP INDEX media_storage_links_archive_key_idx;
    DROP TRIGGER media_storage_links_limit_insert;
    INSERT INTO user_subject_images(user_key,subject_id,thumbnail,is_cover,created_at,updated_at) VALUES
      ('private-fixture',1,'/1',1,1,1),('private-fixture',2,'/2',1,1,1),
      ('other-domain',1,'/3',1,1,1),('private-fixture',999,'/4',1,1,1);
    INSERT INTO media_storage_links(user_key,media_id,provider,path,is_primary,operation_key,created_at,updated_at) VALUES
      ('private-fixture',1,'p','/13',1,'op1',1,1),('private-fixture',999,'p','/1',1,'op1',1,1),
      ('other-domain',1,'p','/1',1,'op1',1,1);
    UPDATE media_storage_links SET state='verified',manifest_sha256='${"a".repeat(64)}' WHERE path='/13';
    PRAGMA foreign_keys=ON;
  `);
  const report = await audit();
  assert.equal(report.status, "review");
  assert.equal(report.baseline.ownerDomains, 2);
  assert.equal(report.baseline.repeatedStorageLocations, 0);
  assert.deepEqual(Object.fromEntries(Object.entries(report.review).filter(([, n]) => n)), {
    orphanImages: 1, crossOwnerImages: 1, nonGalleryImages: 1, duplicateImageGroups: 1, multipleCoverGroups: 1,
    overLimitImageGroups: 1, orphanLinks: 1, crossOwnerLinks: 1, multiplePrimaryGroups: 1, overLimitStorageGroups: 1,
    repeatedArchiveKeys: 1,
  });
});

test("malformed JSON, wrong shapes and out-of-range fields are counted even in unnormalized SQLite rows", async t => {
  const { db, audit } = fixture(t);
  db.exec(`
    INSERT INTO user_subjects(id,user_key,type,title,updated_at) VALUES (1,'private-fixture','visual','a',1);
    INSERT INTO user_subjects(user_key,type,title,status,score,progress,tags,character_tags,metadata,anime_song,updated_at) VALUES
      ('private-fixture','bad','','bad',11,-1,'  [','{','not-json',2,'oops'),
      ('private-fixture','game','b','dropped',7,1.5,'[]','{}','[]',0,1);
    INSERT INTO user_subject_images(user_key,subject_id,thumbnail,width,is_cover,created_at,updated_at)
      VALUES('private-fixture',1,'',-1,3,1,-1);
    INSERT INTO media_storage_links(user_key,media_id,provider,state,manifest_sha256,object_count,verified_at,created_at,updated_at)
      VALUES('private-fixture',1,'p','bad','${"x".repeat(64)}',-1,-1,1,1);
    INSERT INTO user_devices(user_key,name,status,category,tags,price,rating,cover_zoom,updated_at)
      VALUES('private-fixture','','oops','custom','"broken',-1,11,501,-1);
    INSERT INTO user_state(user_key,anime_json,collections_json,background_transform_json,tag_aliases_json,softness,updated_at)
      VALUES('  ','[]','{}','{','{}',101,1);
    INSERT INTO anime_airing_schedule(subject_id,title,weekday,season,year,source,last_checked,metadata,created_at,updated_at)
      VALUES(42,'test',8,'summer',2026,'custom',-1,'null',1,1);
    INSERT INTO restored_cover_hashes VALUES('private-fixture','/unused','abc');
    INSERT INTO agent_operations(user_key,agent,idempotency_key,resource,action,status_code,response_json,deletion_snapshot,created_at)
      VALUES('private-fixture','nova','secret-key','tags','remove',999,'{','{}',1);
  `);
  const { status, baseline, review } = await audit();
  assert.equal(status, "review");
  assert.equal(baseline.mediaLegacyTags, 0);
  assert.equal(baseline.deviceLegacyTags, 0);
  assert.deepEqual(Object.fromEntries(Object.entries(review).filter(([, n]) => n)), {
    invalidOwnerKeys: 1, mediaIdentity: 1, mediaType: 1, mediaStatus: 1, mediaProgress: 2, mediaRating: 1,
    mediaFlags: 1, mediaTagsJson: 2, mediaMetadataJson: 2, mediaUpdatedAt: 1,
    imageFields: 1, imageDimensions: 1, imageDates: 1,
    storageLocation: 1, storageState: 1, storageFields: 1, storageManifest: 1, storageDates: 1,
    deviceIdentity: 1, deviceStatus: 1, deviceAmount: 1, deviceRating: 1, deviceFraming: 1, deviceTagsJson: 1, deviceUpdatedAt: 1,
    preferenceArrays: 1, preferenceObjects: 1, preferenceFields: 1, tagAliasesJson: 1, scheduleFields: 1, scheduleMetadataJson: 1, scheduleDates: 1,
    restoredCoverFields: 1, operationFields: 1, operationReceiptJson: 1, deletionSnapshotJson: 1,
  });
});

test("Wrangler split and D1 execution accept the single aggregate SELECT on real local migrations", async t => {
  const worker = new Miniflare(convertV4MiniflareOptions({ modules: true, script: "export default {}", d1Databases: ["DB"] }));
  t.after(() => worker.dispose());
  const db = await worker.getD1Database("DB");
  const run = sql => db.batch(wrangler.unstable_splitSqlQuery(sql).map(query => db.prepare(query)));
  for (const sql of migrations) await run(sql);
  await run("INSERT INTO user_subjects(user_key,type,title,metadata,updated_at) VALUES ('private-fixture','video','x','{',1)");
  await run("INSERT INTO user_devices(user_key,category,name,updated_at) VALUES ('other-domain','custom','x',1)");
  let response;
  const report = await auditProductionData(async (_, args) => {
    response = await run(args[args.indexOf("--command") + 1]);
    return { stdout: JSON.stringify(response) };
  });
  assert.equal(response.length, 1);
  assert.equal(response[0].meta.rows_written, 0);
  assert.equal(response[0].results.length, 1);
  assert.ok(Object.keys(response[0].results[0]).length <= 100);
  assert.equal(report.status, "review");
  assert.equal(report.baseline.ownerDomains, 2);
  assert.equal(report.review.mediaMetadataJson, 1);
});

test("incomplete results never produce zero counts, report success or echo private Wrangler output", async t => {
  const { audit, db } = fixture(t);
  db.exec("INSERT INTO user_subjects(user_key,type,title,updated_at) VALUES('fixture','anime','x',1)");
  const { baseline, review } = await audit();
  const row = { ...baseline, ...review };
  const good = { success: true, results: [row] };
  const secret = "private-fixture";
  for (const result of [
    null, [], [good, good], [{ ...good, success: false }], [{ ...good, success: "true" }],
    [{ ...good, error: secret }], [{ ...good, errors: [secret] }], [{ ...good, meta: { rows_written: 1 } }],
    [{ ...good, meta: { changed_db: true } }],
    [{ ...good, results: [] }], [{ ...good, results: [row, row] }], [{ ...good, results: [null] }],
    [{ ...good, results: [{ ...row, extra: secret }] }],
    ...[undefined, null, -1, 0.1, Number.MAX_SAFE_INTEGER + 1, "0", secret]
      .map(mediaRows => [{ ...good, results: [{ ...row, mediaRows }] }]),
  ]) {
    const report = await auditProductionData(async () => ({ stdout: JSON.stringify(result), stderr: secret }));
    assert.deepEqual(report, { status: "incomplete", reason: "result" });
  }
  assert.deepEqual(await auditProductionData(async () => ({ stdout: secret })), { status: "incomplete", reason: "result" });
  assert.deepEqual(await auditProductionData(async () => { throw Object.assign(new Error(secret), { stderr: secret }); }),
    { status: "incomplete", reason: "wrangler" });
  const cli = spawnSync(process.execPath, ["scripts/audit-production-data.mjs", "--command", secret],
    { encoding: "utf8", windowsHide: true });
  assert.equal(cli.status, 1);
  assert.deepEqual(JSON.parse(cli.stdout), { status: "incomplete", reason: "arguments" });
  assert.equal(cli.stderr, "");
});
