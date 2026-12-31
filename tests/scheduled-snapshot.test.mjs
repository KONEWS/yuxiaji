import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import wrangler from "wrangler";
import { meteredD1 } from "./fixtures/d1-meter.mjs";
import { exportSiteBackup, siteBackupFingerprint, snapshotSequences } from "../app/lib/site-backup-data.ts";
import { readRecord, recordKey, saveRecord } from "../app/lib/backup/archive-store.ts";
import { scheduledSnapshot, sealSnapshot } from "../app/lib/backup/scheduled-snapshot.ts";
import { snapshotColumns, versionFields } from "../app/lib/backup/snapshot-versions.ts";

const upgrade = "0041_backup_table_versions.sql";
const migrations = readdirSync("drizzle").filter(file => file.endsWith(".sql")).sort();
const migrate = (db, file) => db.batch(wrangler.unstable_splitSqlQuery(
  readFileSync("drizzle/" + file, "utf8"),
).map(sql => db.prepare(sql)));

async function fixture(t, legacy = false) {
  const worker = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: "export default {}", d1Databases: ["DB"], r2Buckets: ["BUCKET"],
  }));
  t.after(() => worker.dispose());
  const DB = await worker.getD1Database("DB");
  for (const file of migrations) if (!legacy || file < upgrade) await migrate(DB, file);
  return { DB, BUCKET: await worker.getR2Bucket("BUCKET") };
}

const subject = "INSERT INTO user_subjects (id,user_key,type,title,updated_at) VALUES (1,'one','anime','item',1)";
const inserts = {
  user_subjects: subject,
  user_subject_images: "INSERT INTO user_subject_images (id,user_key,subject_id,thumbnail,created_at,updated_at) VALUES (1,'one',1,'https://example.invalid/1',1,1)",
  media_storage_links: "INSERT INTO media_storage_links (id,user_key,media_id,provider,path,created_at,updated_at) VALUES (1,'one',1,'local','/one',1,1)",
  user_devices: "INSERT INTO user_devices (id,user_key,name,category,updated_at) VALUES (1,'one','device','audio',1)",
  anime_airing_schedule: "INSERT INTO anime_airing_schedule (id,subject_id,title,weekday,air_time,season,year,source,last_checked,created_at,updated_at) VALUES (1,1,'schedule',2,'22:00','winter',2026,'custom',1,1,1)",
};

test("0041 tracks one table per mutation and retains browser invalidation with the original write cost", async t => {
  const { DB: baseline } = await fixture(t, true);
  const { DB: db } = await fixture(t, true);
  const live = () => db.prepare("SELECT * FROM library_versions WHERE id=1").first();
  const before = await live();
  await migrate(db, upgrade);
  let last = await live();
  for (const [key, value] of Object.entries(before)) assert.equal(last[key], value);
  for (const field of versionFields) assert.match(last[field], /^[A-F0-9]{32}$/);
  const change = async (table, sql) => {
    const old = await baseline.prepare(sql).run();
    const next = await db.prepare(sql).run();
    assert.ok(old.meta.rows_written > 0);
    assert.equal(next.meta.rows_written, old.meta.rows_written, sql);
    assert.equal(next.meta.rows_read, old.meta.rows_read, sql);
    const versions = await live();
    const changed = Object.keys(versions).filter(key => versions[key] !== last[key]).sort();
    const expected = new Set([snapshotColumns[table]]);
    if (table === "user_subjects" || table === "anime_airing_schedule") expected.add("airing");
    if (table !== "user_devices" && table !== "anime_airing_schedule") expected.add("media");
    assert.deepEqual(changed, [...expected].sort(), sql);
    last = versions;
  };
  for (const [table, sql] of Object.entries(inserts)) {
    await change(table, sql);
    await change(table, `UPDATE ${table} SET updated_at=updated_at WHERE id=1`);
  }
  for (const table of Object.keys(inserts).reverse()) await change(table, `DELETE FROM ${table} WHERE id=1`);
});

test("one sequence scan preserves missing, null, duplicate and deleted high-water marks", async t => {
  const { DB: db } = await fixture(t);
  await db.batch([subject, "DELETE FROM user_subjects",
    "INSERT INTO sqlite_sequence(name,seq) VALUES ('user_subjects',72),('user_subjects',8),('user_devices',NULL),('other',600)",
  ].map(sql => db.prepare(sql)));
  const old = await db.prepare("SELECT " + Object.keys(inserts).map(table =>
    `coalesce((SELECT max(seq) FROM sqlite_sequence WHERE name='${table}'),0) AS ${table}`).join(",")).all();
  const current = await snapshotSequences(db).all();
  assert.deepEqual(current.results, old.results);
  assert.equal(current.results[0].user_subjects, 72);
  assert.equal(current.results[0].user_devices, 0);
  assert.equal(current.meta.rows_read * 5, old.meta.rows_read);
  assert.equal(current.meta.rows_written, 0);
});

async function saveBase(env, snapshot, user = "one", id = "daily-2026-12-22") {
  const { data, versions } = snapshot;
  assert.ok(versions);
  const dataSha256 = await siteBackupFingerprint(data);
  await saveRecord(env.BUCKET, user, {
    id, kind: "scheduled", status: "complete", counts: data.counts, manifest: { assets: [], data, dataSha256 },
    snapshotStamp: await sealSnapshot(user, id, dataSha256, versions),
  });
  return id;
}

async function compare(env, previousId, user = "one", beforeBatch) {
  const { DB, cost } = meteredD1(env.DB);
  const batch = DB.batch;
  if (beforeBatch) DB.batch = async statements => { await beforeBatch(); return batch(statements); };
  const snapshot = await scheduledSnapshot({ ...env, DB }, user, previousId);
  const expected = await exportSiteBackup(env.DB, user);
  assert.deepEqual(snapshot.data.tables, expected.tables);
  assert.deepEqual(snapshot.data.counts, expected.counts);
  assert.deepEqual(snapshot.data.sequences, expected.sequences);
  assert.equal(await siteBackupFingerprint(snapshot.data), await siteBackupFingerprint(expected));
  assert.equal(cost.writes, 0);
  return { ...snapshot, ...cost };
}

test("scheduled exports skip stable tables, including after ANALYZE, and keep a fresh snapshot across edits", async t => {
  const env = await fixture(t);
  const { DB: db } = env;
  const seed = (n, sql) => db.prepare(`WITH RECURSIVE s(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM s WHERE i<${n}) ` + sql);
  await db.batch([
    seed(420, "INSERT INTO user_subjects(id,user_key,type,title,updated_at) SELECT i,'one','anime','item-'||i,1 FROM s"),
    seed(355, "INSERT INTO user_subject_images(id,user_key,subject_id,thumbnail,created_at,updated_at) SELECT i,'one',i,'https://example.invalid/'||i,1,1 FROM s"),
    seed(300, "INSERT INTO media_storage_links(id,user_key,media_id,provider,path,created_at,updated_at) SELECT i,'one',i,'local','/file/'||i,1,1 FROM s"),
    seed(80, "INSERT INTO user_devices(id,user_key,name,category,updated_at) SELECT i,'one','device-'||i,'audio',1 FROM s"),
    seed(190, "INSERT INTO anime_airing_schedule(id,subject_id,title,weekday,air_time,season,year,source,last_checked,created_at,updated_at) SELECT i,i,'release-'||i,2,'22:00','winter',2026,'custom',1,1,1 FROM s"),
    db.prepare("INSERT INTO user_state(user_key,anime_json,updated_at) VALUES('one','[]',1)"),
    db.prepare("INSERT INTO user_subjects(id,user_key,type,title,updated_at) VALUES(9900,'other','music','foreign',1)"),
  ]);
  for (const analyze of [false, true]) {
    if (analyze) await db.prepare("ANALYZE").run();
    const first = await compare(env);
    assert.equal(first.data.counts.subjects, 420);
    assert.ok(first.reads >= 1346);
    const id = await saveBase(env, first, "one", "daily-test-" + Number(analyze));
    let stable = await compare(env, id);
    assert.ok(stable.reads < 70, `stable cost ${stable.reads}`);
    assert.equal(stable.statements, 9);
    // Neither of these changes requires the reusable tables to be read again.
    await db.batch([
      db.prepare("UPDATE user_state SET primary_color='#111111' WHERE user_key='one'"),
      db.prepare("UPDATE sqlite_sequence SET seq=seq+500 WHERE name='user_subject_images'"),
    ]);
    stable = await compare(env, id);
    assert.ok(stable.reads < 70);
    assert.equal(stable.data.sequences.user_subject_images, first.data.sequences.user_subject_images + 500);
    let priorId = id;
    for (const [table, set, count] of [
      ["user_subjects", "title=title||'new'", 420],
      ["user_subject_images", "width=coalesce(width,1)+1", 355],
      ["media_storage_links", "label=label||'new'", 300],
      ["user_devices", "review=review||'new'", 80],
      ["anime_airing_schedule", "title=title||'new'", 190],
    ]) {
      // Commit after the R2 read and immediately before the actual batch.
      const changed = await compare(env, priorId, "one", () => db.prepare(`UPDATE ${table} SET ${set} WHERE id=1`).run());
      assert.equal(changed.statements, 9);
      assert.ok(changed.reads >= count && changed.reads <= count + 70, `${table} cost ${changed.reads}`);
      priorId = await saveBase(env, changed, "one", "daily-test-" + Number(analyze) + "-" + count);
    }
    assert.ok((await compare(env, priorId)).reads < 70);
  }
});

test("reuse is scoped to verified scheduled records and falls back on corrupt, old or mismatched sources", async t => {
  const env = await fixture(t);
  const { DB: db, BUCKET: bucket } = env;
  await db.batch(Object.values(inserts).map(sql => db.prepare(sql)));
  const current = await compare(env);
  const id = await saveBase(env, current);
  const key = await recordKey("one", id);
  const original = await readRecord(bucket, "one", id);
  const write = async record => bucket.put(key, JSON.stringify(record));
  const cold = current.reads;
  for (const mutate of [
    record => { delete record.snapshotStamp; },
    record => { record.status = "pending"; },
    record => { record.kind = "uploaded"; },
    record => { record.id += "-wrong"; },
    record => { record.snapshotStamp.versions.backup_links = "F".repeat(32); },
    record => { record.manifest.data.tables.user_subjects[0].title = "wrong"; },
    record => { record.manifest.data = null; },
  ]) {
    const modified = structuredClone(original);
    mutate(modified);
    await write(modified);
    assert.equal((await compare(env, id)).reads, cold);
  }
  await bucket.put(key, "{broken");
  assert.equal((await compare(env, id)).reads, cold);
  await bucket.delete(key);
  assert.equal((await compare(env, id)).reads, cold);
  await bucket.put(await recordKey("other", id), JSON.stringify(original));
  assert.equal((await compare(env, id, "other")).data.counts.subjects, 0);
  await write(original);
  await db.prepare("DELETE FROM user_devices").run();
  assert.equal((await compare(env, id)).data.counts.devices, 0);
  await db.prepare("UPDATE library_versions SET backup_subjects='' WHERE id=1").run();
  assert.equal((await compare(env, id)).versions, undefined);
  await db.prepare("DELETE FROM library_versions").run();
  assert.equal((await compare(env, id)).versions, undefined);
});

test("a missing or same-named no-op trigger cannot mask updates from a previous scheduled copy", async t => {
  const env = await fixture(t);
  const { DB: db } = env;
  await db.prepare(subject).run();
  const id = await saveBase(env, await compare(env));
  await db.prepare("DROP TRIGGER library_version_user_subjects_update").run();
  await db.prepare("UPDATE user_subjects SET title='after' WHERE id=1").run();
  assert.equal((await compare(env, id)).versions, undefined);
  await db.prepare("CREATE TRIGGER library_version_user_subjects_update AFTER UPDATE ON user_subjects BEGIN SELECT 1; END").run();
  assert.equal((await compare(env, id)).versions, undefined);
  assert.equal((await compare(env)).versions, undefined);
});
