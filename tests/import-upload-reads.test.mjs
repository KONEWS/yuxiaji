import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { drizzle } from "drizzle-orm/d1";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import wrangler from "wrangler";
import { backupCoverHashes } from "../app/lib/backup-cover-hashes.ts";
import { galleryDuplicateQueries, uploadDuplicateQueries } from "../app/lib/duplicate-lookups.ts";
import { exportCollectionSnapshot, exportSiteBackup, siteBackupGuardStatements } from "../app/lib/site-backup-data.ts";
import { meteredD1 } from "./fixtures/d1-meter.mjs";

const upgrade = "0037_import_upload_lookups.sql";
const migrations = readdirSync("drizzle").filter(name => name.endsWith(".sql")).sort();
const migration = (db, name) => db.batch(wrangler.unstable_splitSqlQuery(
  readFileSync("drizzle/" + name, "utf8"),
).map(sql => db.prepare(sql)));

async function localDatabase(t, through = migrations.at(-1)) {
  const worker = new Miniflare(convertV4MiniflareOptions({ modules: true, script: "export default {}", d1Databases: ["DB"] }));
  t.after(() => worker.dispose());
  const db = await worker.getD1Database("DB");
  for (const name of migrations) if (name <= through) await migration(db, name);
  return db;
}

const series = "WITH RECURSIVE s(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM s WHERE i<?) ";
const hash = n => n.toString(16).padStart(64, "0");

test("0037 bounds parent-only joins and the real upload and gallery lookups before and after ANALYZE", async t => {
  const db = await localDatabase(t, "0036_receipt_redact_index.sql");
  const orm = drizzle(db);
  await db.batch([
    db.prepare(series + `INSERT INTO user_subjects
      (id,user_key,type,title,image,pixiv_pid,source_url,twitter_source,metadata,updated_at)
      SELECT i,'one',CASE WHEN i<=390 THEN 'music' ELSE 'visual' END,'item-'||i,
        CASE WHEN i<=390 THEN '/api/media-assets?v='||i END,'pix-'||i,'source-'||i,'tweet-'||i,
        json_object('imageHash',printf('%064x',i)),i FROM s`).bind(1348),
    db.prepare(series + `INSERT INTO media_storage_links (user_key,media_id,provider,path,created_at,updated_at)
      SELECT 'one',i,'local','/file/'||i,1,1 FROM s`).bind(1110),
    db.prepare(series + `INSERT INTO user_subject_images (user_key,subject_id,thumbnail,image_hash,created_at,updated_at)
      SELECT 'one',391+(i%900),'/api/media-assets?v='||(10000+i),printf('%064x',10000+i),1,1 FROM s`).bind(1120),
    db.prepare(series + `INSERT INTO agent_operations
      (user_key,agent,idempotency_key,resource,action,status_code,response_json,created_at)
      SELECT 'one','nova','key-'||i,CASE WHEN i<=390 THEN 'music_cover' ELSE 'gallery_asset' END,
        CASE WHEN i<=3800 THEN 'upload' ELSE 'update' END,201,
        json_object('imageHash',printf('%064x',i),'image','/api/media-assets?v='||i),i FROM s`).bind(6200),
    db.prepare(series + `INSERT INTO restored_cover_hashes (user_key,image,source_hash)
      SELECT 'one','/api/media-assets?v='||i,printf('%064x',50000+i) FROM s`).bind(250),
  ]);
  // The legacy reconciliation query and foreign-key cascades have only a parent ID.
  const join = db.prepare(`SELECT s.id,l.path FROM user_subjects s LEFT JOIN media_storage_links l ON l.media_id=s.id
    WHERE s.type=? AND s.user_key=? ORDER BY s.id`).bind("music", "one");
  const old = await join.all();
  assert.equal(old.results.length, 390);
  await migration(db, upgrade);
  await migration(db, upgrade);
  for (const analyzed of [false, true]) {
    if (analyzed) await db.prepare("ANALYZE").run();
    const joined = await join.all();
    assert.deepEqual(joined.results, old.results);
    assert.ok(joined.meta.rows_read < 390 * 5, "storage lookup must not rescan unrelated links per parent");

    // Compile the same Drizzle queries used by the Worker and sum the local D1 counters.
    const reads = async queries => {
      const result = await db.batch(queries.map(query => {
        const { sql, params } = query.toSQL();
        return db.prepare(sql).bind(...params);
      }));
      return result.reduce((sum, r) => sum + r.meta.rows_read, 0);
    };
    for (const key of [99999, 10311, 298, 3000, 50248]) {
      const queries = uploadDuplicateQueries(orm, "one", hash(key), null);
      // Include the fallback even when the attached match would normally avoid it.
      const total = await reads(Object.values(queries));
      assert.ok(total < 100, `upload ${key} read ${total} rows, ANALYZE=${analyzed}`);
    }
    const gallery = galleryDuplicateQueries(orm, "one");
    assert.ok(await reads([gallery.pixiv("missing"), gallery.url("new"), gallery.hash(hash(99999))]) < 100);
    assert.deepEqual(await gallery.url("tweet-915"), [{ id: 915 }]);
    assert.deepEqual(await gallery.pixiv("pix-1000"), [{ id: 1000 }]);
    assert.deepEqual((await gallery.hash(hash(620))).map(row => row.id), [620]);
  }
});

test("upload hashes keep owner, status, resource, current cover and target boundaries through migration", async t => {
  const db = await localDatabase(t, "0036_receipt_redact_index.sql");
  const orm = drizzle(db);
  const cover = "/api/media-assets?v=88";
  const digest = hash(77);
  const receipt = JSON.stringify({ imageHash: digest, thumbnailUrl: cover });
  await db.batch([
    db.prepare(`INSERT INTO user_subjects (id,user_key,type,title,image,updated_at) VALUES
      (1,'one','music','a',?,1),(2,'two','music','b',?,1),(3,'one','music','c',?,1),
      (4,'one','visual','d',NULL,1),(5,'two','visual','e',NULL,1),(6,'one','visual','f',NULL,1)`).bind(cover, cover, cover),
    db.prepare(`INSERT INTO user_subject_images (user_key,subject_id,thumbnail,image_hash,created_at,updated_at)
      VALUES ('one',4,'/a',?,1,1),('two',5,'/b',?,1,1),('one',6,'/c',?,1,1)`).bind(digest,digest,digest),
    db.prepare(`INSERT INTO agent_operations
      (user_key,agent,idempotency_key,resource,action,status_code,response_json,created_at) VALUES
      ('one','nova','malformed','music_cover','upload',200,'not JSON',1),
      ('one','nova','pending','music_cover','upload',102,?,1),
      ('two','nova','foreign','gallery_asset','upload',201,?,1),
      ('one','nova','bad-type','media','upload',201,?,1),
      ('one','nova','bad-action','gallery_asset','update',200,?,1),
      ('one','nova','failed','gallery_asset','upload',500,?,1)`).bind(receipt, receipt, receipt, receipt, receipt),
    db.prepare("INSERT INTO restored_cover_hashes VALUES ('two',?,?)").bind(cover,digest),
  ]);
  await migration(db, upgrade);
  const look = (id = 3) => uploadDuplicateQueries(orm, "one", digest, id);
  for (const q of [look().covers, look().restored, look().standalone]) assert.deepEqual(await q, []);
  assert.deepEqual((await look(6).galleries).map(x => x.existingId), [6, 4]);
  await db.prepare("UPDATE agent_operations SET status_code=299 WHERE idempotency_key='pending'").run();
  assert.deepEqual((await look().covers).map(x => x.existingId), [3, 1]);
  assert.deepEqual(await look().standalone, []);
  await db.prepare("UPDATE agent_operations SET resource='gallery_asset',status_code=200 WHERE idempotency_key='pending'").run();
  assert.deepEqual(await look().standalone, [{ image: cover }]);
  await db.prepare("INSERT INTO restored_cover_hashes VALUES ('one',?,?)").bind(cover,digest).run();
  assert.deepEqual((await look().restored).map(x => x.existingId), [1, 3]);
  await db.prepare("UPDATE user_subjects SET image=NULL WHERE user_key='one'").run();
  assert.deepEqual(await look().restored, []);
  assert.deepEqual(await look().covers, []);
  await db.prepare("UPDATE agent_operations SET status_code=300 WHERE idempotency_key='pending'").run();
  assert.deepEqual(await look().standalone, []);
});

const aliasMigration = "0040_backup_cover_aliases.sql";
const coverUrl = n => "/api/media-assets?v=" + n;
async function coverLookup(db, urls, maxReads, statements = 1) {
  const { DB, cost } = meteredD1(db);
  const result = await backupCoverHashes(DB, "one", { tables: { user_subjects: urls.map(image => ({ image })) } });
  assert.equal(cost.statements, statements);
  assert.equal(cost.writes, 0);
  assert.ok(cost.reads <= maxReads, `read ${cost.reads} rows for ${urls.length} URLs`);
  return result;
}

test("0040 seeks cover URLs without indexing original uploads or scanning repeated aliases", async t => {
  const db = await localDatabase(t, "0039_deletion_snapshot_lookup.sql");
  await db.prepare(series + `INSERT INTO agent_operations
    (user_key,agent,idempotency_key,resource,action,status_code,response_json,created_at)
    SELECT 'one','nova','receipt-'||i,'music_cover',CASE WHEN i<=1412 THEN 'upload' ELSE 'update' END,201,
      json_object('image','/api/media-assets?v='||i,'imageHash',printf('%064x',i)),i FROM s`).bind(6217).run();
  const finish = async (id, version) => {
    await db.prepare(`INSERT INTO agent_operations
      (id,user_key,agent,idempotency_key,resource,action,status_code,created_at)
      VALUES(?,'one','nova',?,'gallery_asset','upload',102,1)`).bind(id, "pending-" + id).run();
    return (await db.prepare("UPDATE agent_operations SET status_code=200,response_json=? WHERE id=?")
      .bind(JSON.stringify({ thumbnailUrl: coverUrl(version), imageHash: hash(version) }), id).run()).meta.rows_written;
  };
  const originalCost = await finish(7001, 7001);
  const [built] = await migration(db, aliasMigration);
  assert.ok(built.meta.rows_written <= 2, "direct uploads must not fill the alias index");
  assert.equal(await finish(7002, 7002), originalCost);
  const missing = coverUrl("not-a-version");
  assert.deepEqual(await coverLookup(db, [missing], 8), []);
  const urls = Array.from({ length: 612 }, (_, i) => coverUrl(i+1));
  const matches = await coverLookup(db, urls, 1900);
  assert.equal(matches.length, urls.length);
  assert.ok(matches.every(x => hash(Number(x.image.split("=")[1])) === x.sourceHash));
  assert.equal(await finish(7003, 1), originalCost + 1);
  // A concentrated distribution can turn a prefix range scan into thousands
  // of unrelated reads per URL after ANALYZE. Exercise the actual Worker SQL.
  await db.batch([
    db.prepare(series + `INSERT INTO agent_operations
      (user_key,agent,idempotency_key,resource,action,status_code,response_json,created_at)
      SELECT 'one','nova','alias-'||i,'gallery_asset','upload',200,
        json_object('thumbnailUrl','/api/media-assets?v=shared','imageHash',printf('%064x',1)),i FROM s`).bind(8200),
    db.prepare(series + `INSERT INTO restored_cover_hashes
      SELECT 'one','/api/media-assets?v=restore-'||i,printf('%064x',i) FROM s`).bind(1800),
  ]);
  for (const analyzed of [false, true]) {
    if (analyzed) await db.prepare("ANALYZE").run();
    assert.deepEqual(await coverLookup(db, [missing], 12), []);
    assert.deepEqual(await coverLookup(db, [coverUrl(9000000)], 12), []);
    assert.deepEqual(await coverLookup(db, [coverUrl(1), coverUrl("restore-10")], 24), [
      { image: coverUrl(1), sourceHash: hash(1) }, { image: coverUrl("restore-10"), sourceHash: hash(10) },
    ]);
  }
});

test("backup cover lookups keep exact URLs, legacy fallbacks, owner and all distinct original hashes", async t => {
  const db = await localDatabase(t, "0039_deletion_snapshot_lookup.sql");
  const first = coverUrl(1), second = coverUrl(2), alias = coverUrl("01&ref=月\"星");
  const receipt = (id, fields, status = 200, user = "one", resource = "music_cover", action = "upload") =>
    db.prepare(`INSERT INTO agent_operations
      (id,user_key,agent,idempotency_key,resource,action,status_code,response_json,created_at)
      VALUES(?,?,'nova',?,?,?,?,?,1)`).bind(id, user, "id-" + id, resource, action, status,
      fields ? JSON.stringify({ imageHash: hash(id), ...fields }) : "{bad");
  await db.batch([
    receipt(1, { image: first, thumbnailUrl: second }),
    receipt(2, { image: null, thumbnailUrl: second }, 299, "one", "gallery_asset"),
    receipt(3, { thumbnailUrl: first }), receipt(4, { image: first, imageHash: hash(1) }),
    receipt(5, { image: alias }), receipt(6, null), receipt(7, { image: "", thumbnailUrl: first }),
    receipt(8, { image: first }, 300), receipt(9, { image: first }, 102), receipt(10, { image: first }, 299.5),
    receipt(11, { image: first }, 200, "two"), receipt(12, { image: first }, 200, "one", "media"),
    receipt(13, { image: first }, 200, "one", "music_cover", "update"),
    receipt(14, { image: first, imageHash: "BAD" }), receipt(15, { image: coverUrl(15) }, 200, "two"),
    db.prepare("INSERT INTO restored_cover_hashes VALUES ('one',?,?),('one',?,?),('two',?,?)")
      .bind(first, hash(3), first, hash(16), first, hash(17)),
  ]);
  await migration(db, aliasMigration);
  await migration(db, aliasMigration);
  assert.deepEqual(await coverLookup(db, [null, "https://example.invalid/a"], 0, 0), []);
  assert.deepEqual(await coverLookup(db, ["01", "1&ref=0", "1.0", "1e0", "5", "6", "15"].map(coverUrl), 50), []);
  assert.deepEqual(await coverLookup(db, [second, first, alias, first], 50), [
    { image: alias, sourceHash: hash(5) },
    { image: first, sourceHash: hash(1) }, { image: first, sourceHash: hash(3) },
    { image: first, sourceHash: hash(16) }, { image: second, sourceHash: hash(2) },
  ]);
  const many = Array.from({ length: 2300 }, (_, i) => coverUrl(i + "&ref=" + "月".repeat(140)));
  assert.deepEqual(await coverLookup(db, [alias, ...many, second, alias], 9500, 2), [
    { image: alias, sourceHash: hash(5) }, { image: second, sourceHash: hash(2) },
  ]);
  await db.prepare("UPDATE agent_operations SET status_code=500 WHERE id=5").run();
  assert.deepEqual(await coverLookup(db, [alias], 12), []);
});

test("single-part import and restore guards compare nullable fields, ownership and all backup tables", async t => {
  const db = await localDatabase(t);
  await db.batch([
    db.prepare(series + `INSERT INTO user_subjects (id,user_key,type,title,global_score,updated_at)
      SELECT i,'one','visual','item-'||i,7.5,1 FROM s`).bind(390),
    db.prepare("INSERT INTO user_subjects (id,user_key,type,title,updated_at) VALUES (400,'two','visual','other',1)"),
    db.prepare("INSERT INTO user_subject_images (user_key,subject_id,thumbnail,created_at,updated_at) VALUES ('one',1,'/a',1,1)"),
    db.prepare("INSERT INTO media_storage_links (user_key,media_id,provider,path,created_at,updated_at) VALUES ('one',1,'local','/a',1,1)"),
    db.prepare("INSERT INTO user_devices (user_key,name,category,price,updated_at) VALUES ('one','test','audio',1.5,1)"),
    db.prepare("INSERT INTO user_state (user_key,anime_json,updated_at) VALUES ('one','[]',1)"),
    db.prepare(`INSERT INTO anime_airing_schedule (subject_id,title,weekday,season,year,source,last_checked,created_at,updated_at)
      VALUES (1,'test',1,'autumn',2026,'custom',1,1,1)`),
  ]);
  const snapshot = await exportSiteBackup(db, "one");
  const guards = () => siteBackupGuardStatements(db, "one", snapshot);
  for (const analyzed of [false, true]) {
    if (analyzed) await db.prepare("ANALYZE").run();
    const rows = await db.batch(guards());
    assert.equal(rows.length, 12);
    assert.ok(rows.reduce((sum, r) => sum + r.meta.rows_read, 0) < 390 * 4);
  }
  for (const change of [
    "UPDATE user_subjects SET user_key=CASE id WHEN 390 THEN 'two' ELSE 'one' END WHERE id IN (390,400)",
    "UPDATE user_subjects SET global_score=NULL WHERE id=1",
    "UPDATE user_subjects SET updated_at=2 WHERE id=390",
    "UPDATE user_subject_images SET width=0",
    "UPDATE media_storage_links SET note='changed'",
    "UPDATE user_devices SET price=1.51",
    "UPDATE user_state SET collections_json='[\"new\"]'",
    "UPDATE anime_airing_schedule SET next_episode=1",
  ]) {
    await assert.rejects(db.batch([db.prepare(change), ...guards()]), /malformed JSON/i);
    await db.batch(guards());
  }
  // Do not let SQLite coerce a numeric-looking string to the stored integer.
  snapshot.tables.user_subjects[0].updated_at = "1";
  await assert.rejects(db.batch(guards()), /malformed JSON/i);
});

test("multi-part import guards read each ID directly and detect equal-count changes in any part", async t => {
  const db = await localDatabase(t);
  await db.prepare(series + `INSERT INTO user_subjects (id,user_key,type,title,note,updated_at)
    SELECT i*2,'one','music','item-'||i,printf('%0*d',18000,i),1 FROM s`).bind(250).run();
  const snapshot = await exportCollectionSnapshot(db, "one");
  const guards = () => siteBackupGuardStatements(db, "one", snapshot, ["user_subjects"]);
  assert.ok(guards().length >= 6);
  await db.prepare("INSERT INTO user_subjects(id,user_key,type,title,updated_at) VALUES (3,'two','music','other',1)").run();
  const check = await db.batch(guards());
  assert.ok(check.reduce((sum, r) => sum + r.meta.rows_read, 0) < 250 * 4);
  for (const change of [
    "UPDATE user_subjects SET title='changed' WHERE id=2",
    "UPDATE user_subjects SET note='changed' WHERE id=250",
    "UPDATE user_subjects SET image='/changed' WHERE id=500",
    "UPDATE user_subjects SET id=501 WHERE id=500",
    "UPDATE user_subjects SET user_key='two' WHERE id=500",
    "DELETE FROM user_subjects WHERE id=500",
  ]) {
    await assert.rejects(db.batch([db.prepare(change), ...guards()]), /malformed JSON/i);
    // A rejected guard must also roll back the earlier statement.
    await db.batch(guards());
  }
});
