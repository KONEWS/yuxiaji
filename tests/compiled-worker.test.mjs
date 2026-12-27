import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import wrangler from "wrangler";
import { seedUploadUsage } from "./fixtures/upload-usage.mjs";

const endpoint = "http://localhost/api/agent/gallery/upload";
// Static lossless WebPs, 8x4 and 4x2, respectively.
const display = Buffer.from("UklGRh4AAABXRUJQVlA4TBEAAAAvB8AAAAdQ1UZ0t/+BiOh/AAA=", "base64");
const preview = Buffer.from("UklGRh4AAABXRUJQVlA4TBEAAAAvA0AAAAdQ1UZ0t/+BiOh/AAA=", "base64");

function compiledWorker(bindings, outboundService) {
  const root = resolve("dist/server");
  const config = JSON.parse(readFileSync(join(root, "wrangler.json"), "utf8"));
  const main = resolve(root, config.main);
  const scripts = readdirSync(root, { recursive: true }).filter(name => name.endsWith(".js")).map(name => resolve(root, name));
  const paths = [main, ...scripts.filter(path => path !== main)];
  return new Miniflare(convertV4MiniflareOptions({
    modulesRoot: root,
    modules: paths.map(path => ({ type: "ESModule", path })),
    compatibilityDate: config.compatibility_date,
    compatibilityFlags: config.compatibility_flags,
    d1Databases: ["DB"],
    r2Buckets: ["BUCKET"],
    // No Images binding. Neither uploads nor retries should need it.
    bindings, outboundService,
  }));
}

test("a declared oversized gallery upload is rejected without waiting for its body", async t => {
  const worker = compiledWorker({});
  t.after(() => worker.dispose());
  const url = new URL(new URL(endpoint).pathname, await worker.ready);
  const response = await new Promise((resolve, reject) => {
    const req = httpRequest(url, {
      method: "POST",
      headers: { "content-type": "multipart/form-data; boundary=oversize", "content-length": 21 * 1024 * 1024 + 1, connection: "close" },
    }, resolve);
    req.on("error", reject);
    req.setTimeout(5000, () => req.destroy(new Error("Worker waited for an oversized body")));
    t.after(() => req.destroy());
    req.flushHeaders();
  });
  let json = "";
  for await (const chunk of response.setEncoding("utf8")) json += chunk;
  assert.equal(response.statusCode, 413);
  assert.equal(response.headers["cache-control"], "no-store");
  assert.equal(JSON.parse(json).code, "upload_too_large");
});

async function post(worker, token, key, gallery, source, options = {}) {
  const form = new FormData();
  for (const [field, value] of Object.entries(options)) form.set(field, String(value));
  if (gallery != null) form.set("galleryId", String(gallery));
  form.set("uploadMode", "prepared-v1");
  form.set("sourceSha256", source);
  form.set("display", new Blob([display], { type: "image/webp" }), "display.webp");
  form.set("wallPreview", new Blob([preview], { type: "image/webp" }), "wall.webp");
  const req = new Request(endpoint, { method: "POST", body: form });
  const response = await worker.dispatchFetch(endpoint, {
    method: "POST",
    headers: {
      authorization: "Bearer " + token,
      "idempotency-key": key,
      "content-type": req.headers.get("content-type"),
    },
    body: await req.arrayBuffer(),
  });
  const body = await response.json();
  assert.equal(Object.hasOwn(body, "objectKey"), false);
  assert.equal(Object.hasOwn(body.asset ?? {}, "objectKey"), false);
  return { status: response.status, replay: response.headers.get("x-idempotent-replay"), body };
}

// Only for new, locally issued numeric uploads. External and restored images may have no asset ID.
function uploadedPairKey(owner, body) {
  assert.ok(Number.isSafeInteger(body.assetId) && body.assetId > 0);
  assert.equal(body.thumbnailUrl, "/api/media-assets?v=" + body.assetId);
  assert.equal(body.asset.thumbnailUrl, body.thumbnailUrl);
  return "media-assets/" + createHash("sha256").update(owner).digest("hex") + "/gallery/" + body.assetId;
}

async function isolatedWorker(t, overrides = {}, outboundService) {
  const owner = "isolated-owner";
  const nova = randomUUID();
  const hikari = randomUUID();
  const worker = compiledWorker({ DEFAULT_USER_ID: owner, YUEXIAJI_NOVA_TOKEN: nova, YUEXIAJI_HIKARI_TOKEN: hikari, ...overrides }, outboundService);
  t.after(() => worker.dispose());
  const db = await worker.getD1Database("DB");
  for (const name of readdirSync("drizzle").filter(file => file.endsWith(".sql")).sort()) {
    const sql = wrangler.unstable_splitSqlQuery(readFileSync(join("drizzle", name), "utf8"));
    await db.batch(sql.map(query => db.prepare(query)));
  }
  return { db, worker, owner, nova, hikari };
}

test("compiled MCP accepts existing grants, enforces their scope and observes immediate revocation", async t => {
  const { db, worker, owner, nova } = await isolatedWorker(t);
  const resource = "http://localhost/mcp";
  const token = "yx_access_" + randomBytes(32).toString("base64url");
  const hash = createHash("sha256").update(token).digest("hex");
  const scopes = JSON.stringify(["content:read"]);
  const now = Date.now();
  await db.batch([
    db.prepare("INSERT INTO mcp_oauth_clients(client_id,client_name,redirect_uris_json,created_at) VALUES('client','Fixture','[]',?)").bind(now),
    db.prepare("INSERT INTO mcp_oauth_grants(id,user_key,client_id,resource,scopes_json,created_at) VALUES('grant',?,'client',?,?,?)")
      .bind(owner, resource, scopes, now),
    db.prepare(`INSERT INTO mcp_oauth_tokens(token_hash,grant_id,client_id,resource,token_type,scopes_json,created_at,expires_at)
      VALUES(?,'grant','client',?,'access',?,?,?)`).bind(hash, resource, scopes, now, now + 60000),
  ]);
  const send = async (method, params = {}, bearer = token) => {
    const response = await worker.dispatchFetch(resource, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + bearer },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    return { status: response.status, body: await response.json() };
  };
  assert.equal((await send("tools/list", {}, nova)).status, 401);
  assert.equal((await send("tools/list")).body.result.tools.length, 17);
  const info = await send("tools/call", { name: "connection_info" });
  assert.deepEqual(info.body.result.structuredContent.scopes, ["content:read"]);
  const denied = await send("tools/call", { name: "create_media", arguments: {
    type: "visual", title: "Out of scope", idempotencyKey: "read-only-grant",
  } });
  assert.equal(denied.body.result.isError, true);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM user_subjects").first()).n, 0);
  await db.prepare("UPDATE mcp_oauth_grants SET revoked_at=? WHERE id='grant'").bind(Date.now()).run();
  assert.equal((await send("tools/list")).status, 401);
});

test("compiled Worker rejects raw originals with or without a legacy mode before writes", async t => {
  const { db, worker, nova } = await isolatedWorker(t);
  const form = new FormData();
  form.set("image", new Blob([display], { type: "image/webp" }), "original.webp");
  form.set("idempotencyKey", "original-upload");
  for (const mode of [undefined, "legacy"]) {
    if (mode) form.set("uploadMode", mode);
    const req = new Request(endpoint, { method: "POST", body: form });
    const response = await worker.dispatchFetch(endpoint, {
      method: "POST", body: await req.arrayBuffer(),
      headers: { authorization: "Bearer " + nova, "content-type": req.headers.get("content-type") },
    });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /prepared-v1/);
  }
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM agent_operations").first()).n, 0);
  assert.equal((await (await worker.getR2Bucket("BUCKET")).list()).objects.length, 0);
});

test("prepared uploads reuse pre-existing gallery objects without dimensions or preview metadata", async t => {
  const { db, worker, owner, nova } = await isolatedWorker(t);
  const hash = "f".repeat(64);
  const url = "/api/media-assets?v=789";
  const key = "media-assets/" + createHash("sha256").update(owner).digest("hex") + "/gallery/789";
  const r2 = await worker.getR2Bucket("BUCKET");
  await r2.put(key, display);
  await db.prepare("INSERT INTO user_subjects(id,user_key,type,title,updated_at) VALUES(90,?,'visual','Historical',1)").bind(owner).run();
  await db.prepare("INSERT INTO user_subject_images(user_key,subject_id,thumbnail,image_hash,is_cover,created_at,updated_at) VALUES(?,90,?,?,1,1,1)").bind(owner, url, hash).run();
  const result = await post(worker, nova, "existing-image", 90, hash);
  assert.equal(result.status, 200);
  assert.equal(result.body.skipped, true);
  assert.equal(result.body.thumbnailUrl, url);
  assert.equal(result.body.images.length, 1);
  assert.deepEqual(Buffer.from(await (await r2.get(key + ".wall-v1.webp")).arrayBuffer()), preview);
  assert.equal((await r2.list()).objects.length, 2);
  assert.equal((await db.prepare("SELECT COUNT(upload_confirmed_at) AS n FROM agent_operations").first()).n, 0);
});

test("compiled Worker accepts both agents' prepared uploads without Images and keeps one pair per original", async t => {
  const { db, worker, owner, nova, hikari } = await isolatedWorker(t);
  await db.prepare("INSERT INTO user_subjects(id,user_key,type,title,updated_at) VALUES(91,?,'visual','Compiled WebP',1)").bind(owner).run();
  const probe = await worker.dispatchFetch(endpoint);
  assert.equal(probe.status, 405);
  assert.equal(probe.headers.get("allow"), "POST");
  assert.deepEqual((await probe.json()).uploadModes, ["prepared-v1"]);
  const hash = "a".repeat(64);
  assert.equal((await post(worker, randomUUID(), "invalid", 91, hash)).status, 401);
  const first = await post(worker, nova, "nova-test", 91, hash);
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(first.body.uploadMode, "prepared-v1");
  const again = await post(worker, nova, "nova-test", 91, hash);
  assert.equal(again.replay, "true");
  assert.deepEqual(again.body, first.body);
  const second = await post(worker, hikari, "hikari-test", 91, hash);
  assert.equal(second.status, 200, JSON.stringify(second.body));
  assert.equal(second.body.skipped, true);
  assert.equal(second.body.thumbnailUrl, first.body.thumbnailUrl);
  const r2 = await worker.getR2Bucket("BUCKET");
  const key = uploadedPairKey(owner, first.body);
  const primary = await r2.get(key);
  assert.equal(primary.customMetadata.wallPreview, "provided");
  assert.deepEqual(Buffer.from(await primary.arrayBuffer()), display);
  assert.deepEqual(Buffer.from(await (await r2.get(key + ".wall-v1.webp")).arrayBuffer()), preview);
  assert.equal((await r2.list()).objects.length, 2);
  const rows = await db.prepare("SELECT width,height,image_hash FROM user_subject_images WHERE subject_id=91").all();
  assert.deepEqual(rows.results, [{ width: 8, height: 4, image_hash: hash }]);
  assert.equal((await post(worker, hikari, "hikari-new", 91, "b".repeat(64))).status, 201);
  assert.equal((await r2.list()).objects.length, 4);

  const same = "c".repeat(64);
  const race = await Promise.all([nova, hikari, nova, hikari].map((agent, i) =>
    post(worker, agent, "concurrent-" + i, 91, same)));
  assert.deepEqual(race.map(item => item.status).sort(), [200, 200, 200, 201]);
  assert.equal(new Set(race.map(item => item.body.thumbnailUrl)).size, 1);
  assert.equal((await r2.list()).objects.length, 6);
  const totals = await db.prepare("SELECT COUNT(*) AS n, SUM(is_cover) AS covers FROM user_subject_images WHERE subject_id=91").first();
  assert.deepEqual(totals, { n: 3, covers: 1 });
  const firstCover = await db.prepare("SELECT thumbnail FROM user_subjects WHERE id=91").first();
  assert.equal(firstCover.thumbnail, first.body.thumbnailUrl);

  // Leave a single free slot, then race two distinct original hashes.
  await db.prepare(`WITH RECURSIVE n(i) AS (SELECT 4 UNION ALL SELECT i+1 FROM n WHERE i<59)
    INSERT INTO user_subject_images(user_key,subject_id,thumbnail,sort_order,created_at,updated_at)
    SELECT ?,91,'fixture-' || i,i-1,1,1 FROM n`).bind(owner).run();
  const finalSlot = await Promise.all([
    post(worker, nova, "last-slot-1", 91, "d".repeat(64)),
    post(worker, hikari, "last-slot-2", 91, "e".repeat(64)),
  ]);
  assert.deepEqual(finalSlot.map(item => item.status).sort(), [201, 409]);
  const filled = await db.prepare("SELECT COUNT(*) AS n, SUM(is_cover) AS covers FROM user_subject_images WHERE subject_id=91").first();
  assert.deepEqual(filled, { n: 60, covers: 1 });
  assert.equal((await r2.list()).objects.length, 8);
  const usage = await db.prepare(`SELECT COUNT(upload_confirmed_at) AS n, SUM(upload_display_bytes) AS d,
    SUM(upload_preview_bytes) AS p FROM agent_operations`).first();
  assert.deepEqual(usage, { n: 4, d: 4 * display.length, p: 4 * preview.length });
});

test("oversized gallery receipts omit only the image list, replay identically and count the new pair once", async t => {
  const fixture = await isolatedWorker(t);
  const { db, worker, owner, nova } = fixture;
  const read = await browserApi(fixture);
  const legacy = "https://example.invalid/" + "a".repeat(3500);
  await db.prepare("INSERT INTO user_subjects(id,user_key,type,title,thumbnail,updated_at) VALUES(92,?,'visual','Long URLs',?,1)")
    .bind(owner, legacy + "1").run();
  await db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<59)
    INSERT INTO user_subject_images(user_key,subject_id,thumbnail,sort_order,is_cover,created_at,updated_at)
    SELECT ?,92,? || i,i-1,i=1,1,1 FROM n`).bind(owner, legacy).run();
  const hash = "b".repeat(64);
  const upload = key => post(worker, nova, key, 92, hash);
  const first = await upload("large-gallery");
  assert.equal(first.status, 201);
  const replay = await upload("large-gallery");
  assert.equal(replay.status, first.status);
  assert.equal(replay.replay, "true");
  assert.deepEqual(replay.body, first.body);
  assert.equal(Object.hasOwn(first.body, "images"), false);
  assert.equal(first.body.ok, true);
  assert.equal(first.body.agent, "nova");
  assert.equal(first.body.source, "openclaw");
  assert.equal(first.body.uploadMode, "prepared-v1");
  assert.equal(first.body.galleryId, 92);
  assert.equal(first.body.imageHash, hash);
  assert.equal(first.body.asset.imageHash, hash);
  assert.equal(first.body.galleryImage.subjectId, 92);
  assert.equal(first.body.galleryImage.imageHash, hash);
  assert.equal(first.body.galleryImage.thumbnail, first.body.thumbnailUrl);
  const key = uploadedPairKey(owner, first.body);
  const receipt = await db.prepare("SELECT status_code,response_json,upload_display_bytes,upload_preview_bytes FROM agent_operations").first();
  assert.equal(receipt.status_code, 201);
  assert.deepEqual(JSON.parse(receipt.response_json), first.body);
  assert.ok(!receipt.response_json.includes(key));
  assert.equal(receipt.upload_display_bytes, display.length);
  assert.equal(receipt.upload_preview_bytes, preview.length);

  const duplicate = await upload("same-original");
  assert.equal(duplicate.status, 200);
  assert.equal(duplicate.body.skipped, true);
  assert.equal(duplicate.body.warnings[0].code, "duplicate_file");
  assert.equal(Object.hasOwn(duplicate.body, "images"), false);
  assert.deepEqual(duplicate.body.galleryImage, first.body.galleryImage);
  assert.deepEqual(await upload("same-original"), { ...duplicate, replay: "true" });
  const detail = await worker.dispatchFetch("http://localhost/api/agent/gallery?id=92", {
    headers: { authorization: "Bearer " + nova },
  });
  assert.equal(detail.status, 200);
  const { gallery } = await detail.json();
  assert.equal(gallery.images.length, 60);
  assert.ok(JSON.stringify(gallery.images).length > 200_000);
  assert.ok(gallery.images.slice(0, 59).every((image, i) => image.thumbnail === legacy + (i + 1) && image.isCover === (i === 0)));
  assert.deepEqual(gallery.images[59], first.body.galleryImage);
  const bucket = await worker.getR2Bucket("BUCKET");
  assert.equal((await bucket.list()).objects.length, 2);
  assert.deepEqual(Buffer.from(await (await bucket.get(key)).arrayBuffer()), display);
  assert.deepEqual(Buffer.from(await (await bucket.get(key + ".wall-v1.webp")).arrayBuffer()), preview);
  assert.deepEqual((await read("/api/upload-usage")).body.total, { count: 1, bytes: display.length + preview.length });
});

test("monthly upload usage is admin-only, owner-scoped, private and never blocks a threshold crossing", async t => {
  const codex = randomUUID();
  const fixture = await isolatedWorker(t, { YUEXIAJI_CODEX_TOKEN: codex });
  const { db, worker, owner, nova, hikari } = fixture;
  const read = await browserApi(fixture);
  const path = "/api/upload-usage?userKey=other&agent=hikari&month=2000-01";
  for (const headers of [{}, { authorization: "Bearer " + nova }]) {
    assert.equal((await worker.dispatchFetch("http://localhost" + path, { headers })).status, 401);
  }
  assert.deepEqual((await read(path)).body.total, { count: 0, bytes: 0 });
  const { month, start } = await seedUploadUsage(db, owner);
  const decoy = (user, agent, status, time, action = "upload") => db.prepare(`INSERT INTO agent_operations
    (user_key,agent,idempotency_key,resource,action,status_code,response_json,upload_display_bytes,
     upload_preview_bytes,upload_confirmed_at,created_at) VALUES(?,?,?,'gallery_asset',?,?,'{"objectKey":"private"}',999,99,?,?)`)
    .bind(user, agent, randomUUID(), action, status, time, start);
  await db.batch([
    decoy(owner, "hikari", 201, start - 1), decoy(owner, "nova", 201, Date.now() + 35 * 86400000),
    decoy("other", "nova", 201, start), decoy(owner, "browser", 201, start),
    decoy(owner, "nova", 502, start), decoy(owner, "nova", 102, start), decoy(owner, "codex", 201, null),
    decoy(owner, "nova", 201, start, "create"),
    db.prepare("UPDATE agent_operations SET response_json=? WHERE agent='nova'").bind(JSON.stringify({ objectKey: "private", token: nova })),
  ]);
  const response = await read(path, "GET", undefined, true);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control"), /private, no-store/);
  const MiB = 1024 ** 2;
  assert.deepEqual(await response.json(), {
    month, thresholds: { count: 1000, bytes: 1024 * MiB },
    byAgent: [
      { agent: "nova", count: 1000, displayBytes: 468.75 * MiB, previewBytes: 31.25 * MiB, bytes: 500 * MiB, countWarning: true, bytesWarning: false },
      { agent: "hikari", count: 256, displayBytes: 992 * MiB, previewBytes: 32 * MiB, bytes: 1024 * MiB, countWarning: false, bytesWarning: true },
      { agent: "codex", count: 48, displayBytes: 28.5 * MiB, previewBytes: 1.5 * MiB, bytes: 30 * MiB, countWarning: false, bytesWarning: false },
      { agent: "chatgpt", count: 8, displayBytes: 2 * MiB, previewBytes: 0, bytes: 2 * MiB, countWarning: false, bytesWarning: false },
    ], total: { count: 1312, bytes: 1556 * MiB },
  });
  // The same original stored independently at three fresh URLs counts three times.
  for (const token of [nova, hikari, codex]) {
    const upload = () => post(worker, token, "standalone", null, "a".repeat(64));
    assert.equal((await upload()).status, 201);
    assert.equal((await upload()).replay, "true");
  }
  const updated = (await read(path)).body;
  assert.deepEqual(updated.byAgent.map(row => row.count), [1001, 257, 49, 8]);
  assert.deepEqual(updated.total, { count: 1315, bytes: 1556 * MiB + 3 * (display.length + preview.length) });
  await db.prepare("UPDATE admin_account SET must_change_password=1").run();
  assert.equal((await read(path)).status, 403);
});

test("failed upload confirmation keeps the idempotency lock and a failed report never shows a false zero", async t => {
  const fixture = await isolatedWorker(t);
  const { db, worker, nova } = fixture;
  const read = await browserApi(fixture);
  await db.prepare(`CREATE TRIGGER reject_confirmation BEFORE UPDATE OF upload_confirmed_at
    ON agent_operations BEGIN SELECT RAISE(ABORT,'private fixture error'); END`).run();
  const upload = () => post(worker, nova, "confirm-failure", null, "f".repeat(64));
  const failed = await upload();
  assert.equal(failed.status, 500);
  assert.equal(failed.body.retryable, false);
  assert.ok(!JSON.stringify(failed.body).includes("private fixture"));
  assert.deepEqual(await db.prepare("SELECT status_code,upload_confirmed_at,upload_display_bytes FROM agent_operations").first(),
    { status_code: 102, upload_confirmed_at: null, upload_display_bytes: null });
  assert.equal((await upload()).body.code, "operation_pending");
  assert.equal((await (await worker.getR2Bucket("BUCKET")).list()).objects.length, 2);
  await db.prepare("DROP TRIGGER reject_confirmation").run();
  await db.prepare(`CREATE TRIGGER ignored_confirmation BEFORE UPDATE OF upload_confirmed_at
    ON agent_operations BEGIN SELECT RAISE(IGNORE); END`).run();
  const ignored = () => post(worker, nova, "ignored-confirmation", null, "a".repeat(64));
  assert.equal((await ignored()).status, 500);
  assert.equal((await ignored()).body.code, "operation_pending");
  assert.deepEqual(await db.prepare("SELECT count(*) AS n, count(upload_confirmed_at) AS confirmed FROM agent_operations").first(),
    { n: 2, confirmed: 0 });
  await db.prepare("DROP TABLE agent_operations").run();
  assert.deepEqual(await read("/api/upload-usage"), { status: 503, body: { error: "暂时无法读取上传统计" } });
});

test("library versions are private, bound to a session and track related edits even without timestamp changes", async t => {
  const { db, worker, owner, nova } = await isolatedWorker(t);
  const token = randomUUID();
  const hash = createHash("sha256").update(token).digest("hex");
  const cookie = "__Host-yuexiaji_session=" + token;
  const now = Date.now();
  await db.batch([
    db.prepare("INSERT INTO admin_account(id,username,password_hash,created_at,updated_at) VALUES(1,'admin','unused',1,1)"),
    db.prepare("INSERT INTO admin_sessions(session_token_hash,created_at,expires_at,last_used_at) VALUES(?,?,?,?)").bind(hash, now, now + 600000, now),
  ]);
  const url = "http://localhost/api/library-versions";
  assert.equal((await worker.dispatchFetch(url, { headers: { authorization: "Bearer " + nova } })).status, 401);
  const read = async () => {
    const res = await worker.dispatchFetch(url, { headers: { cookie } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("cache-control"), /no-store/);
    return res.json();
  };
  const first = await read();
  assert.match(first.scope, /^[a-f0-9]{64}$/);
  assert.match(first.preferences, /^v2:/);
  assert.notEqual(first.scope, hash);
  const page = await worker.dispatchFetch("http://localhost/", { headers: { cookie, accept: "text/html" } });
  assert.equal(page.status, 200);
  assert.ok(page.headers.get("server-timing")?.includes(first.scope));
  assert.match(page.headers.get("cache-control"), /no-store/);
  await page.text();
  const triggers = await db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='trigger' AND name LIKE 'library_version_%'").first();
  assert.equal(triggers.n, 18);
  await db.prepare("INSERT INTO user_subjects(id,user_key,type,title,updated_at) VALUES(1,?,'visual','Cache',1)").bind(owner).run();
  const created = await read();
  assert.notEqual(created.media, first.media);
  assert.equal(created.airing.split("-")[0], first.airing.split("-")[0]);
  assert.equal(created.devices, first.devices);
  await db.prepare("UPDATE user_subjects SET title='Changed' WHERE id=1").run();
  const updated = await read();
  assert.notEqual(updated.media, created.media);
  await db.prepare("UPDATE user_subjects SET type='anime' WHERE id=1").run();
  const anime = await read();
  assert.notEqual(anime.airing, updated.airing);
  await db.prepare("DELETE FROM user_subjects WHERE id=1").run();
  const deleted = await read();
  assert.notEqual(deleted.media, anime.media);
  assert.notEqual(deleted.airing, anime.airing);
  await db.prepare("INSERT INTO user_devices(user_key,name,category,updated_at) VALUES(?,'test','audio',1)").bind(owner).run();
  const device = await read();
  assert.equal(device.media, deleted.media);
  assert.notEqual(device.devices, deleted.devices);
  assert.equal(device.scope, first.scope);
  const state = "http://localhost/api/state";
  const { tagAliasesRevision } = await (await worker.dispatchFetch(state, { headers: { cookie } })).json();
  const payload = { tagAliases: { 测试: "别名" }, expectedTagAliasesRevision: tagAliasesRevision };
  const save = headers => worker.dispatchFetch(state, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(payload) });
  assert.equal((await save({ authorization: "Bearer " + nova })).status, 401);
  assert.equal((await save({ cookie, origin: "http://other" })).status, 403);
  assert.equal((await save({ cookie })).status, 200);
  const changed = await read();
  assert.notEqual(changed.preferences, device.preferences);
  assert.equal(changed.media, device.media);
  assert.equal(changed.devices, device.devices);
  const logout = await worker.dispatchFetch("http://localhost/api/auth/logout", { method: "POST", headers: { cookie } });
  assert.equal(logout.status, 200);
  assert.match(logout.headers.get("clear-site-data"), /"storage"/);
  assert.equal((await worker.dispatchFetch(url, { headers: { cookie } })).status, 401);
});

async function expireDeletion(worker, db, key) {
  await db.prepare("UPDATE agent_operations SET redact_after=1 WHERE idempotency_key=?").bind(key).run();
  assert.equal((await (await worker.getWorker()).scheduled()).outcome, "ok");
}

test("restored references share a display asset and preview until final snapshot expires", async t => {
  const { db, worker, owner, nova } = await isolatedWorker(t);
  const r2 = await worker.getR2Bucket("BUCKET");
  const key = "media-assets/" + createHash("sha256").update(owner).digest("hex") + "/gallery/789";
  await r2.put(key, display);
  await r2.put(key + ".wall-v1.webp", preview);
  for (const id of [1, 2]) {
    const url = "/api/media-assets?v=789&ref=" + id;
    await db.prepare("INSERT INTO user_subjects(id,user_key,type,title,thumbnail,updated_at) VALUES(?,?,'visual','Shared',?,1)").bind(id, owner, url).run();
    await db.prepare("INSERT INTO user_subject_images(user_key,subject_id,thumbnail,created_at,updated_at) VALUES(?,?,?,1,1)").bind(owner, id, url).run();
  }
  for (const id of [1, 2]) {
    const response = await worker.dispatchFetch("http://localhost/api/agent/media?id=" + id, {
      method: "DELETE", headers: { authorization: "Bearer " + nova, "Idempotency-Key": "shared-delete-" + id },
    });
    assert.equal(response.status, 200);
    for (const suffix of ["", ".wall-v1.webp"]) assert.ok(await r2.head(key + suffix));
  }
  for (const id of [1, 2]) {
    await expireDeletion(worker, db, "shared-delete-" + id);
    for (const suffix of ["", ".wall-v1.webp"]) assert.equal(Boolean(await r2.head(key + suffix)), id === 1);
  }
});

test("expired snapshots retain media still referenced in notes or storage beside punctuation", async t => {
  const { db, worker, owner, nova } = await isolatedWorker(t);
  const r2 = await worker.getR2Bucket("BUCKET");
  const prefix = "media-assets/" + createHash("sha256").update(owner).digest("hex") + "/gallery/";
  for (const version of ["123", "456"]) {
    await r2.put(prefix + version, display);
    await r2.put(prefix + version + ".wall-v1.webp", preview);
  }
  await db.batch([
    db.prepare("INSERT INTO user_subjects(id,user_key,type,title,image,thumbnail,updated_at) VALUES(1,?,'anime','Deleted','/api/media-assets?v=123','/api/media-assets?v=456',1)").bind(owner),
    db.prepare("INSERT INTO user_subjects(id,user_key,type,title,note,updated_at) VALUES(2,?,'anime','Keep','封面见 /api/media-assets?ref=1&v=123。',1)").bind(owner),
    db.prepare("INSERT INTO media_storage_links(user_key,media_id,provider,path,is_primary,note,created_at,updated_at) VALUES(?,2,'nas','/fixtures/files',1,'附图 /api/media-assets?v=456.',1,1)").bind(owner),
  ]);
  const response = await worker.dispatchFetch("http://localhost/api/agent/media?id=1", {
    method: "DELETE", headers: { authorization: "Bearer " + nova, "Idempotency-Key": "referenced-cover" },
  });
  assert.equal(response.status, 200);
  await expireDeletion(worker, db, "referenced-cover");
  for (const version of ["123", "456"]) for (const suffix of ["", ".wall-v1.webp"]) {
    assert.ok(await r2.head(prefix + version + suffix), "retain " + version + suffix);
  }
});

test("sensitive actions require credentials and password rotation invalidates old sessions", async t => {
  const { worker, db } = await isolatedWorker(t);
  const { pbkdf2Sync } = await import("node:crypto");
  const password = randomUUID();
  const salt = randomBytes(16);
  const digest = pbkdf2Sync(password, salt, 100000, 32, "sha256").toString("base64url");
  const encoded = ["pbkdf2-sha256", 100000, salt.toString("base64url"), digest].join("$");
  await db.prepare("INSERT INTO admin_account(id,username,password_hash,created_at,updated_at) VALUES(1,'fixture',?,1,1)").bind(encoded).run();
  const submit = (path, body, cookie = "") => worker.dispatchFetch("http://localhost/api/auth/" + path,
    { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body) });
  const login = async () => {
    const res = await submit("login", { username: "fixture", password });
    assert.equal(res.status, 200);
    return res.headers.get("set-cookie").split(";")[0];
  };
  const first = await login();
  const other = await login();
  for (const action of ["duration", "session-delete-all", "2fa-start"]) {
    const params = action === "duration" ? { sessionDuration: 86400 } : {};
    assert.equal((await submit("security", { action, ...params }, first)).status, 401);
  }
  const change = await submit("security", { action: "password", currentPassword: password, newPassword: randomUUID() }, first);
  assert.equal(change.status, 200);
  const current = change.headers.get("set-cookie").split(";")[0];
  for (const cookie of [first, other, current]) {
    const res = await worker.dispatchFetch("http://localhost/api/auth/security", { headers: { cookie } });
    assert.equal(res.status, cookie === current ? 200 : 401);
  }
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM admin_sessions").first()).n, 1);
});

test("Agent requests reserve per-IP slots before dispatch and successful requests release only their own", async t => {
  const { db, worker, nova } = await isolatedWorker(t);
  const address = "192.0.2.1";
  const send = (token, ip = address) => worker.dispatchFetch("http://localhost/api/agent", {
    headers: { "cf-connecting-ip": ip, "x-forwarded-for": randomUUID(), authorization: "Bearer " + token },
  });
  assert.equal((await send(randomUUID())).status, 401);
  for (let i = 0; i < 11; i++) assert.equal((await send(nova)).status, 200);
  const responses = await Promise.all(Array.from({ length: 12 }, () => send(randomUUID())));
  assert.equal(responses.filter(r => r.status === 401).length, 9);
  assert.equal(responses.filter(r => r.status === 429).length, 3);
  const blocked = await send(nova);
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers.get("retry-after"), "900");
  assert.equal((await send(nova, "192.0.2.2")).status, 200);
  const count = await db.prepare("SELECT count(*) AS n FROM admin_auth_logs WHERE event='attempt_agent'").first();
  assert.equal(count.n, 10);
  await db.prepare("UPDATE admin_auth_logs SET created_at=1 WHERE event='attempt_agent'").run();
  assert.equal((await send(nova)).status, 200);
  await db.prepare("DROP TABLE admin_auth_logs").run();
  assert.equal((await send(nova)).status, 503);
});

test("duplicate configured Agent identities fail closed", async t => {
  const fixture = randomUUID();
  const { worker } = await isolatedWorker(t, { YUEXIAJI_NOVA_TOKEN: fixture, YUEXIAJI_HIKARI_TOKEN: fixture });
  assert.equal((await worker.dispatchFetch("http://localhost/api/agent", { headers: { authorization: "Bearer " + fixture } })).status, 401);
});

test("receipt cleanup retains shared device references and never deletes the other purpose", async t => {
  const { db, worker, owner, nova } = await isolatedWorker(t);
  const bucket = await worker.getR2Bucket("BUCKET");
  const prefix = "device-assets/" + owner;
  for (const purpose of ["receipt","cover"]) await bucket.put(prefix + "/" + purpose + "/999", display);
  for (const id of [1, 2]) {
    await db.prepare("INSERT INTO user_devices(id,user_key,name,category,receipt_image,updated_at) VALUES(?,?,'Device','audio',?,1)")
      .bind(id, owner, "/api/device-assets?purpose=receipt&v=999&ref=" + id).run();
  }
  for (const id of [1, 2]) {
    const res = await worker.dispatchFetch("http://localhost/api/agent/devices?id=" + id,
      { method: "DELETE", headers: { authorization: "Bearer " + nova, "Idempotency-Key": "device-remove-" + id } });
    assert.equal(res.status, 200);
    assert.ok(await bucket.head(prefix + "/receipt/999"));
  }
  for (const id of [1, 2]) {
    await expireDeletion(worker, db, "device-remove-" + id);
    assert.equal(Boolean(await bucket.head(prefix + "/receipt/999")), id === 1);
    assert.ok(await bucket.head(prefix + "/cover/999"));
  }
});

async function browserApi({ db, worker }) {
  const token = randomUUID();
  const hash = createHash("sha256").update(token).digest("hex");
  const now = Date.now();
  await db.batch([
    db.prepare("INSERT INTO admin_account(id,username,password_hash,created_at,updated_at) VALUES(1,'admin','unused',1,1)"),
    db.prepare("INSERT INTO admin_sessions(session_token_hash,created_at,expires_at,last_used_at) VALUES(?,?,?,?)").bind(hash, now, now + 600000, now),
  ]);
  return async (path, method = "GET", body, raw = false) => {
    const response = await worker.dispatchFetch("http://localhost" + path, {
      method, headers: { cookie: "__Host-yuexiaji_session=" + token, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (raw) return response;
    return { status: response.status, body: await response.json() };
  };
}

test("the catalog cover endpoint accepts short and long legacy backup titles without contacting external services", async t => {
  const searches = [];
  const api = await browserApi(await isolatedWorker(t, {}, async request => {
    const body = await request.json();
    searches.push(body.variables?.search ?? body.keyword);
    return Response.json({ data: [] });
  }));
  const get = q => api("/api/cover?q=" + encodeURIComponent(q), "GET", undefined, true);
  for (const title of ["月", "abc".repeat(52)]) {
    assert.equal((await get(title)).status, 404);
    assert.deepEqual(searches.splice(0), [title, title]);
  }
  for (const title of [" ", "x".repeat(4097)]) assert.equal((await get(title)).status, 400);
  assert.deepEqual(searches, []);
});

test("gallery replacement requires the version of the returned list and keeps both R2 pairs on conflict", async t => {
  const fixture = await isolatedWorker(t);
  const { worker, db, nova } = fixture;
  const api = await browserApi(fixture);
  const { id } = (await api("/api/media", "POST", { mediaType: "visual", title: "Snapshots" })).body.subject;
  const path = "/api/gallery/images?subjectId=" + id;
  const first = await post(worker, nova, "first", id, "a".repeat(64));
  const initial = (await api(path)).body;
  const second = await post(worker, nova, "second", id, "b".repeat(64));
  assert.equal(second.status, 201);
  for (const expectedRevision of [initial.revision, undefined]) {
    const result = await api(path, "PATCH", { subjectId: id, images: initial.images, expectedRevision });
    assert.equal(result.status, 409);
    assert.equal(result.body.code, "media_conflict");
  }
  const current = (await api(path)).body;
  assert.equal(current.images.length, 2);
  assert.match(initial.revision, /^[a-f0-9]{64}$/);
  assert.notEqual(current.revision, initial.revision);
  assert.equal(current.revision, (await api("/api/media?id=" + id)).body.subjects[0].revision);
  const r2 = await worker.getR2Bucket("BUCKET");
  for (const item of [first, second]) {
    const key = uploadedPairKey(fixture.owner, item.body);
    for (const suffix of ["", ".wall-v1.webp"]) assert.ok(await r2.head(key + suffix));
  }
  const ok = await api(path, "PATCH", { subjectId: id, images: current.images.reverse(), expectedRevision: current.revision });
  assert.equal(ok.status, 200);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM user_subject_images").first()).n, 2);
});

test("gallery limits count every unique image, reject the whole overflow and leave the last R2 pair intact", async t => {
  const fixture = await isolatedWorker(t);
  const { worker, db, nova } = fixture;
  const api = await browserApi(fixture);
  const urls = Array.from({ length: 59 }, (_, i) => "/test/" + i);
  const fields = { mediaType: "visual", title: "Capacity" };
  const created = await api("/api/media", "POST", { ...fields, images: urls });
  const { id, images } = created.body.subject;
  assert.equal(images.length, 59);
  const last = await post(worker, nova, "last", id, "c".repeat(64));
  assert.equal(last.status, 201);
  const full = (await api("/api/media?id=" + id)).body.subjects[0];
  assert.equal(full.images.length, 60);
  const overflow = ["/test/extra", ...full.images];
  for (const [path, method, body] of [
    ["/api/media", "POST", { ...fields, images: overflow }],
    ["/api/media", "POST", { id, expectedRevision: full.revision, images: overflow, title: "no" }],
    ["/api/gallery/images", "PATCH", { subjectId: id, expectedRevision: full.revision, images: overflow }],
    ["/api/gallery/images", "POST", { subjectId: id, images: [urls[0], "/test/extra"] }],
  ]) {
    const result = await api(path, method, body);
    assert.equal(result.status, 400);
    assert.match(result.body.error, /60/);
  }
  assert.deepEqual((await api("/api/media?id=" + id)).body.subjects[0], full);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM user_subjects").first()).n, 1);
  const r2 = await worker.getR2Bucket("BUCKET");
  assert.equal((await r2.list()).objects.length, 2);
  const dedup = await api("/api/media", "POST", { id, expectedRevision: full.revision, images: [urls[0], ...full.images] });
  assert.equal(dedup.status, 200);
  assert.deepEqual(dedup.body.subject.images.map(i => i.id), full.images.map(i => i.id));
});

test("gallery reorder and cover-only changes preserve prepared metadata and original deduplication", async t => {
  const fixture = await isolatedWorker(t);
  const { worker, db, nova, hikari } = fixture;
  const api = await browserApi(fixture);
  const { id } = (await api("/api/media", "POST", { mediaType: "visual", title: "Order" })).body.subject;
  const hashes = ["a".repeat(64), "b".repeat(64)];
  for (const hash of hashes) await post(worker, nova, hash, id, hash, { sourceUrl: "https://example.invalid/" + hash[0] });
  const select = "SELECT id, thumbnail, image_hash, width, height, mime, source_url, created_at FROM user_subject_images ORDER BY sort_order";
  const before = (await db.prepare(select).all()).results;
  const agent = agentApi(fixture, hikari);
  const { gallery } = (await agent("gallery?id=" + id)).body;
  const images = before.map(i => i.thumbnail).reverse();
  assert.equal((await agent("gallery", "PATCH", { id, images })).status, 409);
  assert.deepEqual((await db.prepare(select).all()).results, before);
  assert.equal((await agent("gallery", "PATCH", { id, images, expectedRevision: gallery.revision })).status, 200);
  assert.deepEqual((await db.prepare(select).all()).results, before.reverse());
  const current = (await api("/api/media?id=" + id)).body.subjects[0];
  const cover = await api("/api/media", "POST", {
    id, expectedRevision: current.revision, images: current.images.map((i, index) => ({ url: i.thumbnail, isCover: index === 0 })),
  });
  assert.equal(cover.status, 200);
  assert.equal(cover.body.subject.thumbnail, before[0].thumbnail);
  assert.deepEqual((await db.prepare(select).all()).results, before);
  const reused = await post(worker, nova, "repeat", id, hashes[0]);
  assert.equal(reused.status, 200);
  assert.equal(reused.body.skipped, true);
  assert.equal(reused.body.images.length, 2);
  assert.equal((await (await worker.getR2Bucket("BUCKET")).list()).objects.length, 4);
});

test("gallery first append materializes a historical thumbnail once and respects explicit cover choice", async t => {
  const fixture = await isolatedWorker(t);
  const { worker, db, owner, nova } = fixture;
  const api = await browserApi(fixture);
  for (const id of [1, 2, 3, 4]) {
    const old = "/test/legacy-" + id;
    await db.prepare("INSERT INTO user_subjects(id,user_key,type,title,thumbnail,updated_at) VALUES(?,?,'visual','Legacy',?,1)").bind(id, owner, old).run();
    const path = "/api/gallery/images?subjectId=" + id;
    const isCover = id === 2;
    const result = id < 3
      ? await post(worker, nova, "legacy-" + id, id, String(id).repeat(64), { isCover })
      : await api(path, "POST", { subjectId: id, images: [old, ...(id === 3 ? ["/test/new"] : [])] });
    assert.equal(result.status, 201);
    const images = (await api(path)).body.images;
    assert.equal(images.length, id === 4 ? 1 : 2);
    assert.equal(images[0].thumbnail, old);
    assert.ok(images[0].id > 0);
    assert.equal(images.filter(i => i.isCover).length, 1);
    assert.equal(images[0].isCover, !isCover);
    const saved = (await api("/api/media?id=" + id)).body.subjects[0];
    assert.equal(saved.thumbnail, isCover ? images[1].thumbnail : old);
  }
});

test("gallery legacy cover and prepared append roll back together on insert failure", async t => {
  const { db, worker, owner, nova } = await isolatedWorker(t);
  await db.prepare("INSERT INTO user_subjects(id,user_key,type,title,thumbnail,updated_at) VALUES(1,?,'visual','Legacy','/test/legacy',1)").bind(owner).run();
  await db.prepare("CREATE TRIGGER fail_second BEFORE INSERT ON user_subject_images WHEN NEW.sort_order=1 BEGIN SELECT RAISE(ABORT,'fixture'); END").run();
  const result = await post(worker, nova, "fail-second", 1, "a".repeat(64));
  assert.equal(result.status, 500);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM user_subject_images").first()).n, 0);
  assert.equal((await db.prepare("SELECT thumbnail FROM user_subjects").first()).thumbnail, "/test/legacy");
  assert.equal((await (await worker.getR2Bucket("BUCKET")).list()).objects.length, 0);
});

test("gallery input errors leave the browser create key free, uncertain database writes stay locked", async t => {
  const fixture = await isolatedWorker(t);
  const { db } = fixture;
  const api = await browserApi(fixture);
  const input = { mediaType: "visual", title: "Retry", idempotencyKey: "invalid-gallery" };
  for (const images of ["oops", null, [{}], ["/test/valid", false], Array.from({ length: 61 }, (_, i) => "/test/" + i)]) {
    const rejected = await api("/api/media", "POST", { ...input, images });
    assert.equal(rejected.status, 400);
    assert.equal(rejected.body.code, "media_input_invalid");
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM agent_operations").first()).n, 0);
  }
  assert.equal((await api("/api/media", "POST", { ...input, images: ["/test/ok"] })).status, 201);
  await db.prepare("CREATE TRIGGER fail_child BEFORE INSERT ON user_subject_images BEGIN SELECT RAISE(ABORT,'fixture'); END").run();
  const uncertain = await api("/api/media", "POST", { ...input, idempotencyKey: "uncertain", images: ["/test/a"] });
  assert.equal(uncertain.status, 503);
  assert.equal(uncertain.body.code, "operation_outcome_unknown");
  assert.equal((await db.prepare("SELECT status_code FROM agent_operations WHERE idempotency_key='uncertain'").first()).status_code, 102);
});

function agentApi({ worker, nova }, token = nova) {
  return async (path, method = "GET", body, key = randomUUID()) => {
    const res = await worker.dispatchFetch("http://localhost/api/agent/" + path, {
      method, headers: { authorization: "Bearer " + token, "idempotency-key": key, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
}

test("compiled Worker keeps upload storage keys out of replay and status without altering other receipts", async t => {
  const fixture = await isolatedWorker(t);
  const { db, worker, owner, nova, hikari } = fixture;
  const api = agentApi(fixture);
  const create = { title: "Receipt isolation", type: "visual" };
  const created = await api("media", "POST", create, "create-gallery");
  assert.equal(created.status, 201);
  const id = created.body.subject.id;
  const upload = () => post(worker, nova, "attach-gallery", id, "b".repeat(64));
  const first = await upload();
  assert.equal(first.status, 201);
  const objectKey = uploadedPairKey(owner, first.body);
  const legacy = { ...first.body, objectKey, asset: { ...first.body.asset, objectKey } };
  const saved = db.prepare("UPDATE agent_operations SET response_json=? WHERE user_key=? AND agent='nova' AND idempotency_key=?");
  await saved.bind(JSON.stringify(legacy), owner, "attach-gallery").run();
  const path = "operations?idempotencyKey=attach-gallery";
  const status = await api(path);
  assert.equal(status.status, 200);
  assert.equal(status.body.operation.state, "succeeded");
  assert.equal(status.body.operation.nextAction, "replay_same_request");
  assert.doesNotMatch(JSON.stringify(status.body), /objectKey|media-assets\/|responseJson|response_json/);
  assert.equal((await agentApi(fixture, hikari)(path)).status, 404);
  const replay = await upload();
  assert.equal(replay.replay, "true");
  assert.equal(replay.status, 201);
  assert.deepEqual(replay.body, first.body);
  assert.deepEqual(await api(path), status);
  const unrelated = { ...created.body, metadata: { objectKey: "user field" } };
  await saved.bind(JSON.stringify(unrelated), owner, "create-gallery").run();
  assert.deepEqual((await api("media", "POST", create, "create-gallery")).body, unrelated);
});

test("tag replacement checks supplied media revision, including concurrent writes and replay", async t => {
  const fixture = await isolatedWorker(t);
  const api = agentApi(fixture);
  const { id } = (await api("media", "POST", { title: "Tags", tags: ["old"] })).body.subject;
  const expectedRevision = (await api("media?id=" + id)).body.subject.revision;
  const writes = await Promise.all(["first", "second"].map(tag => api("tags", "POST", { id, expectedRevision, tags: [tag] })));
  assert.deepEqual(writes.map(w => w.status).sort(), [200, 409]);
  const latest = writes.find(w => w.status === 200).body.tags;
  for (let i = 0; i < 2; i++) {
    const stale = await api("tags", "POST", { id, expectedRevision, tags: ["old"] }, "stale-replace");
    assert.equal(stale.status, 409);
    assert.equal(stale.body.code, "media_conflict");
  }
  assert.deepEqual((await api("media?id=" + id)).body.subject.tags, latest);
  assert.equal((await api("tags", "POST", { id, tags: ["legacy"] })).status, 409);
  assert.equal((await api("tags", "POST", { id, tags: Array.from({ length: 31 }, (_, i) => String(i)) })).status, 400);
  assert.deepEqual((await api("media?id=" + id)).body.subject.tags, latest);
});

test("tag deletion filters both full columns before considering the 30 tag limit", async t => {
  const fixture = await isolatedWorker(t);
  const { db, owner } = fixture;
  const api = agentApi(fixture);
  for (const [id, count, extra] of [[1, 30, 1], [2, 29, 2], [3, 30, 2]]) {
    const tags = Array.from({ length: count }, (_, i) => "primary-" + i);
    const roles = Array.from({ length: extra }, (_, i) => "role-" + i);
    await db.prepare("INSERT INTO user_subjects(id,user_key,type,title,tags,character_tags,updated_at) VALUES(?,?,'anime','Tags',?,?,1)")
      .bind(id, owner, JSON.stringify(tags), JSON.stringify(roles)).run();
  }
  const removed = await api("tags?tag=primary-0", "DELETE");
  assert.equal(removed.status, 200);
  assert.equal(removed.body.changed, 3);
  const rows = (await db.prepare("SELECT id,tags,character_tags FROM user_subjects ORDER BY id").all()).results;
  for (const { id, tags, character_tags } of rows) {
    const all = [...JSON.parse(tags), ...JSON.parse(character_tags)];
    assert.deepEqual(all, [...Array.from({ length: id === 2 ? 28 : 29 }, (_, i) => "primary-" + (i + 1)), "role-0", ...(id === 1 ? [] : ["role-1"])]);
    assert.deepEqual((await api("media?id=" + id)).body.subject.tags, all);
  }
  assert.equal((await api("tags?tag=role-1", "DELETE")).body.changed, 2);
  const snapshot = await db.prepare("SELECT deletion_snapshot FROM agent_operations WHERE action='remove' ORDER BY id LIMIT 1").first();
  assert.equal(JSON.parse(snapshot.deletion_snapshot).length, 3);
});

test("tag and provenance columns remain byte-identical during unrelated partial writes", async t => {
  const fixture = await isolatedWorker(t);
  const { db, owner } = fixture;
  const api = agentApi(fixture);
  const browser = await browserApi(fixture);
  const primary = JSON.stringify(Array.from({ length: 30 }, (_, i) => "tag-" + i));
  for (const [id, type] of [[1, "anime"], [2, "visual"], [3, "video"]]) {
    await db.prepare(`INSERT INTO user_subjects(id,user_key,type,title,tags,character_tags,note,score,global_score,source,metadata,updated_at)
      VALUES(?,?,?,'item',?,'[ "role" ]',' note ',8,7.5,'local','{"sources":{"anilist":"123"}}',1)`).bind(id, owner, type, primary).run();
  }
  const inspect = () => db.prepare("SELECT id, tags, character_tags, note, score, global_score, source, metadata FROM user_subjects ORDER BY id").all().then(r => r.results);
  const before = await inspect();
  await db.prepare("CREATE TRIGGER tags_untouched BEFORE UPDATE OF tags,character_tags ON user_subjects BEGIN SELECT RAISE(ABORT,'tag write'); END").run();
  for (const [id, route] of [[1,"media"],[2,"gallery"],[3,"video"]]) {
    assert.equal((await api(route, "PATCH", { id, title: "without a version" })).status, 409);
    const expectedRevision = (await api("media?id=" + id)).body.subject.revision;
    assert.equal((await api(route, "PATCH", { id, expectedRevision, title: "edited" })).status, 200);
    const current = (await browser("/api/media?id=" + id)).body.subjects[0];
    assert.equal(current.tags.length, 31);
    assert.equal((await browser("/api/media", "POST", { id, collection: "New", expectedRevision: current.revision })).status, 200);
  }
  assert.deepEqual(await inspect(), before);
});

test("versioned browser saves never create records with missing or deleted IDs", async t => {
  const fixture = await isolatedWorker(t);
  const api = await browserApi(fixture);
  const { id, revision } = (await api("/api/media", "POST", { title: "Original" })).body.subject;
  assert.equal((await api("/api/media?id=" + id, "DELETE")).status, 200);
  for (const target of [id, undefined, null, 0, -2, "oops"]) {
    const request = await api("/api/media", "POST", { id: target, title: "Stale", expectedRevision: revision });
    assert.ok([404, 409].includes(request.status));
  }
  assert.equal((await api("/api/media")).body.subjects.length, 0);
});

test("device recovery against the browser API retains ID, version and untouched fields", async t => {
  const { DeviceDraftWriter } = await import("../app/lib/client-save-state.ts");
  const fixture = await isolatedWorker(t);
  const api = await browserApi(fixture);
  const writer = new DeviceDraftWriter();
  const draft = { name: "Initial", category: "audio", status: "active", tags: ["Project Sekai"], review: "memo", rating: 9, receiptImage: "/test/receipt" };
  const calls = [];
  const write = async payload => {
    calls.push(payload);
    const result = await api("/api/devices", "POST", payload);
    assert.equal(result.status, 200);
    if (calls.length === 1) throw new Error("lost");
    return result.body;
  };
  await assert.rejects(writer.save(draft, write), /lost/);
  const recovered = await writer.save({ ...draft, name: "Changed" }, write);
  assert.deepEqual(calls[1], calls[0]);
  assert.deepEqual(Object.keys(calls[2]).sort(), ["expectedUpdatedAt", "id", "name"]);
  assert.equal(calls[2].id, recovered.id);
  const rows = (await fixture.db.prepare("SELECT id,name,review,rating,tags,receipt_image FROM user_devices").all()).results;
  assert.deepEqual(rows, [{ id: recovered.id, name: "Changed", review: "memo", rating: 9, tags: JSON.stringify(draft.tags), receipt_image: draft.receiptImage }]);
});

test("scheduled backup failure keeps its alert and still expires due receipts", async t => {
  const { worker, db, owner } = await isolatedWorker(t);
  const bucket = await worker.getR2Bucket("BUCKET");
  await db.prepare("INSERT INTO user_subjects(user_key,type,title,thumbnail,updated_at) VALUES(?,'visual','Invalid','/api/media-assets?v=bad&unknown=test',1)").bind(owner).run();
  for (const [key, action, status, deadline] of [["due","delete",200,1],["later","delete",200,Date.now()+86400000],["pending","create",102,1],["asset","upload",201,1]]) {
    await db.prepare(`INSERT INTO agent_operations(user_key,agent,idempotency_key,resource,action,status_code,response_json,deletion_snapshot,redact_after,created_at)
      VALUES(?,'nova',?,'media',?,?,'{"ok":true}','{}',?,1)`).bind(owner, key, action, status, deadline).run();
  }
  const service = await worker.getWorker();
  const result = await service.scheduled();
  assert.notEqual(result.outcome, "ok");
  const alert = (await bucket.list()).objects.find(item => item.key.endsWith("/last-error.json"));
  assert.ok(alert);
  assert.match((await (await bucket.get(alert.key)).json()).error, /站内图片/);
  const rows = (await db.prepare("SELECT idempotency_key,deletion_snapshot,response_json FROM agent_operations ORDER BY id").all()).results;
  assert.equal(rows[0].deletion_snapshot, null);
  assert.equal(JSON.parse(rows[0].response_json).code, "receipt_expired");
  assert.ok(rows.slice(1).every(row => row.deletion_snapshot === "{}"));
  await db.prepare("UPDATE user_subjects SET thumbnail=''").run();
  assert.equal((await service.scheduled()).outcome, "ok");
  assert.equal((await (await bucket.get(alert.key)).json()).error, null);
});

test("scheduled cleanup failure is observable without suppressing a successful backup", async t => {
  const { worker, db } = await isolatedWorker(t);
  await db.prepare("ALTER TABLE agent_operations RENAME COLUMN redact_after TO fixture_deadline").run();
  const service = await worker.getWorker();
  assert.notEqual((await service.scheduled()).outcome, "ok");
  const bucket = await worker.getR2Bucket("BUCKET");
  assert.ok((await bucket.list()).objects.some(item => item.key.includes("daily-")));
});

function ageBrowserSession(db) {
  return db.prepare("UPDATE admin_sessions SET last_used_at=?").bind(Date.now() - 120_000).run();
}

test("session refresh preserves the current device and account at the compiled Worker boundary", async t => {
  const fixture = await isolatedWorker(t);
  const api = await browserApi(fixture);
  const { db } = fixture;
  // The account and session have distinct ids and creation dates.
  await db.prepare("UPDATE admin_sessions SET id=17").run();
  const before = await api("/api/auth/security");
  assert.equal(before.status, 200);
  await ageBrowserSession(db);
  assert.equal((await api("/api/backup/archives")).status, 200);
  await ageBrowserSession(db);
  const refreshed = await api("/api/auth/security");
  assert.equal(refreshed.status, 200);
  assert.deepEqual(refreshed.body.account, before.body.account);
  assert.equal(refreshed.body.sessions.find(s => s.current)?.id, 17);
  assert.equal(refreshed.body.sessions[0].expiresAt, before.body.sessions[0].expiresAt);
});

test("session refresh honors an account restriction or revocation during the activity write", async t => {
  const fixture = await isolatedWorker(t);
  const api = await browserApi(fixture);
  const { db } = fixture;
  const path = "/api/backup/archives";
  await ageBrowserSession(db);
  await db.prepare(`CREATE TRIGGER require_change AFTER UPDATE OF last_used_at ON admin_sessions
    BEGIN UPDATE admin_account SET must_change_password=1; END`).run();
  const blocked = await api(path);
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.code, "PASSWORD_CHANGE_REQUIRED");
  await db.prepare("DROP TRIGGER require_change").run();
  await db.prepare("UPDATE admin_account SET must_change_password=0").run();
  await ageBrowserSession(db);
  await db.prepare(`CREATE TRIGGER revoke_session AFTER UPDATE OF last_used_at ON admin_sessions
    BEGIN DELETE FROM admin_sessions WHERE id=NEW.id; END`).run();
  assert.equal((await api(path)).status, 401);
});

test("session listing omits idle, expired and pending sessions and reports the effective deadline", async t => {
  const fixture = await isolatedWorker(t);
  const api = await browserApi(fixture);
  const now = Date.now(), day = 86400000;
  for (const [name, used, expires, pending] of [["idle",31,60,0],["expired",1,-1,0],["pending",1,1,1],["active",29,60,0],["short",1,2,0]]) {
    await fixture.db.prepare("INSERT INTO admin_sessions(session_token_hash,device_name,created_at,last_used_at,expires_at,pending) VALUES(?,?,?,?,?,?)")
      .bind(randomUUID(),name,now-45*day,now-used*day,now+expires*day,pending).run();
  }
  const result = await api("/api/auth/security");
  assert.equal(result.status, 200);
  const sessions = result.body.sessions;
  assert.deepEqual(sessions.filter(s => !s.current).map(s => s.deviceName).sort(), ["active","short"]);
  assert.equal(Date.parse(sessions.find(s => s.deviceName === "active").expiresAt), now+day);
  assert.equal(Date.parse(sessions.find(s => s.deviceName === "short").expiresAt), now+2*day);
  assert.equal((await fixture.db.prepare("SELECT COUNT(*) AS n FROM admin_sessions").first()).n, 6);
});

test("lost creation and follow-up responses require a fresh device read before reverting the draft", async t => {
  const { DeviceDraftWriter } = await import("../app/lib/client-save-state.ts");
  const fixture = await isolatedWorker(t);
  const api = await browserApi(fixture);
  const writer = new DeviceDraftWriter();
  const draft = { name: "Initial", category: "audio", status: "active", tags: ["Project Sekai"], review: "memo", rating: 8 };
  const calls = [];
  const write = async payload => {
    calls.push(payload);
    const result = await api("/api/devices", "POST", payload);
    assert.equal(result.status, 200);
    if (calls.length === 1 || calls.length === 3) throw new Error("lost");
    return result.body;
  };
  const read = async id => (await api("/api/devices")).body.devices.find(device => device.id === id);
  await assert.rejects(writer.save(draft, write, read), /lost/);
  await assert.rejects(writer.save({ ...draft, name: "Temporary" }, write, read), /lost/);
  const before = await read(calls[2].id);
  assert.equal(before.name, "Temporary");
  const saved = await writer.save(draft, write, read);
  assert.deepEqual(calls[3], { id: before.id, expectedUpdatedAt: Date.parse(before.updatedAt), name: "Initial" });
  assert.equal(saved.id, before.id);
  const rows = (await fixture.db.prepare("SELECT id,name,review,rating,tags FROM user_devices").all()).results;
  assert.deepEqual(rows, [{ id: before.id, name: "Initial", review: "memo", rating: 8, tags: JSON.stringify(draft.tags) }]);
});

test("device recovery compares persisted values and can shorten a long review after two lost responses", async t => {
  const { DeviceDraftWriter } = await import("../app/lib/client-save-state.ts");
  const fixture = await isolatedWorker(t);
  const api = await browserApi(fixture);
  const writer = new DeviceDraftWriter();
  const draft = { name: "Original", category: "audio", subCategory: "", status: "active", tags: ["Project Sekai"], review: "memo", rating: 8 };
  const attempted = { ...draft, review: "长".repeat(2010), subCategory: "a".repeat(38), coverZoom: 600, price: 32.456 };
  const calls = [];
  const write = async payload => {
    calls.push(payload);
    const result = await api("/api/devices", "POST", payload);
    assert.equal(result.status, 200);
    if (calls.length === 1 || calls.length === 3) throw new Error("lost");
    return result.body;
  };
  const read = async id => (await api("/api/devices")).body.devices.find(device => device.id === id);
  await assert.rejects(writer.save(draft, write, read), /lost/);
  await assert.rejects(writer.save(attempted, write, read), /lost/);
  const saved = await writer.save({ ...attempted, review: "保留草稿" }, write, read);
  assert.deepEqual(Object.keys(calls[3]).sort(), ["expectedUpdatedAt", "id", "review"]);
  assert.equal(saved.id, calls[2].id);
  assert.equal(saved.review, "保留草稿");
  assert.equal(saved.coverZoom, 500);
  assert.equal(saved.price, 32.46);
  assert.equal(saved.subCategory.length, 30);
  assert.deepEqual(saved.tags, draft.tags);
  assert.equal(saved.rating, 8);
});

test("legacy leading zeros select the exact display and preview keys for restored references", async t => {
  const fixture = await isolatedWorker(t);
  const { worker, owner } = fixture;
  const api = await browserApi(fixture);
  const bucket = await worker.getR2Bucket("BUCKET");
  const media = "media-assets/" + createHash("sha256").update(owner).digest("hex") + "/gallery/000123";
  await bucket.put(media, display);
  await bucket.put(media + ".wall-v1.webp", preview);
  await bucket.put("device-assets/" + encodeURIComponent(owner) + "/cover/000456", display);
  for (const [path, expected] of [
    ["/api/media-assets?v=000123&ref=0", display],
    ["/api/media-assets?ref=1&v=000123&preview=wall", preview],
    ["/api/device-assets?purpose=cover&v=000456", display],
  ]) {
    const response = await api(path, "GET", undefined, true);
    assert.equal(response.status, 200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), expected);
  }
  for (const version of ["123", "0", "0000000000000000", "invalid"]) {
    assert.equal((await api("/api/media-assets?v=" + version, "GET", undefined, true)).status, 404);
  }
});

for (const path of ["media", "gallery"]) {
  test("Agent " + path + " refuses unversioned or stale gallery replacement and retains all objects", async t => {
    const fixture = await isolatedWorker(t);
    const { worker, nova } = fixture;
    const api = agentApi(fixture);
    const browser = await browserApi(fixture);
    const { id } = (await browser("/api/media", "POST", { mediaType: "visual", title: "Protected" })).body.subject;
    const first = await post(worker, nova, "first", id, "c".repeat(64));
    const read = async () => (await api("media?id=" + id)).body.subject;
    const before = await read();
    const second = await post(worker, nova, "second", id, "d".repeat(64));
    assert.equal(second.status, 201);
    const current = await read();
    assert.equal(current.images.length, 2);
    for (const expectedRevision of [before.revision, undefined]) {
      const result = await api(path, "PATCH", { id, expectedRevision, title: "Stale", images: before.images });
      assert.equal(result.status, 409);
      assert.equal((await read()).revision, current.revision);
    }
    const bucket = await worker.getR2Bucket("BUCKET");
    for (const item of [first, second]) {
      const key = uploadedPairKey(fixture.owner, item.body);
      for (const suffix of ["", ".wall-v1.webp"]) assert.ok(await bucket.head(key + suffix));
    }
    const urls = current.images.map(image => image.thumbnail).reverse();
    assert.equal((await api(path, "PATCH", { id, images: urls })).status, 409);
    assert.equal((await api(path, "PATCH", { id, images: urls, expectedRevision: current.revision })).status, 200);
    assert.deepEqual((await read()).images.map(item => item.imageHash), ["d".repeat(64), "c".repeat(64)]);
    const extra = ["/test/addition", ...urls];
    assert.equal((await api(path, "PATCH", { id, images: extra, note: "hidden overwrite" })).status, 409);
    assert.equal((await api(path, "PATCH", { id, images: extra })).status, 200);
    const changed = [{ thumbnail: urls[0], sourceUrl: "/test/changed" }, urls[1]];
    assert.equal((await api(path, "PATCH", { id, images: ["/test/addition", ...changed, "/test/new"] })).status, 409);
    assert.equal((await read()).images.length, 3);
  });
}

test("all gallery list edits retain a legacy default cover, unversioned removal fails", async t => {
  const fixture = await isolatedWorker(t);
  const { db, owner } = fixture;
  const browser = await browserApi(fixture);
  const agent = agentApi(fixture);
  for (const [index, path] of ["media", "gallery", "/api/media", "/api/gallery/images"].entries()) {
    const id = index + 1;
    const old = "/test/old-" + id;
    await db.prepare("INSERT INTO user_subjects(id,user_key,type,title,thumbnail,updated_at) VALUES(?,?,'visual','Legacy',?,1)").bind(id, owner, old).run();
    const read = async () => (await browser("/api/media?id=" + id)).body.subjects[0];
    const before = await read();
    assert.equal((await browser("/api/media", "POST", { id, thumbnail: "" })).status, 409);
    assert.equal((await agent("media", "PATCH", { id, thumbnail: "" })).status, 409);
    assert.equal((await agent("media", "PATCH", { id, mediaType: "video" })).status, 409);
    assert.equal((await agent("gallery", "PATCH", { id, images: ["/test/new"] })).status, 409);
    assert.equal((await read()).revision, before.revision);
    const images = ["/test/new", old];
    const result = path.startsWith("/")
      ? await browser(path, path === "/api/media" ? "POST" : "PATCH", { id, subjectId: id, images, expectedRevision: before.revision })
      : await agent(path, "PATCH", { id, images });
    assert.equal(result.status, 200, path);
    const after = await read();
    assert.equal(after.thumbnail, old);
    assert.deepEqual(after.images.map(image => image.thumbnail), images);
    assert.ok(after.images.every(image => image.id > 0));
    assert.deepEqual(after.images.map(image => image.isCover), [false, true]);
  }
});

test("a legacy gallery thumbnail is checked before clipping or reserving a create key", async t => {
  const fixture = await isolatedWorker(t);
  const browser = await browserApi(fixture);
  const target = { title: "Legacy", mediaType: "visual", idempotencyKey: "legacy-thumbnail" };
  const valid = "/test/" + "a".repeat(494);
  for (const bad of [{ thumbnail: valid + "1" }, { image: valid + "2" }, { thumbnail: ["bad"] }, { thumbnail: "", image: valid + "4" }]) {
    const result = await browser("/api/media", "POST", { ...target, ...bad });
    assert.equal(result.status, 400);
    assert.equal(result.body.code, "media_input_invalid");
  }
  assert.equal((await fixture.db.prepare("SELECT COUNT(*) AS n FROM agent_operations").first()).n, 0);
  const created = await browser("/api/media", "POST", { ...target, thumbnail: valid });
  assert.equal(created.status, 201);
  const { id, revision } = created.body.subject;
  assert.equal(created.body.subject.images[0].thumbnail, valid);
  for (const field of ["thumbnail", "thumbnailUrl"]) {
    const patch = await agentApi(fixture)("media", "PATCH", { id, [field]: valid + "3", expectedRevision: revision });
    assert.equal(patch.status, 400);
  }
  assert.equal((await browser("/api/media?id=" + id)).body.subjects[0].revision, revision);

  const historical = valid + "legacy";
  await fixture.db.prepare("INSERT INTO user_subjects(id,user_key,type,title,thumbnail,updated_at) VALUES(99,?,'visual','Historical',?,1)")
    .bind(fixture.owner, historical).run();
  assert.equal((await agentApi(fixture)("media", "PATCH", { id: 99, expectedRevision: (await browser("/api/media?id=99")).body.subjects[0].revision, title: "Edited" })).status, 200);
  assert.equal((await fixture.db.prepare("SELECT thumbnail FROM user_subjects WHERE id=99").first()).thumbnail, historical);
  assert.equal((await fixture.db.prepare("SELECT COUNT(*) AS n FROM user_subject_images WHERE subject_id=99").first()).n, 0);
});

test("versioned replacement can clear or repair a long legacy cover without accepting new long URLs", async t => {
  const fixture = await isolatedWorker(t);
  const { db, owner, hikari } = fixture;
  const browser = await browserApi(fixture);
  const agent = agentApi(fixture);
  const restricted = agentApi(fixture, hikari);
  const legacy = "/test/" + "l".repeat(4090);
  for (const [index, path] of ["/api/gallery/images", "/api/media", "media", "gallery"].entries()) {
    const id = 1 + index;
    await db.prepare("INSERT INTO user_subjects(id,user_key,type,title,thumbnail,updated_at) VALUES(?,?,'visual','Repair',?,1)").bind(id, owner, legacy).run();
    const read = async () => (await browser("/api/gallery/images?subjectId=" + id)).body;
    const { revision } = await read();
    const change = (images, expectedRevision = revision) => {
      const payload = { id, subjectId: id, expectedRevision, images };
      return path.startsWith("/") ? browser(path, path === "/api/media" ? "POST" : "PATCH", payload) : agent(path, "PATCH", payload);
    };
    assert.equal((await change([], "stale")).status, 409);
    assert.equal((await change([legacy + "new"])).status, 400);
    assert.equal((await read()).revision, revision);
    assert.equal((await restricted("gallery", "PATCH", { id, expectedRevision: revision, images: [] })).status, 403);
    const replacement = index % 2 ? ["/test/repaired"] : [];
    assert.equal((await change(replacement)).status, 200, path);
    assert.deepEqual((await read()).images.map(i => i.thumbnail), replacement);
    const row = await db.prepare("SELECT thumbnail FROM user_subjects WHERE id=?").bind(id).first();
    assert.equal(row.thumbnail, replacement[0] || "");
  }
});

test("an existing long thumbnail can survive append and reorder without being copied to another gallery", async t => {
  const fixture = await isolatedWorker(t);
  const { db, owner, hikari } = fixture;
  const browser = await browserApi(fixture);
  const legacy = "/test/" + "l".repeat(700);
  for (const id of [1, 2]) {
    await db.prepare("INSERT INTO user_subjects(id,user_key,type,title,thumbnail,updated_at) VALUES(?,?,'visual','Keep',?,1)").bind(id, owner, legacy).run();
    const append = id === 1
      ? await browser("/api/gallery/images", "POST", { subjectId: id, images: ["/test/new"] })
      : await agentApi(fixture, hikari)("gallery", "PATCH", { id, images: [legacy, "/test/new"] });
    assert.equal(append.status, id === 1 ? 201 : 200);
    const read = async () => (await browser("/api/gallery/images?subjectId=" + id)).body;
    const current = await read();
    assert.deepEqual(current.images.map(i => i.thumbnail), [legacy, "/test/new"]);
    assert.equal(current.images[0].isCover, true);
    assert.equal((await browser("/api/gallery/images", "PATCH", {
      subjectId: id, expectedRevision: current.revision, images: ["/test/new", legacy],
    })).status, 200);
    const next = await read();
    assert.equal(next.images[1].thumbnail, legacy);
    assert.equal(next.images[1].id, current.images[0].id);
    assert.equal(next.images[1].isCover, true);
  }
  assert.equal((await browser("/api/media", "POST", { mediaType: "visual", title: "Other", images: [legacy] })).status, 400);
});

for (const client of ["Agent", "browser"]) {
  test(client + " conversion to gallery preserves the media cover, display, preview and private fields", async t => {
    const fixture = await isolatedWorker(t);
    const { db, worker, owner } = fixture;
    const browser = await browserApi(fixture);
    const agent = agentApi(fixture);
    const url = "/api/media-assets?v=000123";
    const key = "media-assets/" + createHash("sha256").update(owner).digest("hex") + "/gallery/000123";
    const r2 = await worker.getR2Bucket("BUCKET");
    await r2.put(key, "display");
    await r2.put(key + ".wall-v1.webp", "preview");
    const input = { mediaType: "anime", title: "Convert", image: url, note: "Keep", tags: ["Project Sekai"], score: 8, globalScore: 7.5 };
    const { id, revision } = (await browser("/api/media", "POST", input)).body.subject;
    const patch = { id, mediaType: "visual", expectedRevision: revision };
    const converted = client === "Agent" ? await agent("media", "PATCH", patch) : await browser("/api/media", "POST", patch);
    assert.equal(converted.status, 200);
    const record = (await browser("/api/media?id=" + id)).body.subjects[0];
    assert.equal(record.thumbnail, url);
    assert.deepEqual(record.images.map(image => [image.thumbnail, image.isCover]), [[url, true]]);
    assert.ok(record.images[0].id > 0);
    assert.equal(await (await r2.get(key)).text(), "display");
    assert.equal(await (await r2.get(key + ".wall-v1.webp")).text(), "preview");
    const row = await db.prepare("SELECT note,score,global_score,tags FROM user_subjects WHERE id=?").bind(id).first();
    assert.deepEqual(row, { note: "Keep", score: 8, global_score: 7.5, tags: JSON.stringify(input.tags) });
  });
}

test("implicit gallery conversion retains distinct stored artwork and honors explicit image lists", async t => {
  const fixture = await isolatedWorker(t);
  const { db, owner } = fixture;
  const browser = await browserApi(fixture);
  const agent = agentApi(fixture);
  const primary = "/test/thumb";
  const cover = "/test/" + "a".repeat(730);
  for (const [index, images] of [undefined, [], ["/test/replacement"]].entries()) {
    const id = index + 1;
    await db.prepare("INSERT INTO user_subjects(id,user_key,type,title,thumbnail,image,updated_at) VALUES(?,?,'video','Both',?,?,1)")
      .bind(id, owner, primary, cover).run();
    const read = async () => (await browser("/api/media?id=" + id)).body.subjects[0];
    const patch = { id, mediaType: "visual", expectedRevision: (await read()).revision, images };
    assert.equal((await agent("media", "PATCH", patch)).status, 200);
    const record = await read();
    const expected = images ?? [primary, cover];
    assert.deepEqual(record.images.map(image => image.thumbnail), expected);
    assert.equal(record.thumbnail || "", expected[0] || "");
    assert.ok(record.images.every((image, i) => image.id > 0 && image.isCover === (i === 0)));
  }
});

async function totpFixture(t, keys) {
  const fixture = await isolatedWorker(t, keys ? { YUEXIAJI_TOTP_KEYS: keys } : {});
  const { worker, db } = fixture;
  const api = await browserApi(fixture);
  const { createHmac, pbkdf2Sync } = await import("node:crypto");
  const password = randomUUID();
  const salt = randomBytes(16);
  const hash = ["pbkdf2-sha256", 100000, salt.toString("base64url"),
    pbkdf2Sync(password, salt, 100000, 32, "sha256").toString("base64url")].join("$");
  await db.prepare("UPDATE admin_account SET password_hash=? WHERE id=1").bind(hash).run();
  const code = (offset = 0) => {
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + offset));
    const digest = createHmac("sha1", Buffer.alloc(20)).update(counter).digest();
    return String((digest.readUInt32BE(digest.at(-1) & 15) & 0x7fffffff) % 1000000).padStart(6, "0");
  };
  const security = (action, extra = {}) => api("/api/auth/security", "POST", { currentPassword: password, action, ...extra });
  const submit = (path, body, cookie = "") => worker.dispatchFetch("http://localhost/api/auth/" + path, {
    method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const challenge = async () => {
    const login = await submit("login", { username: "admin", password });
    assert.deepEqual(await login.json(), { ok: true, requires2fa: true });
    const cookie = login.headers.get("set-cookie").split(";")[0];
    return value => submit("2fa", { code: value }, cookie);
  };
  const state = () => db.prepare("SELECT totp_secret,two_factor_enabled,backup_codes,last_totp_step FROM admin_account WHERE id=1").first();
  return { db, worker, security, state, code, challenge, api, password };
}

test("scheduled TOTP migration is repeatable, retains recovery and replay state and accepts the original authenticator", async t => {
  const setting = randomBytes(32).toString("base64url");
  const { worker, db, challenge, code, state } = await totpFixture(t, setting);
  const { openTotp, totpKeys } = await import("../app/lib/totp-vault.ts");
  const secret = "A".repeat(32);
  const codes = JSON.stringify([createHash("sha256").update(randomUUID()).digest("hex")]);
  await db.prepare("UPDATE admin_account SET two_factor_enabled=1,totp_secret=?,last_totp_step=42,backup_codes=? WHERE id=1")
    .bind(secret, codes).run();
  const service = await worker.getWorker();
  const first = await state();
  assert.equal((await service.scheduled()).outcome, "ok");
  const after = await state();
  assert.match(after.totp_secret, /^totp:v1:/);
  assert.deepEqual(after, { ...first, totp_secret: after.totp_secret });
  assert.equal(await openTotp(1, after.totp_secret, await totpKeys(setting)), secret);
  assert.equal((await service.scheduled()).outcome, "ok");
  assert.deepEqual(await state(), after);
  assert.equal((await (await challenge())(code())).status, 200);
});

test("scheduled TOTP rotation authenticates old ciphertext, skips disabled accounts, never rewrites unreadable data", async t => {
  const { sealTotp, openTotp, totpKeys } = await import("../app/lib/totp-vault.ts");
  const a = randomBytes(32).toString("base64url");
  const b = randomBytes(32).toString("base64url");
  const [active, previous] = await totpKeys(b + "," + a);
  const { db, worker, state } = await totpFixture(t, b + "," + a);
  const service = await worker.getWorker();
  const start = await state();
  assert.equal((await service.scheduled()).outcome, "ok");
  assert.deepEqual(await state(), start);
  const secret = "A".repeat(32);
  const stored = await sealTotp(1, secret, previous);
  const set = value => db.prepare("UPDATE admin_account SET two_factor_enabled=1,totp_secret=? WHERE id=1").bind(value).run();
  await set(stored);
  assert.equal((await service.scheduled()).outcome, "ok");
  const rotated = (await state()).totp_secret;
  assert.equal(await openTotp(1, rotated, [active]), secret);
  await assert.rejects(openTotp(1, rotated, [previous]));
  const other = (await totpKeys(randomBytes(32).toString("base64url")))[0];
  for (const broken of [rotated.slice(0, -1), await sealTotp(1, secret, other), await sealTotp(2, secret, active)]) {
    await set(broken);
    assert.notEqual((await service.scheduled()).outcome, "ok");
    assert.equal((await state()).totp_secret, broken);
  }
});

test("TOTP migration compares the stored seed before updating, never re-enables a changed enrollment or leaks failures", async t => {
  const { migrateTotp } = await import("../app/lib/totp-migration.ts");
  const setting = randomBytes(32).toString("base64url");
  const { db, state } = await totpFixture(t, setting);
  const secret = "A".repeat(32);
  const enable = () => db.prepare("UPDATE admin_account SET two_factor_enabled=1,totp_secret=? WHERE id=1").bind(secret).run();
  await enable();
  await assert.rejects(migrateTotp(db, undefined), /^Error: 无法验证或迁移两步验证密钥$/);
  assert.equal((await state()).totp_secret, secret);
  for (const concurrent of ["two_factor_enabled=0,totp_secret=''", "totp_secret='" + "B".repeat(32) + "'"]) {
    await enable();
    const wrapper = { prepare(query) {
      const actual = db.prepare(query);
      if (!query.startsWith("SELECT")) return actual;
      return { async first() {
        const row = await actual.first();
        await db.prepare("UPDATE admin_account SET " + concurrent + " WHERE id=1").run();
        return row;
      } };
    } };
    assert.equal(await migrateTotp(wrapper, setting), "changed");
    assert.equal((await state()).totp_secret, concurrent.startsWith("two_") ? "" : "B".repeat(32));
  }
  await enable();
  await db.prepare("CREATE TRIGGER abort_migration BEFORE UPDATE ON admin_account BEGIN SELECT RAISE(ABORT, 'private sentinel'); END").run();
  await assert.rejects(migrateTotp(db, setting), /^Error: 无法验证或迁移两步验证密钥$/);
  assert.equal((await state()).totp_secret, secret);
});

test("TOTP enrollment stores only authenticated ciphertext and enforces replay protection through login and sensitive writes", async t => {
  const setting = randomBytes(32).toString("base64url");
  const { state, code, security, challenge, api } = await totpFixture(t, setting);
  const secret = "A".repeat(32);
  const first = code();
  assert.equal((await security("2fa-enable", { secret: secret + "!", totpCode: first })).status, 400);
  const enabled = await security("2fa-enable", { secret, totpCode: first });
  assert.equal(enabled.status, 200);
  assert.equal(enabled.body.backupCodes.length, 10);
  const row = await state();
  assert.equal(row.two_factor_enabled, 1);
  assert.match(row.totp_secret, /^totp:v1:[0-9a-f]{32}:[A-Za-z0-9_-]{16}:[A-Za-z0-9_-]{64}$/);
  assert.ok(!row.totp_secret.includes(secret) && !row.backup_codes.includes(enabled.body.backupCodes[0]));
  const { openTotp, totpKeys } = await import("../app/lib/totp-vault.ts");
  assert.equal(await openTotp(1, row.totp_secret, await totpKeys(setting)), secret);
  const exposed = JSON.stringify((await api("/api/auth/security")).body);
  for (const privateValue of [secret, setting, row.totp_secret, row.backup_codes]) assert.ok(!exposed.includes(privateValue));
  const verify = await challenge();
  assert.equal((await verify(first)).status, 401);
  const next = code(1);
  assert.equal((await verify(next)).status, 200);
  assert.equal((await security("2fa-disable", { totpCode: next })).status, 401);
  assert.equal((await state()).totp_secret, row.totp_secret);
});

test("TOTP enrollment without a configured key never stores plaintext; legacy authentication still works", async t => {
  const { db, state, code, security, challenge } = await totpFixture(t);
  assert.equal((await security("recovery-regenerate")).status, 409);
  assert.equal((await security("2fa-start")).status, 503);
  const secret = "A".repeat(32);
  assert.equal((await security("2fa-enable", { secret, totpCode: code() })).status, 503);
  assert.equal((await state()).totp_secret, "");
  await db.prepare("UPDATE admin_account SET two_factor_enabled=1,totp_secret=? WHERE id=1").bind(secret).run();
  assert.equal((await (await challenge())(code())).status, 200);
  assert.equal((await state()).totp_secret, secret);
});

test("sensitive recovery requires a password, consumes atomically across operations, and works without the TOTP key", async t => {
  const { db, state, code, security, challenge, api, password } = await totpFixture(t);
  const codes = Array.from({ length: 4 }, () => randomBytes(8).toString("base64url").slice(0, 10).toUpperCase());
  const hashes = codes.map(value => createHash("sha256").update(value).digest("hex"));
  await db.prepare("UPDATE admin_account SET two_factor_enabled=1,totp_secret='unavailable',backup_codes=? WHERE id=1")
    .bind(JSON.stringify(hashes)).run();
  assert.equal((await security("2fa-disable")).status, 401);
  assert.equal((await security("2fa-disable", { totpCode: code() })).status, 503);
  const create = extra => api("/api/backup/archives", "POST", { action: "create", currentPassword: password, ...extra });
  assert.equal((await create({})).status, 401);
  assert.equal((await create({ totpCode: codes[0], currentPassword: "wrong" })).status, 401);
  assert.deepEqual(JSON.parse((await state()).backup_codes), hashes);
  const results = await Promise.all([create({ totpCode: codes[0].toLowerCase() }), create({ recoveryCode: codes[0] })]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 401]);
  assert.equal((await security("2fa-disable", { totpCode: codes[0] })).status, 401);
  assert.equal((await (await challenge())(codes[0])).status, 401);
  assert.equal((await (await challenge())(codes[1])).status, 200);
  assert.equal((await create({ totpCode: codes[1] })).status, 401);
  const rotated = await security("recovery-regenerate", { totpCode: codes[2] });
  assert.equal(rotated.status, 200);
  assert.equal((await security("2fa-disable", { totpCode: codes[3] })).status, 401);
  assert.equal((await security("2fa-disable", { totpCode: rotated.body.backupCodes[0] })).status, 200);
  assert.equal((await state()).two_factor_enabled, 0);
});

test("invalid sensitive parameters and an incorrect password preserve all ten codes, including the submitted one", async t => {
  const { db, worker, state, api, password, security } = await totpFixture(t);
  const codes = Array.from({ length: 10 }, () => randomBytes(8).toString("base64url").slice(0, 10).toUpperCase());
  const hashes = codes.map(value => createHash("sha256").update(value).digest("hex"));
  await db.prepare("UPDATE admin_account SET two_factor_enabled=1,totp_secret='unavailable',backup_codes=? WHERE id=1")
    .bind(JSON.stringify(hashes)).run();
  const proof = { currentPassword: password, totpCode: codes[0] };
  const config = { action: "configure", enabled: true, retentionDays: 14 };
  const archive = "/api/backup/archive";
  const archives = "/api/backup/archives";
  const account = "/api/auth/security";
  const blank = { format: "yuexiaji-collection-backup", version: 1, subjects: [] };
  for (const [path, body, status = 400] of [
    [account, { action: "username", username: "!" }],
    [account, { action: "duration", sessionDuration: 42 }],
    [account, { action: "session-delete", id: -1 }],
    [account, { action: "session-delete", id: 999999 }, 404],
    [account, { action: "password", newPassword: "short" }],
    ["/api/bangumi/account", { accessToken: " " }],
    ["/api/bangumi/account", { token: "test", tokenValidityDays: 2 }],
    ["/api/integrations/animeschedule", { token: "" }],
    [archives, { ...config, enabled: "true" }],
    [archives, { ...config, retentionDays: 8 }],
    [archives, { action: "continue", id: "missing-record" }, 404],
    [archive, { action: "authorize-download", id: " " }],
    [archive, { action: "preview", id: "missing-record" }, 404],
    [archive, { action: "upload-start", manifest: { version: 0 } }],
    [archive, { action: "restore", confirmed: false, id: "missing-record", expectedFingerprint: "x" }],
    ["/api/backup/import", { mode: "preview", backup: { ...blank, subjects: "invalid" } }],
    ["/api/backup/import", { mode: "import", backup: blank, confirmed: false }],
    ["/api/backup/import", { mode: "import", backup: blank, confirmed: true, expectedRevision: "stale" }, 409],
    [archives, { ...config, currentPassword: "wrong" }, 401],
  ]) {
    const result = await api(path, "POST", { ...proof, ...body });
    assert.equal(result.status, status, path + " " + (body.action ?? body.mode ?? "bind"));
    assert.equal(result.body.grant, undefined);
    assert.equal(result.body.preImportBackup, undefined);
    assert.deepEqual(JSON.parse((await state()).backup_codes), hashes);
  }
  const status = (await api(account)).body.account;
  assert.equal(status.recoveryCodesRemaining, 10);
  const anonymous = await worker.dispatchFetch("http://localhost/api/auth/status");
  assert.equal((await anonymous.json()).account, null);
  for (const secret of [...codes, ...hashes]) assert.ok(!JSON.stringify(status).includes(secret));
  assert.equal((await api(archives, "POST", { ...proof, ...config })).status, 200);
  assert.equal((await api("/api/auth/status")).body.account.recoveryCodesRemaining, 9);
  assert.equal((await security("duration", { ...proof, sessionDuration: 86400 })).status, 401);
  assert.deepEqual(JSON.parse((await state()).backup_codes), hashes.slice(1));
  // The isolated Worker has no OpenList service. Once valid parameters
  // and credentials pass, an operation failure does not refund the code.
  const next = { ...proof, totpCode: codes[1] };
  assert.equal((await api("/api/backup/providers", "POST", next)).status, 409);
  assert.equal((await api(archives, "POST", { ...next, ...config })).status, 401);
  assert.deepEqual(JSON.parse((await state()).backup_codes), hashes.slice(2));
});

test("TOTP key failure never bypasses a challenge, one-use recovery codes remain usable", async t => {
  const { db, state, code, security, challenge, api } = await totpFixture(t, randomBytes(32).toString("base64url"));
  const { sealTotp, totpKeys } = await import("../app/lib/totp-vault.ts");
  const [old] = await totpKeys(randomBytes(32).toString("base64url"));
  const sealed = await sealTotp(1, "A".repeat(32), old);
  const recovery = randomBytes(8).toString("base64url").slice(0, 10).toUpperCase();
  const codes = JSON.stringify([createHash("sha256").update(recovery).digest("hex")]);
  await db.prepare("UPDATE admin_account SET two_factor_enabled=1,totp_secret=?,backup_codes=? WHERE id=1")
    .bind(sealed, codes).run();
  const verify = await challenge();
  const rejected = await verify(code());
  assert.equal(rejected.status, 503);
  assert.equal(rejected.headers.get("set-cookie"), null);
  assert.equal((await security("2fa-disable", { totpCode: code() })).status, 503);
  assert.equal((await verify(recovery)).status, 200);
  assert.equal((await api("/api/auth/security")).body.account.recoveryCodesRemaining, 0);
  for (const action of ["recovery-regenerate", "2fa-disable"]) {
    assert.equal((await security(action)).status, 401);
    assert.equal((await security(action, { totpCode: recovery })).status, 401);
  }
  assert.equal((await (await challenge())(recovery)).status, 401);
  assert.deepEqual(await state(), { totp_secret: sealed, backup_codes: "[]", last_totp_step: null, two_factor_enabled: 1 });
});

test("rotating TOTP keys accepts the previous key and requires a fresh code to disable", async t => {
  const a = randomBytes(32).toString("base64url");
  const b = randomBytes(32).toString("base64url");
  const { db, state, security, code } = await totpFixture(t, b + "," + a);
  const { sealTotp, totpKeys } = await import("../app/lib/totp-vault.ts");
  const [previous] = await totpKeys(a);
  const sealed = await sealTotp(1, "A".repeat(32), previous);
  await db.prepare("UPDATE admin_account SET two_factor_enabled=1,totp_secret=? WHERE id=1").bind(sealed).run();
  const rotated = await security("recovery-regenerate", { totpCode: code() });
  assert.equal(rotated.status, 200);
  assert.equal((await state()).totp_secret, sealed);
  assert.equal((await security("2fa-disable", { totpCode: code(1) })).status, 200);
  assert.deepEqual(await state(), { totp_secret: "", backup_codes: "[]", last_totp_step: null, two_factor_enabled: 0 });
});

test("backup and credential routes require password plus enabled TOTP even with a valid session", async t => {
  const fixture = await isolatedWorker(t);
  const { db } = fixture;
  const api = await browserApi(fixture);
  const { createHmac, pbkdf2Sync } = await import("node:crypto");
  const currentPassword = randomUUID();
  const salt = randomBytes(16);
  const digest = pbkdf2Sync(currentPassword, salt, 100000, 32, "sha256").toString("base64url");
  const hash = ["pbkdf2-sha256", 100000, salt.toString("base64url"), digest].join("$");
  // 20 zero bytes, encoded as Base32 for the disposable test account only.
  await db.batch([
    db.prepare("UPDATE admin_account SET password_hash=?,two_factor_enabled=1,totp_secret=? WHERE id=1")
      .bind(hash, "A".repeat(32)),
    db.prepare("INSERT INTO bangumi_account(admin_id,bangumi_user_id,username,token_ciphertext,created_at,updated_at) VALUES(1,1,'demo','old',1,1)"),
    db.prepare("INSERT INTO external_service_credentials(provider,admin_id,token_ciphertext,created_at,updated_at) VALUES('animeschedule',1,'old',1,1)"),
  ]);
  for (const path of ["/api/backup/archive?id=fixture&format=json", "/api/backup/export"]) {
    assert.equal((await api(path, "GET", undefined, true)).ok, false);
  }
  const bangumi = "/api/bangumi/account";
  const schedule = "/api/integrations/animeschedule";
  const archive = "/api/backup/archive";
  for (const [path, method, body] of [
    [bangumi, "POST", { accessToken: randomUUID() }],
    [bangumi, "DELETE", {}],
    [schedule, "POST", { token: randomUUID() }],
    [schedule, "DELETE", {}],
    [archive, "POST", { action: "restore", id: "x", confirmed: true, expectedFingerprint: "x" }],
    [archive, "POST", { action: "authorize-download", id: "x" }],
    ["/api/backup/export", "POST", {}],
    ["/api/backup/import", "POST", { mode: "import", confirmed: true }],
  ]) {
    const denied = await api(path, method, { ...body, currentPassword });
    assert.equal(denied.status, 401, path);
    assert.match(denied.body.error, /TOTP/);
    assert.equal(denied.body.preImportBackup, undefined);
  }
  for (const table of ["bangumi_account", "external_service_credentials"]) {
    assert.equal((await db.prepare("SELECT token_ciphertext FROM " + table).first()).token_ciphertext, "old");
  }
  const step = Buffer.alloc(8);
  step.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const bytes = createHmac("sha1", Buffer.alloc(20)).update(step).digest();
  const totpCode = String((bytes.readUInt32BE(bytes.at(-1) & 15) & 0x7fffffff) % 1000000).padStart(6, "0");
  const proof = { currentPassword, totpCode };
  assert.equal((await api(bangumi, "DELETE", { totpCode })).status, 401);
  assert.equal((await api(bangumi, "DELETE", proof)).status, 200);
  assert.equal(await db.prepare("SELECT 1 FROM bangumi_account").first(), null);
  assert.equal((await api(schedule, "DELETE", proof)).status, 401, "used TOTP cannot authorize a second operation");
  assert.equal((await db.prepare("SELECT token_ciphertext FROM external_service_credentials").first()).token_ciphertext, "old");
});

async function recoveryFixture(t) {
  const fixture = await isolatedWorker(t);
  const api = await browserApi(fixture);
  const { pbkdf2Sync } = await import("node:crypto");
  const currentPassword = randomUUID(), salt = randomBytes(16);
  const digest = pbkdf2Sync(currentPassword, salt, 100000, 32, "sha256").toString("base64url");
  const hash = ["pbkdf2-sha256", 100000, salt.toString("base64url"), digest].join("$");
  await fixture.db.prepare("UPDATE admin_account SET password_hash=? WHERE id=1").bind(hash).run();
  const restore = ids => api("/api/deletions", "POST", { currentPassword, confirmed: true, ids });
  const list = async () => (await api("/api/deletions")).body.items;
  return { ...fixture, api, restore, list, currentPassword };
}

test("recent deletions restore the exact browser gallery and Agent device together, with proof and no replay", async t => {
  const { worker, owner, db, api, restore, list, nova, currentPassword } = await recoveryFixture(t);
  const bucket = await worker.getR2Bucket("BUCKET");
  const key = "media-assets/" + createHash("sha256").update(owner).digest("hex") + "/gallery/789";
  const receipt = "device-assets/" + owner + "/receipt/982";
  await bucket.put(key, display);
  await bucket.put(receipt, display);
  await db.batch([
    db.prepare(`INSERT INTO user_subjects(id,user_key,type,title,thumbnail,note,tags,collection,updated_at)
      VALUES(32,?,'visual','Keep me','/api/media-assets?v=789','Local','["red"]','Series',1)`).bind(owner),
    db.prepare(`INSERT INTO user_subject_images(id,user_key,subject_id,thumbnail,is_cover,image_hash,created_at,updated_at)
      VALUES(31,?,32,'/api/media-assets?v=789&ref=33',1,'hash',1,1)`).bind(owner),
    db.prepare(`INSERT INTO media_storage_links(id,user_key,media_id,provider,path,is_primary,created_at,updated_at)
      VALUES(33,?,32,'baidu','/private/file',1,1,1)`).bind(owner),
    db.prepare(`INSERT INTO user_devices(id,user_key,name,category,receipt_image,rating,review,updated_at)
      VALUES(34,?,'Device','audio','/api/device-assets?purpose=receipt&v=982',9,'Mine',1)`).bind(owner),
  ]);
  assert.equal((await api("/api/media?id=32", "DELETE")).status, 200);
  const removeDevice = () => worker.dispatchFetch("http://localhost/api/agent/devices?id=34", {
    method: "DELETE", headers: { authorization: "Bearer " + nova, "Idempotency-Key": "delete-and-recover" },
  });
  assert.equal((await removeDevice()).status, 200);
  const items = await list();
  assert.equal(items.length, 2);
  assert.deepEqual(items.map(it => it.agent), ["nova", "browser"]);
  assert.deepEqual(items[1].tags, ["red"]);
  assert.equal(items[1].images, 1);
  assert.equal(items[1].links, 1);
  assert.equal(items[0].score, 9);
  assert.doesNotMatch(JSON.stringify(items), /private|api\/|hash|response_json|deletion_snapshot|delete-and-recover/);
  assert.equal((await worker.dispatchFetch("http://localhost/api/deletions", { headers: { authorization: "Bearer " + nova } })).status, 401);
  const ids = items.map(it => it.id);
  assert.equal((await api("/api/deletions", "POST", { ids, confirmed: true })).status, 401);
  assert.equal((await api("/api/deletions", "POST", { ids, currentPassword })).status, 400);
  assert.equal((await restore([ids[0], ids[0]])).status, 400);
  assert.equal((await restore([...ids, 99999])).status, 409);
  await bucket.delete(key);
  const missing = await restore(ids);
  assert.equal(missing.status, 409);
  assert.match(missing.body.error, /丢失/);
  await bucket.put(key, display);
  await db.prepare("INSERT INTO user_subjects(id,user_key,type,title,updated_at) VALUES(32,'other','anime','Other',1)").run();
  assert.equal((await restore(ids)).status, 409);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM user_devices").first()).n, 0);
  assert.equal((await list()).length, 2);
  await db.prepare("DELETE FROM user_subjects WHERE user_key='other'").run();
  const result = await restore(ids);
  assert.deepEqual(result.body, { ok: true, restored: 2 });
  assert.equal((await list()).length, 0);
  assert.equal((await restore(ids)).status, 409);
  assert.equal((await removeDevice()).headers.get("x-idempotent-replay"), "true");
  assert.deepEqual(await db.prepare("SELECT id,note,tags,collection FROM user_subjects").first(),
    { id: 32, note: "Local", tags: '["red"]', collection: "Series" });
  assert.deepEqual(await db.prepare("SELECT id,subject_id,is_cover,image_hash FROM user_subject_images").first(),
    { id: 31, subject_id: 32, is_cover: 1, image_hash: "hash" });
  assert.deepEqual(await db.prepare("SELECT id,media_id,is_primary,path FROM media_storage_links").first(),
    { id: 33, media_id: 32, is_primary: 1, path: "/private/file" });
  assert.deepEqual(await db.prepare("SELECT id,rating,review FROM user_devices").first(), { id: 34, rating: 9, review: "Mine" });
  await expireDeletion(worker, db, "delete-and-recover");
  assert.ok(await bucket.head(receipt));
});

test("expired, missing and already restored deletions preserve the entire set of recovery codes", async t => {
  const fixture = await recoveryFixture(t);
  const { api, db, owner, list, currentPassword } = fixture;
  const agent = agentApi(fixture);
  for (const id of [1, 2]) {
    await db.prepare("INSERT INTO user_subjects(id,user_key,type,title,updated_at) VALUES(?,?,'anime',?,1)").bind(id, owner, "Test " + id).run();
    assert.equal((await agent("media?id=" + id, "DELETE")).status, 200);
  }
  const [valid, expired] = await list();
  const codes = Array.from({ length: 10 }, () => randomUUID().slice(0, 10).toUpperCase());
  const hashes = codes.map(code => createHash("sha256").update(code).digest("hex"));
  await db.batch([
    db.prepare("UPDATE agent_operations SET redact_after=1 WHERE id=?").bind(expired.id),
    db.prepare("UPDATE admin_account SET two_factor_enabled=1,totp_secret='unavailable',backup_codes=?").bind(JSON.stringify(hashes)),
  ]);
  const restore = (ids, index = 0) => api("/api/deletions", "POST", { ids, confirmed: true, currentPassword, totpCode: codes[index] });
  const remaining = async () => JSON.parse(await db.prepare("SELECT backup_codes FROM admin_account").first("backup_codes"));
  assert.equal((await restore([valid.id, expired.id])).status, 409);
  assert.equal((await restore([999999])).status, 409);
  assert.deepEqual(await remaining(), hashes);
  assert.equal((await list()).length, 1);
  assert.equal((await restore([valid.id])).status, 200);
  assert.equal((await restore([valid.id], 1)).status, 409);
  assert.equal((await restore([valid.id])).status, 401);
  assert.deepEqual(await remaining(), hashes.slice(1));
});

test("recent deletions reject expired, tampered and foreign snapshots and keep newer tags", async t => {
  const fixture = await recoveryFixture(t);
  const { db, list, restore, owner } = fixture;
  const agent = agentApi(fixture);
  await db.prepare(`INSERT INTO user_subjects(id,user_key,type,title,tags,character_tags,score,updated_at)
    VALUES(7,?,'anime','Remember','["a","b"]','["c"]',8,1)`).bind(owner).run();
  assert.equal((await agent("tags?tag=b", "DELETE")).status, 200);
  const [tag] = await list();
  assert.equal(tag.title, "标签「b」");
  await db.prepare(`UPDATE user_subjects SET tags='["a","c","new"]'`).run();
  assert.equal((await restore([tag.id])).status, 409);
  await db.prepare(`UPDATE user_subjects SET tags='["a","c"]',note='keep'`).run();
  assert.equal((await restore([tag.id])).status, 200);
  assert.deepEqual(await db.prepare("SELECT tags,character_tags,note,score FROM user_subjects").first(),
    { tags: '["a","b"]', character_tags: '["c"]', note: "keep", score: 8 });
  assert.equal((await agent("media?id=7", "DELETE")).status, 200);
  const [item] = await list();
  await db.prepare("UPDATE agent_operations SET user_key='other' WHERE id=?").bind(item.id).run();
  assert.deepEqual(await list(), []);
  assert.equal((await restore([item.id])).status, 409);
  await db.prepare("UPDATE agent_operations SET user_key=?,deletion_snapshot=json_set(deletion_snapshot,'$.subject.user_key','other') WHERE id=?")
    .bind(owner, item.id).run();
  assert.equal((await list())[0].kind, "invalid");
  assert.equal((await restore([item.id])).status, 409);
  await db.prepare("UPDATE agent_operations SET redact_after=1 WHERE id=?").bind(item.id).run();
  assert.equal((await restore([item.id])).status, 409);
  assert.deepEqual(await list(), []);
});

test("restoring a primary storage link reverses only the automatic promotion", async t => {
  const { db, api, owner, list, restore } = await recoveryFixture(t);
  await db.prepare("INSERT INTO user_subjects(id,user_key,type,title,updated_at) VALUES(7,?,'anime','Seven',1)").bind(owner).run();
  for (const id of [21, 22]) {
    await db.prepare("INSERT INTO media_storage_links(id,user_key,media_id,provider,path,is_primary,created_at,updated_at) VALUES(?,?,7,'baidu',?,?,1,1)")
      .bind(id, owner, "/path-" + id, Number(id === 21)).run();
  }
  for (const changed of [false, true]) {
    assert.equal((await api("/api/media/storage?mediaId=7&id=21", "DELETE")).status, 200);
    const [link] = await list();
    assert.equal(link.parentId, 7);
    if (changed) await db.prepare("UPDATE media_storage_links SET updated_at=updated_at+100,note='kept' WHERE id=22").run();
    assert.equal((await restore([link.id])).status, 200);
    assert.equal((await db.prepare("SELECT id FROM media_storage_links WHERE is_primary=1").first()).id, changed ? 22 : 21);
  }
});

test("restoring multiple link deletions together with their parent preserves the original primary", async t => {
  const { db, api, owner, list, restore } = await recoveryFixture(t);
  await db.prepare("INSERT INTO user_subjects(id,user_key,type,title,updated_at) VALUES(7,?,'anime','Seven',1)").bind(owner).run();
  for (const id of [21, 22, 23]) {
    await db.prepare("INSERT INTO media_storage_links(id,user_key,media_id,provider,path,is_primary,created_at,updated_at) VALUES(?,?,7,'baidu',?,?,1,1)")
      .bind(id, owner, "/path-" + id, Number(id === 21)).run();
  }
  const primary = () => db.prepare("SELECT id FROM media_storage_links WHERE media_id=7 AND is_primary=1").first("id");
  for (let i = 0; i < 2; i++) {
    const id = await primary();
    assert.equal((await api("/api/media/storage?mediaId=7&id=" + id, "DELETE")).status, 200);
  }
  assert.equal((await api("/api/media?id=7", "DELETE")).status, 200);
  const ids = (await list()).map(item => item.id);
  assert.equal(ids.length, 3);
  assert.equal((await restore(ids.reverse())).status, 200);
  assert.equal(await primary(), 21);
  assert.deepEqual((await db.prepare("SELECT id FROM media_storage_links WHERE media_id=7 AND updated_at>1 ORDER BY id").all()).results,
    [{ id: 21 }, { id: 22 }, { id: 23 }]);
});

test("single-field device and storage writes require current versions, including primary changes and replay", async t => {
  const fixture = await isolatedWorker(t);
  const web = await browserApi(fixture);
  const agent = agentApi(fixture);
  const { device } = (await agent("devices", "POST", { name: "Original", review: "Local", category: "audio" })).body;
  assert.equal(device.updatedAtMs, Date.parse(device.updatedAt));
  const id = device.id, expectedUpdatedAt = device.updatedAtMs;
  const writers = [
    body => agent("devices", "PATCH", body),
    body => web("/api/devices", "POST", body),
  ];
  for (const write of writers) assert.equal((await write({ id, name: "No version" })).status, 409);
  const race = await Promise.all(writers.map((write, index) => write({ id, expectedUpdatedAt, name: "Edit-" + index })));
  assert.deepEqual(race.map(result => result.status).sort(), [200, 409]);
  for (const write of writers) assert.equal((await write({ id, expectedUpdatedAt, name: "Stale" })).status, 409);
  const current = (await agent("devices?id=" + id)).body.device;
  assert.ok(current.updatedAtMs > expectedUpdatedAt);
  assert.equal(current.review, "Local");
  assert.match(current.name, /^Edit-/);

  const mediaId = (await agent("media", "POST", { title: "Links" })).body.subject.id;
  const links = [];
  for (const path of ["/primary", "/spare"]) {
    links.push((await agent("storage", "POST", { mediaId, provider: "mega", path })).body.storageLink);
  }
  const [primary, spare] = links;
  const modify = { id: spare.id, mediaId, isPrimary: true };
  assert.equal((await web("/api/media/storage", "PATCH", modify)).status, 409);
  assert.equal((await agent("storage", "PATCH", modify)).status, 409);
  const raceLinks = await Promise.all(["A", "B"].map(label =>
    agent("storage", "PATCH", { ...modify, label, expectedUpdatedAt: spare.updatedAt })));
  assert.deepEqual(raceLinks.map(result => result.status).sort(), [200, 409]);
  const stale = { mediaId, id: primary.id, isPrimary: true, expectedUpdatedAt: primary.updatedAt };
  for (let n = 0; n < 2; n++) {
    const rejected = await agent("storage", "PATCH", stale, "stale-primary");
    assert.equal(rejected.status, 409);
    assert.equal(rejected.body.code, "storage_conflict");
  }
  assert.equal((await web("/api/media/storage", "PATCH", stale)).status, 409);
  const latest = (await agent("storage?mediaId=" + mediaId)).body.storageLinks;
  assert.deepEqual(latest.map(row => [row.id, row.isPrimary]), [[spare.id, true], [primary.id, false]]);
  assert.ok(latest[0].updatedAt > spare.updatedAt);
  assert.ok(latest[1].updatedAt > primary.updatedAt);
  const result = await web("/api/media/storage", "PATCH", { ...stale, expectedUpdatedAt: latest[1].updatedAt });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.storageLinks.map(row => row.isPrimary), [true, false]);
});
