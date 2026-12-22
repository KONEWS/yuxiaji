import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import wrangler from "wrangler";

const endpoint = "http://localhost/api/agent/gallery/upload";
// Static lossless WebPs, 8x4 and 4x2, respectively.
const display = Buffer.from("UklGRh4AAABXRUJQVlA4TBEAAAAvB8AAAAdQ1UZ0t/+BiOh/AAA=", "base64");
const preview = Buffer.from("UklGRh4AAABXRUJQVlA4TBEAAAAvA0AAAAdQ1UZ0t/+BiOh/AAA=", "base64");

function compiledWorker(bindings) {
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
    bindings,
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

async function post(worker, token, key, gallery, source) {
  const form = new FormData();
  form.set("galleryId", String(gallery));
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
  return { status: response.status, replay: response.headers.get("x-idempotent-replay"), body: await response.json() };
}

async function isolatedWorker(t, overrides = {}) {
  const owner = "isolated-owner";
  const nova = randomUUID();
  const hikari = randomUUID();
  const worker = compiledWorker({ DEFAULT_USER_ID: owner, YUEXIAJI_NOVA_TOKEN: nova, YUEXIAJI_HIKARI_TOKEN: hikari, ...overrides });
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
  const key = first.body.objectKey;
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
  const logout = await worker.dispatchFetch("http://localhost/api/auth/logout", { method: "POST", headers: { cookie } });
  assert.equal(logout.status, 200);
  assert.match(logout.headers.get("clear-site-data"), /"storage"/);
  assert.equal((await worker.dispatchFetch(url, { headers: { cookie } })).status, 401);
});

test("restored references share a display asset and preview until final removal", async t => {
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
    for (const suffix of ["", ".wall-v1.webp"]) assert.equal(Boolean(await r2.head(key + suffix)), id === 1);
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
    assert.equal((await submit("security", { action }, first)).status, 401);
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
    assert.equal(Boolean(await bucket.head(prefix + "/receipt/999")), id === 1);
    assert.ok(await bucket.head(prefix + "/cover/999"));
  }
});
