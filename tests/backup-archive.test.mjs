import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { after, before, beforeEach, test } from "node:test";
import { deflateSync } from "node:zlib";
import wrangler from "wrangler";
import { backupCrc32, inspectBackupZip, readBackupZipEntry } from "../app/lib/backup-zip.ts";
import { finishArchiveUpload, startArchiveUpload } from "../app/lib/backup/archive-assets.ts";
import { MAX_ASSETS } from "../app/lib/backup/archive-store.ts";
import { uploadBackupParts } from "../app/lib/client/backup-upload.ts";
import { restoredSequences, siteBackupFingerprint } from "../app/lib/site-backup-data.ts";
import { runBackupRestoreDrill } from "../scripts/backup-restore-drill.mjs";

const { unstable_dev, unstable_splitSqlQuery: splitSqlQuery } = wrangler;
const owner = "backup-archive-owner";
const ownerHash = createHash("sha256").update(owner).digest("hex");
const backupPrefix = `backups-v2/${ownerHash}/`;
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const currentPassword = randomUUID();
let worker;
let cookie;
let sources;

function png(red, green, blue) {
  const chunk = (type, data) => {
    const name = Buffer.from(type);
    const result = Buffer.alloc(12 + data.length);
    result.writeUInt32BE(data.length, 0);
    name.copy(result, 4);
    data.copy(result, 8);
    result.writeUInt32BE(backupCrc32(Buffer.concat([name, data])), 8 + data.length);
    return result;
  };
  const dimensions = Buffer.alloc(13);
  dimensions.writeUInt32BE(1, 0); dimensions.writeUInt32BE(1, 4);
  dimensions[8] = 8; dimensions[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", dimensions),
    chunk("IDAT", deflateSync(Buffer.from([0, red, green, blue, 255]))), chunk("IEND", Buffer.alloc(0)),
  ]);
}
const images = [png(102, 204, 255), png(139, 140, 216), png(255, 255, 255)];

async function request(path, init = {}) {
  return worker.fetch(path, { ...init, headers: { ...(cookie ? { cookie } : {}), ...init.headers } });
}
async function api(path, body) {
  const response = await request(path, {
    method: body === undefined ? "GET" : "POST", headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() };
}
async function sql(statements) {
  const result = await api("/__test/sql", statements);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return result.body.results;
}
async function putObject(key, bytes, contentType = "image/png") {
  const response = await request(`/__test/object?key=${encodeURIComponent(key)}`, { method: "PUT", body: bytes, headers: { "content-type": contentType } });
  assert.equal(response.status, 200, await response.text());
}
async function deleteObject(key) {
  const response = await request(`/__test/object?key=${encodeURIComponent(key)}`, { method: "DELETE" });
  assert.equal(response.status, 200, await response.text());
}
async function data() {
  const result = await api("/__test/data");
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return result.body;
}
async function list() {
  const result = await api("/api/backup/archives");
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return result.body;
}
async function complete(id, grant, restore = {}) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const result = await api("/api/backup/archives", { action: "continue", id, ...(grant ? { grant, ...restore } : { currentPassword }) });
    grant = result.body.grant;
    assert.equal(result.status, 200, JSON.stringify(result.body));
    const backup = result.body.backup;
    assert.notEqual(backup.status, "failed", JSON.stringify(backup));
    if (backup.status === "complete") return backup;
  }
  assert.fail("backup did not finish within its bounded continuation requests");
}
async function createComplete() {
  const created = await api("/api/backup/archives", { action: "create", currentPassword });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  return complete(created.body.backup.id, created.body.grant);
}
function streamArchive(id, grant, headers = {}) {
  return request(`/api/backup/archive?id=${encodeURIComponent(id)}`, {
    method: "POST", body: new URLSearchParams({ grant }).toString(),
    headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
  });
}

async function download(id) {
  const authorized = await api("/api/backup/archive", { action: "authorize-download", id, currentPassword });
  assert.equal(authorized.status, 200);
  const response = await streamArchive(id, authorized.body.grant);
  assert.equal(response.status, 200, response.headers.get("content-type"));
  assert.match(response.headers.get("content-type"), /application\/zip/);
  const file = await response.blob();
  // Workerd may switch a streamed response to chunked transfer and omit the
  // length header. Validate it when supplied, then independently inspect ZIP.
  const declaredLength = response.headers.get("content-length");
  if (declaredLength !== null) assert.equal(file.size, Number(declaredLength));
  const entries = await inspectBackupZip(file);
  const parts = new Map();
  for (const entry of entries) parts.set(entry.name, await readBackupZipEntry(file, entry));
  const manifest = JSON.parse(await parts.get("backup.json").text());
  for (const asset of manifest.assets) {
    const blob = parts.get(`assets/${asset.sha256}`);
    assert.ok(blob, asset.sha256);
    assert.equal(blob.size, asset.size);
    assert.equal(sha256(Buffer.from(await blob.arrayBuffer())), asset.sha256);
  }
  return { file, entries, parts, manifest };
}
async function restore(id, proof = { currentPassword }) {
  const preview = await api("/api/backup/archive", { action: "preview", ...proof, id });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  const parameters = { action: "restore", id, expectedFingerprint: preview.body.expectedFingerprint, confirmed: true };
  const initial = await api("/api/backup/archive", { ...parameters, grant: preview.body.grant });
  assert.equal(initial.status, 202, JSON.stringify(initial.body));
  assert.equal(initial.body.needsPreparation, true);
  await complete(initial.body.preRestoreBackupId, initial.body.grant, { restoreId: id, expectedFingerprint: parameters.expectedFingerprint });
  parameters.preRestoreBackupId = initial.body.preRestoreBackupId;
  parameters.grant = initial.body.grant;
  let continuations = 0;
  for (let attempt = 0; attempt < 20; attempt++) {
    const result = await api("/api/backup/archive", parameters);
    assert.ok([200, 202].includes(result.status), JSON.stringify(result.body));
    if (result.status === 200) return { ...result.body, parameters, continuations };
    parameters.grant = result.body.grant;
    assert.equal(result.body.needsMore, true);
    continuations++;
  }
  assert.fail("restore did not finish within its bounded continuation requests");
}

before(async () => {
  worker = await unstable_dev("tests/fixtures/backup-archive-worker.mjs", {
    config: "tests/fixtures/backup-archive-wrangler.jsonc", envFiles: ["tests/fixtures/.env.test"],
    persist: false, local: true, logLevel: "error",
    experimental: { disableExperimentalWarning: true, disableDevRegistry: true, showInteractiveDevSession: false, testMode: true, watch: false },
  });
  for (const name of (await readdir("drizzle")).filter((name) => name.endsWith(".sql")).sort()) {
    await sql(splitSqlQuery(await readFile(`drizzle/${name}`, "utf8")));
  }
  const setup = await worker.fetch("/__test/setup", { method: "POST", body: currentPassword });
  assert.equal(setup.status, 200, await setup.text());
  cookie = setup.headers.get("set-cookie")?.split(";")[0];
});
after(async () => { await worker?.stop(); });

beforeEach(async () => {
  await request("/__test/objects", { method: "DELETE" });
  await sql([
    "DELETE FROM user_subject_images", "DELETE FROM media_storage_links", "DELETE FROM user_subjects",
    "DELETE FROM user_devices", "DELETE FROM user_state", "DELETE FROM anime_airing_schedule",
    "DELETE FROM external_service_credentials",
  ]);
  sources = Array.from({ length: 10 }, (_, index) => ({
    url: `/api/media-assets?v=${1700000000000 + index}`,
    key: `media-assets/${ownerHash}/gallery/${1700000000000 + index}`,
    bytes: images[index % images.length],
  }));
  sources.push(
    { url: "/api/device-assets?purpose=cover&v=1700000001000", key: `device-assets/${owner}/cover/1700000001000`, bytes: images[1] },
    { url: "/api/device-assets?purpose=receipt&v=1700000001001", key: `device-assets/${owner}/receipt/1700000001001`, bytes: images[2] },
    { url: "/api/avatar?v=1700000002000", key: `avatars/${ownerHash}/1700000002000`, bytes: images[0] },
    { url: "/api/background?v=1700000003000", key: `backgrounds/${ownerHash}/1700000003000`, bytes: images[2] },
  );
  for (const source of sources) await putObject(source.key, source.bytes);
  await sql([
    { sql: "INSERT INTO user_subjects (id,user_key,type,title,note,source,score,tags,metadata,updated_at) VALUES (10,?,'anime','备份作品','原始简介','manual',9,?,?,1700000000000)", params: [owner, '["百合"]', JSON.stringify({ backdropImage: sources[1].url, overview: "保留完整简介" })] },
    { sql: "INSERT INTO user_subjects (id,user_key,type,title,source,thumbnail,updated_at) VALUES (20,?,'visual','备份画廊','manual',?,1700000000000)", params: [owner, sources[0].url] },
    ...sources.slice(0, 10).map((source, index) => ({ sql: "INSERT INTO user_subject_images (id,user_key,subject_id,thumbnail,sort_order,is_cover,width,height,mime,created_at,updated_at) VALUES (?,?,20,?,?,?,1,1,'image/png',1700000000000,1700000000000)", params: [201 + index, owner, source.url, index, index === 0 ? 1 : 0] })),
    { sql: "INSERT INTO media_storage_links (id,user_key,media_id,provider,path,created_at,updated_at) VALUES (301,?,20,'mega','/archives/originals',1700000000000,1700000000000)", params: [owner] },
    { sql: "INSERT INTO user_devices (id,user_key,name,category,cover_image,receipt_image,cover_offset_x,updated_at) VALUES (401,?,'测试设备','audio',?,?,12.5,1700000000000)", params: [owner, sources[10].url, sources[11].url] },
    { sql: "INSERT INTO user_state (user_key,anime_json,avatar_image,background_version,primary_color,updated_at) VALUES (?,'[]',?,1700000003000,'#66CCFF',1700000000000)", params: [owner, sources[12].url] },
  ]);
});

async function uploadBrowserAsset(bytes, purpose, wallPreview) {
  const form = new FormData();
  form.set("image", new Blob([bytes], { type: "image/png" }), "upload.png");
  if (purpose) form.set("purpose", purpose);
  if (wallPreview) form.set("wallPreview", wallPreview, "wall.webp");
  const post = new Request("http://localhost/api/media-assets", { method: "POST", body: form });
  const uploaded = await request("/api/media-assets", {
    method: "POST", headers: { "content-type": post.headers.get("content-type") }, body: await post.arrayBuffer(),
  });
  const result = await uploaded.json();
  assert.equal(uploaded.status, 200, JSON.stringify(result));
  const version = new URL(result.url, "http://localhost").searchParams.get("v");
  const key = `media-assets/${ownerHash}/gallery/${version}.wall-v1.webp`;
  return { url: result.url, preview: await request("/__test/object?key=" + encodeURIComponent(key)) };
}

test("gallery uploads reuse the browser WebP byte for byte, while regular covers ignore it", async () => {
  const previewBytes = Buffer.from(await (await request(sources[1].url + "&preview=wall")).arrayBuffer());
  const webp = new Blob([previewBytes], { type: "image/webp" });
  const { url, preview } = await uploadBrowserAsset(sources[0].bytes, "gallery", webp);
  assert.equal(preview.status, 200);
  assert.equal(preview.headers.get("content-type"), "image/webp");
  assert.deepEqual(Buffer.from(await preview.arrayBuffer()), previewBytes);
  assert.deepEqual(Buffer.from(await (await request(url + "&preview=wall")).arrayBuffer()), previewBytes);
  assert.deepEqual(Buffer.from(await (await request(url)).arrayBuffer()), sources[0].bytes);
  assert.equal((await uploadBrowserAsset(sources[0].bytes, undefined, webp)).preview.status, 404);
});

test("invalid browser previews fall back to the display image for server conversion", async () => {
  const expected = Buffer.from(await (await request(sources[0].url + "&preview=wall")).arrayBuffer());
  const other = Buffer.from(await (await request(sources[1].url + "&preview=wall")).arrayBuffer());
  assert.notDeepEqual(other, expected);
  for (const bad of [
    new Blob([other], { type: "image/png" }),
    new Blob([sources[1].bytes], { type: "image/webp" }),
    new Blob([other.subarray(0, -2)], { type: "image/webp" }),
    new Blob([new Uint8Array(1024 * 1024 + 1)], { type: "image/webp" }),
  ]) {
    const { preview } = await uploadBrowserAsset(sources[0].bytes, "gallery", bad);
    assert.deepEqual(Buffer.from(await preview.arrayBuffer()), expected);
  }
});

test("legacy gallery uploads store a WebP before the first wall request, while regular covers skip it", async () => {
  const bytes = sources[0].bytes;
  const { url, preview } = await uploadBrowserAsset(bytes, "gallery");
  assert.equal(preview.status, 200);
  assert.equal(preview.headers.get("content-type"), "image/webp");
  const stored = Buffer.from(await preview.arrayBuffer());
  assert.equal(stored.toString("ascii", 8, 12), "WEBP");
  assert.deepEqual(Buffer.from(await (await request(url + "&preview=wall")).arrayBuffer()), stored);
  assert.deepEqual(Buffer.from(await (await request(url)).arrayBuffer()), bytes);
  assert.equal((await uploadBrowserAsset(bytes)).preview.status, 404);
});

test("a failed wall conversion preserves the browser upload and allows a later retry", async () => {
  const truncated = sources[0].bytes.subarray(0, 8);
  const { url, preview } = await uploadBrowserAsset(truncated, "gallery");
  assert.equal(preview.status, 404);
  assert.deepEqual(Buffer.from(await (await request(url)).arrayBuffer()), truncated);
  const version = new URL(url, "http://localhost").searchParams.get("v");
  await putObject(`media-assets/${ownerHash}/gallery/${version}`, sources[0].bytes);
  assert.equal((await request(url + "&preview=wall")).headers.get("content-type"), "image/webp");
});

test("wall previews require a session, reuse private WebP derivatives and leave display files intact", async () => {
  const source = sources[0];
  const path = source.url + "&preview=wall";
  assert.equal((await worker.fetch(path)).status, 401);
  const preview = await request(path);
  assert.equal(preview.status, 200);
  assert.equal(preview.headers.get("content-type"), "image/webp");
  assert.match(preview.headers.get("cache-control"), /^private, .*immutable/);
  const bytes = Buffer.from(await preview.arrayBuffer());
  assert.equal(bytes.toString("ascii", 8, 12), "WEBP");
  assert.deepEqual(Buffer.from(await (await request(source.url)).arrayBuffer()), source.bytes);
  const files = await api("/__test/objects?prefix=media-assets/");
  assert.ok(files.body.keys.includes(source.key + ".wall-v1.webp"));
  assert.deepEqual(Buffer.from(await (await request(path)).arrayBuffer()), bytes);
  assert.equal((await api("/__test/delete-media", { url: source.url })).body.deleted, true);
  assert.equal((await request(path)).status, 404);
  assert.equal((await request(source.url)).status, 404);
  assert.equal((await request(sources[1].url)).status, 200);
  assert.equal((await request("/api/media-assets?v=9999999&preview=wall")).status, 404);
});

test("complete archives stream portable ZIPs and restore database, media, devices, avatar and background after original loss", async () => {
  const sourceOnlyImage = {
    url: "/api/media-assets?v=1700000004000", key: `media-assets/${ownerHash}/gallery/1700000004000`, bytes: images[1],
  };
  sources.push(sourceOnlyImage);
  await putObject(sourceOnlyImage.key, sourceOnlyImage.bytes);
  const externalSource = "https://example.com/reference?original=1#unchanged";
  const multilineSource = `  ${sourceOnlyImage.url}  \r\n ${externalSource}   `;
  // This object is referenced only inside the multiline source field, so it
  // cannot accidentally enter the archive through a normal image column.
  await sql([{ sql: "UPDATE user_subjects SET source_url=? WHERE user_key=? AND id=10", params: [multilineSource, owner] }]);
  const before = await data();
  const backup = await createComplete();
  assert.equal(backup.status, "complete");
  assert.equal(backup.assetCount, 15);
  const downloaded = await download(backup.id);
  assert.equal(downloaded.manifest.assets.length, 15);
  assert.ok(downloaded.manifest.assets.some((asset) => asset.urls.includes(sourceOnlyImage.url)), "the local URL inside a multiline source must be archived");
  assert.equal(downloaded.entries.length, 4, "content-addressed identical PNGs should only be stored once in ZIP");
  assert.deepEqual(downloaded.manifest.data.tables, before.data.tables);
  const damagedZip = new Uint8Array(await downloaded.file.arrayBuffer());
  const imageEntry = downloaded.entries.find((entry) => entry.name.startsWith("assets/"));
  damagedZip[imageEntry.dataOffset + imageEntry.size - 1] ^= 1;
  await assert.rejects(readBackupZipEntry(new Blob([damagedZip]), imageEntry), /校验失败/);

  // Simulate loss of the old content and originals. The current empty state
  // can still be safely backed up before the requested exact restoration.
  await sql([
    "DELETE FROM user_subject_images", "DELETE FROM media_storage_links", "DELETE FROM user_subjects",
    "DELETE FROM user_devices", "DELETE FROM user_state",
  ]);
  for (const source of sources) await deleteObject(source.key);
  const restored = await restore(backup.id);
  assert.ok(restored.continuations > 0, "more than eight images must use resumable restoration");
  const after = await data();
  assert.deepEqual(after.data.counts, before.data.counts);
  const restoredSubject = after.data.tables.user_subjects.find((row) => row.id === 10);
  assert.equal(restoredSubject.note, "原始简介");
  const restoredSourceImage = restoredSubject.source_url.split("\r\n")[0].trim();
  assert.notEqual(restoredSourceImage, sourceOnlyImage.url);
  assert.equal(restoredSubject.source_url, multilineSource.replace(sourceOnlyImage.url, restoredSourceImage),
    "only the local URL may change; CRLF, surrounding spaces and the external URL must remain byte-for-byte unchanged");
  assert.equal(after.data.tables.user_devices[0].cover_offset_x, 12.5);
  assert.equal(new Set(after.data.tables.user_subject_images.map((row) => row.thumbnail)).size, 10,
    "different original image URLs must remain distinct even when their bytes have the same SHA-256");
  for (const [index, row] of after.data.tables.user_subject_images.entries()) {
    const response = await request(row.thumbnail);
    assert.equal(response.status, 200, row.thumbnail);
    assert.equal(sha256(Buffer.from(await response.arrayBuffer())), sha256(sources[index].bytes));
  }
  const device = after.data.tables.user_devices[0];
  const settings = after.data.tables.user_state[0];
  for (const [url, source] of [
    [device.cover_image, sources[10]], [device.receipt_image, sources[11]],
    [settings.avatar_image, sources[12]], [`/api/background?v=${settings.background_version}`, sources[13]],
    [JSON.parse(after.data.tables.user_subjects.find((row) => row.id === 10).metadata).backdropImage, sources[1]],
    [restoredSourceImage, sourceOnlyImage],
  ]) {
    const response = await request(url);
    assert.equal(response.status, 200, url);
    assert.equal(sha256(Buffer.from(await response.arrayBuffer())), sha256(source.bytes));
  }
  assert.equal((await request(sources[0].url)).status, 404, "restore should use new image references without overwriting missing originals");
  assert.equal((await request(sourceOnlyImage.url)).status, 404);
  const replay = await api("/api/backup/archive", restored.parameters);
  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.equal((await data()).fingerprint, after.fingerprint);
  assert.ok((await list()).backups.some((item) => item.id === restored.preRestoreBackupId && item.kind === "before-restore" && item.status === "complete"));
});

test("missing original images cannot become a complete downloadable archive, and continuation can recover after repair", async () => {
  await deleteObject(sources[2].key);
  const created = await api("/api/backup/archives", { action: "create", currentPassword });
  const id = created.body.backup.id;
  const result = await api("/api/backup/archives", { action: "continue", currentPassword, id });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.backup.status, "failed");
  assert.match(result.body.backup.error, /缺失/);
  const authorized = await api("/api/backup/archive", { action: "authorize-download", id, currentPassword });
  assert.equal(authorized.status, 400);
  assert.equal(authorized.body.grant, undefined);
  assert.equal((await api("/api/backup/archive", { action: "preview", currentPassword, id })).status, 400);
  await putObject(sources[2].key, sources[2].bytes);
  assert.equal((await complete(id)).status, "complete");
  await download(id);
});

test("offline upload rejects changed data hashes and corrupt PNGs, then accepts the verified ZIP contents without touching live data", async () => {
  const current = await data();
  const original = await createComplete();
  const zip = await download(original.id);
  const unrelated = (await api("/api/backup/archive", { action: "authorize-download", currentPassword, id: original.id })).body.grant;
  assert.ok(unrelated);
  const clear = await request(`/__test/objects?prefix=${encodeURIComponent(backupPrefix)}`, { method: "DELETE" });
  assert.equal(clear.status, 200);
  const invalid = structuredClone(zip.manifest);
  invalid.data.tables.user_subjects[0].title = "tampered data";
  const rejected = await api("/api/backup/archive", { action: "upload-start", currentPassword, manifest: invalid });
  assert.equal(rejected.status, 400, JSON.stringify(rejected.body));
  assert.match(rejected.body.error, /校验失败/);
  const malformed = structuredClone(zip.manifest);
  malformed.assets[0].sha256 = [malformed.assets[0].sha256];
  const invalidHash = await api("/api/backup/archive", { action: "upload-start", currentPassword, manifest: malformed });
  assert.equal(invalidHash.status, 400);
  assert.match(invalidHash.body.error, /图片属性无效/);
  assert.equal((await data()).fingerprint, current.fingerprint);

  const started = await api("/api/backup/archive", { action: "upload-start", currentPassword, manifest: zip.manifest });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.equal(started.body.missingAssets.length, 3);
  const id = started.body.id;
  const firstHash = started.body.missingAssets[0];
  const putPath = `/api/backup/archive?id=${id}&sha256=${firstHash}`;
  const bytes = await zip.parts.get(`assets/${firstHash}`).arrayBuffer();
  for (const grant of [undefined, unrelated]) {
    const headers = grant ? { "x-backup-grant": grant } : {};
    assert.equal((await request(putPath, { method: "PUT", headers, body: bytes })).status, 401);
    assert.equal((await api("/api/backup/archive", { action: "upload-finish", id, grant })).status, 401);
  }
  assert.equal((await api("/api/backup/archive", { action: "upload-finish", id: original.id, grant: started.body.grant })).status, 401);
  assert.equal((await list()).backups[0].processedAssets, 0);
  const damaged = new Uint8Array(await zip.parts.get(`assets/${firstHash}`).arrayBuffer());
  damaged[damaged.length - 1] ^= 1;
  const badImage = await request(`/api/backup/archive?id=${id}&sha256=${firstHash}`, { method: "PUT", body: damaged, headers: { "content-type": "application/octet-stream", "x-backup-grant": started.body.grant } });
  assert.equal(badImage.status, 400, await badImage.text());
  assert.equal((await api("/api/backup/archive", { action: "upload-finish", id, grant: started.body.grant })).status, 400);
  assert.equal((await data()).fingerprint, current.fingerprint);
  for (const hash of started.body.missingAssets) {
    const response = await request(`/api/backup/archive?id=${id}&sha256=${hash}`, { method: "PUT", body: await zip.parts.get(`assets/${hash}`).arrayBuffer(), headers: { "content-type": "application/octet-stream", "x-backup-grant": started.body.grant } });
    assert.equal(response.status, 200, await response.text());
  }
  const finished = await api("/api/backup/archive", { action: "upload-finish", id, grant: started.body.grant, forRestore: true });
  assert.equal(finished.status, 200, JSON.stringify(finished.body));
  assert.equal(finished.body.backup.status, "complete");
  assert.equal(finished.body.previewGrant, undefined, "a plain upload cannot upgrade itself after authentication");
  assert.equal((await data()).fingerprint, current.fingerprint);
  assert.deepEqual((await download(id)).manifest, zip.manifest);
});

test("old ZIP with duplicate storage remains downloadable but cannot begin or resume a restore", async () => {
  const { id } = await createComplete();
  const path = "/api/backup/archive";
  const { expectedFingerprint } = (await api(path, { action: "preview", currentPassword, id })).body;
  const apply = { action: "restore", id, expectedFingerprint, confirmed: true, currentPassword };
  const pending = await api(path, apply);
  assert.equal(pending.status, 202);
  await complete(pending.body.preRestoreBackupId);
  const key = backupPrefix + "records/" + id + ".json";
  const record = await (await request("/__test/object?key=" + encodeURIComponent(key))).json();
  const { manifest } = record;
  const { format, version, tables, counts } = manifest.data;
  delete manifest.data.sequences;
  const link = tables.media_storage_links[0];
  link.url = "https://fixture.invalid/share";
  tables.media_storage_links.push({ ...link, id: 302, note: "second copy" });
  counts.storageLinks++;
  record.counts = counts;
  // A valid historical fingerprint must be calculated before applying today's business rules.
  manifest.dataSha256 = sha256(JSON.stringify({ format, version, tables, counts }));
  await putObject(key, JSON.stringify(record), "application/json");
  const before = await data();
  const keys = () => api("/__test/objects").then(r => r.body.keys);
  const original = await keys();
  assert.deepEqual((await download(id)).manifest, manifest);
  for (const body of [{ action: "preview", currentPassword, id }, { action: "upload-start", currentPassword, manifest }, apply,
    { ...apply, grant: pending.body.grant, preRestoreBackupId: pending.body.preRestoreBackupId }]) {
    const rejected = await api(path, body);
    assert.equal(rejected.status, 400, JSON.stringify(rejected.body));
    assert.equal(rejected.body.code, "backup_storage_conflict");
    assert.match(rejected.body.error, /#20.*备份画廊.*#301.*#302.*路径和分享链接/);
    assert.match(rejected.body.error, /恢复未开始，当前数据未改变.*网站不会自动合并重复关联.*请保留原包.*这份备份仍可下载/);
    assert.doesNotMatch(rejected.body.error, /fixture.invalid|second copy/);
    assert.equal((await data()).fingerprint, before.fingerprint);
    assert.deepEqual(await keys(), original);
  }
});

test("restore previews become invalid after a concurrent live edit", async () => {
  const backup = await createComplete();
  const preview = await api("/api/backup/archive", { action: "preview", currentPassword, id: backup.id });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  await sql([{ sql: "UPDATE user_subjects SET note='预览后的新编辑' WHERE user_key=? AND id=10", params: [owner] }]);
  const changed = await data();
  const result = await api("/api/backup/archive", { action: "restore", currentPassword, id: backup.id, expectedFingerprint: preview.body.expectedFingerprint, confirmed: true });
  assert.equal(result.status, 409, JSON.stringify(result.body));
  assert.equal((await data()).fingerprint, changed.fingerprint);
  assert.equal((await list()).backups.filter((item) => item.kind === "before-restore").length, 0);
});

test("daily cron completes one snapshot per China date and respects persisted settings and the component switch", async () => {
  assert.equal((await list()).settings.enabled, true);
  for (let n = 0; n < 2; n++) {
    const result = await api("/__test/cron", { now: "2026-11-24T20:05:00.000Z" });
    assert.equal(result.status, 200, JSON.stringify(result.body));
  }
  let current = await list();
  assert.deepEqual(current.backups.map((item) => [item.id, item.kind, item.status]), [["daily-2026-11-25", "scheduled", "complete"]]);
  const disabled = await api("/api/backup/archives", { action: "configure", currentPassword, enabled: false, retentionDays: 7 });
  assert.equal(disabled.status, 200);
  await api("/__test/cron", { now: "2026-11-25T20:05:00.000Z" });
  assert.equal((await list()).backups.length, 1);
  await api("/api/backup/archives", { action: "configure", currentPassword, enabled: true, retentionDays: 7 });
  await api("/__test/cron", { now: "2026-11-25T20:05:00.000Z", componentEnabled: "false" });
  assert.equal((await list()).backups.length, 1);
  const resumed = await api("/__test/cron", { now: "2026-11-25T20:05:00.000Z" });
  assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
  current = await list();
  assert.equal(current.settings.enabled, true);
  assert.equal(current.settings.retentionDays, 7);
  assert.equal(current.backups.length, 2);
  assert.ok(current.backups.every((item) => item.status === "complete"));
});

test("scheduled backups reuse stable rows but refresh cover hashes and produce independent private snapshots and portable ZIPs", async () => {
  const first = "daily-2026-11-25";
  const second = "daily-2026-11-26";
  const recordKey = id => backupPrefix + "records/" + id + ".json";
  const read = async id => (await request("/__test/object?key=" + encodeURIComponent(recordKey(id)))).json();
  const cron = async day => {
    const result = await api("/__test/cron", { now: `2026-11-${day}T20:05:00.000Z` });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.cost.writes, 0);
    return result.body.cost;
  };
  const image = sources[0].url;
  const sourceHash = sha256(images[1]);
  await sql([
    { sql: "UPDATE user_subjects SET image=? WHERE id=10", params: [image] },
    { sql: "DELETE FROM restored_cover_hashes WHERE user_key=? AND image=?", params: [owner, image] },
    { sql: "WITH RECURSIVE s(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM s WHERE i<160) INSERT INTO user_devices(id,user_key,name,category,updated_at) SELECT i,?,'device-'||i,'audio',1 FROM s", params: [owner] },
  ]);
  const initial = await cron(24);
  assert.ok(initial.reads > 160);
  const original = await read(first);
  assert.ok(original.snapshotStamp);
  assert.equal(original.manifest.coverHashes, undefined);
  await sql([{ sql: "INSERT INTO restored_cover_hashes(user_key,image,source_hash) VALUES(?,?,?)", params: [owner, image, sourceHash] }]);
  const next = await cron(25);
  assert.ok(next.reads < 90, `second scheduled capture read ${next.reads}`);
  const copy = await read(second);
  assert.deepEqual(copy.manifest.coverHashes, [{ image, sourceHash }]);
  assert.deepEqual(copy.manifest.data.tables, original.manifest.data.tables);
  assert.equal(copy.manifest.dataSha256, original.manifest.dataSha256);
  assert.notEqual(copy.snapshotStamp.checksum, original.snapshotStamp.checksum);
  assert.equal(JSON.stringify(await list()).includes("snapshotStamp"), false);
  assert.equal((await read((await createComplete()).id)).snapshotStamp, undefined);
  await deleteObject(recordKey(first));
  const { manifest } = await download(second);
  assert.equal("snapshotStamp" in manifest, false);
  assert.equal(JSON.stringify(manifest).includes(copy.snapshotStamp.versions.backup_images), false);
  assert.deepEqual(manifest.data.tables, (await data()).data.tables);
  await sql(["UPDATE user_subjects SET title='changed after snapshot' WHERE id=10"]);
  await restore(second);
  assert.equal((await data()).data.tables.user_subjects[0].title, manifest.data.tables.user_subjects[0].title);
});

test("cron exposes an original snapshot-read failure before any record exists and clears it after a successful same-day retry", async () => {
  const now = "2026-11-24T20:05:00.000Z";
  const failed = await api("/__test/cron", { now, failBatch: true });
  assert.equal(failed.status, 500, JSON.stringify(failed.body));
  assert.equal(failed.body.sameError, true, "the original D1 error must be rethrown without replacement");
  assert.equal(failed.body.error, "injected D1 snapshot batch failure");
  const afterFailure = await list();
  assert.equal(afterFailure.backups.length, 0, "a failed read cannot create a complete or partial snapshot record");
  assert.match(afterFailure.lastError, /injected D1 snapshot batch failure/);

  const retried = await api("/__test/cron", { now });
  assert.equal(retried.status, 200, JSON.stringify(retried.body));
  const afterRetry = await list();
  assert.equal(afterRetry.lastError, null);
  assert.equal(afterRetry.backups.length, 1);
  const backup = afterRetry.backups[0];
  assert.equal(backup.id, "daily-2026-11-25");
  assert.equal(backup.status, "complete");
  assert.equal(backup.assetCount, 14);
  assert.deepEqual((await download(backup.id)).manifest.data.tables, (await data()).data.tables);
});

function numberedImage(index) {
  const bytes = png(index % 256, Math.floor(index / 256), 160);
  return [sha256(bytes), [...bytes]];
}

async function galleryArchiveInput(count, repeatFirst = false) {
  const snapshot = (await data()).data;
  const blobs = Array.from({ length: count }, (_, index) => numberedImage(index));
  const assets = (repeatFirst ? [...blobs, blobs[0]] : blobs).map(([hash, bytes], index) => ({
    kind: "media", urls: [`/api/media-assets?v=${1700100000000 + index}`],
    sha256: hash, size: bytes.length, contentType: "image/png", crc32: backupCrc32(Uint8Array.from(bytes)),
  }));
  assert.equal(new Set(assets.map((asset) => asset.sha256)).size, count);
  const subjects = Math.ceil(assets.length / 60);
  const image = snapshot.tables.user_subject_images[0];
  const gallery = snapshot.tables.user_subjects.find((row) => row.id === 20);
  snapshot.tables = {
    user_subjects: Array.from({ length: subjects }, (_, index) => ({
      ...gallery, id: 20 + index, title: `分包画廊 ${index + 1}`, thumbnail: assets[index * 60].urls[0],
    })),
    user_subject_images: assets.map((asset, index) => ({
      ...image, id: 201 + index, subject_id: 20 + Math.floor(index / 60), thumbnail: asset.urls[0],
      sort_order: index % 60, is_cover: index % 60 === 0 ? 1 : 0,
    })),
    media_storage_links: [], user_devices: [], user_state: [], anime_airing_schedule: [],
  };
  snapshot.counts = { subjects, images: assets.length, storageLinks: 0, devices: 0, settings: 0, schedules: 0 };
  return { data: snapshot, assets, blobs };
}

async function galleryZipPart(input, part) {
  const response = await request("/__test/split-download", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...input, part }),
  });
  assert.equal(response.status, 200, response.status === 200 ? undefined : await response.text());
  return response;
}

async function seedBackupBlobs(blobs) {
  for (let i = 0; i < blobs.length; i += 200) {
    const result = await api("/__test/backup-blobs", blobs.slice(i, i + 200));
    assert.equal(result.status, 200, JSON.stringify(result.body));
  }
}

test("401 unique images download as two complete-manifest ZIP parts with bounded R2 reads", async () => {
  const input = await galleryArchiveInput(401);
  const { data: snapshot, assets } = input;
  const hashes = new Set();
  let firstManifest;
  for (const part of [1, 2]) {
    const response = await galleryZipPart(input, part);
    const expectedImages = part === 1 ? 400 : 1;
    assert.equal(Number(response.headers.get("x-test-download-parts")), 2);
    assert.equal(Number(response.headers.get("x-test-asset-reads")), expectedImages);
    assert.equal(Number(response.headers.get("x-test-total-reads")), expectedImages + 1, "only the archive record adds a non-image R2 read");
    assert.match(response.headers.get("content-disposition"), new RegExp(`-part-0${part}-of-2\\.zip`));
    const file = await response.blob();
    const entries = await inspectBackupZip(file);
    assert.equal(entries.length, expectedImages + 1);
    const manifestText = await (await readBackupZipEntry(file, entries.find((entry) => entry.name === "backup.json"))).text();
    const manifest = JSON.parse(manifestText);
    assert.deepEqual(manifest.data.tables, snapshot.tables);
    assert.deepEqual(manifest.assets, assets);
    if (firstManifest === undefined) firstManifest = manifestText;
    else assert.equal(manifestText, firstManifest, "every part must carry the same full manifest");
    for (const entry of entries.filter((entry) => entry.name.startsWith("assets/"))) {
      const bytes = Buffer.from(await (await readBackupZipEntry(file, entry)).arrayBuffer());
      const hash = entry.name.slice("assets/".length);
      assert.equal(sha256(bytes), hash);
      assert.equal(hashes.has(hash), false, "no image may be repeated across split ZIPs");
      hashes.add(hash);
    }
  }
  assert.deepEqual(hashes, new Set(assets.map((asset) => asset.sha256)));
  const invalid = await api("/__test/split-download", { ...input, part: 3 });
  assert.equal(invalid.status, 400, JSON.stringify(invalid.body));
  assert.match(invalid.body.error, /分包编号无效/);
});

async function importGalleryParts(files, expectedPuts, uniqueCount) {
  let checked = 0;
  let prompts = 0;
  const puts = [];
  const progress = [];
  const completed = await uploadBackupParts(files, {
    signal: new AbortController().signal,
    requestProof: async () => { prompts++; return { currentPassword }; },
    onArchive: () => {},
    onCheck: index => { checked = index; },
    onProgress: (index, total) => progress.push([index, total]),
  }, async (path, init) => {
    if (init.method === "PUT") {
      const hash = new URL(path, "https://local.invalid").searchParams.get("sha256");
      assert.equal(hash, expectedPuts[puts.length], "unexpected image upload");
      puts.push(hash);
    }
    const response = await request(path, init);
    const payload = await response.json();
    assert.equal(response.status, 200, payload.error);
    if (payload.missingAssets) {
      assert.equal(payload.missingAssets.length, expectedPuts.length, "only missing objects should be uploaded");
      assert.deepEqual(payload.missingAssets, expectedPuts);
      assert.equal(payload.backup.processedAssets, uniqueCount - expectedPuts.length);
    }
    return payload;
  });
  assert.equal(prompts, 1);
  assert.equal(checked, uniqueCount);
  assert.deepEqual(puts, expectedPuts);
  assert.deepEqual(progress, expectedPuts.map((_, index) => [index + 1, expectedPuts.length]));
  assert.equal(completed.status, "complete");
  assert.equal(completed.processedAssets, uniqueCount);
  assert.equal(completed.totalAssets, uniqueCount);
  assert.equal(completed.previewGrant.id, completed.id);
  return completed;
}

// Match the six table sizes from the December drill, using only rows generated
// by this local fixture. Two independent gallery URLs share one image file.
async function fullScaleArchiveInput(seed) {
  const input = await galleryArchiveInput(1068, true);
  const { tables } = input.data;
  const addImage = (kind, path, purpose) => {
    const [hash, bytes] = numberedImage(input.blobs.length);
    const url = path + (1700200000000 + input.blobs.length);
    input.blobs.push([hash, bytes]);
    input.assets.push({
      kind, ...(purpose ? { purpose } : {}), urls: [url], sha256: hash, size: bytes.length,
      contentType: "image/png", crc32: backupCrc32(Uint8Array.from(bytes)),
    });
    return url;
  };
  const subjects = 1301 - tables.user_subjects.length;
  for (let i = 0; i < subjects; i++) {
    tables.user_subjects.push({
      ...seed.user_subjects[0], id: 100 + i, title: "测试作品 " + i, subject_id: 5000 + i,
      metadata: "{}", image: i < 160 ? addImage("media", "/api/media-assets?v=") : null,
    });
  }
  tables.media_storage_links = Array.from({ length: 582 }, (_, i) => ({
    ...seed.media_storage_links[0], id: i + 1, media_id: tables.user_subjects[i].id, path: "/samples/" + i,
  }));
  tables.user_devices = Array.from({ length: 32 }, (_, i) => ({
    ...seed.user_devices[0], id: i + 1, name: "测试藏品 " + i,
    cover_image: i < 25 ? addImage("device", "/api/device-assets?purpose=cover&v=", "cover") : null,
    receipt_image: i < 24 ? addImage("device", "/api/device-assets?purpose=receipt&v=", "receipt") : null,
  }));
  const background = addImage("background", "/api/background?v=");
  tables.user_state = [{ ...seed.user_state[0], avatar_image: "", background_version: Number(background.split("=")[1]) }];
  tables.anime_airing_schedule = Array.from({ length: 491 }, (_, i) => ({
    id: i + 1, subject_id: 5000 + i, title: "测试作品 " + i, jp_title: "", weekday: 2, air_time: "22:00",
    timezone: "Asia/Tokyo", next_episode: null, next_air_at: null, season: "autumn", year: 2026, source: "custom",
    metadata: "{}", last_checked: 1700000000000, created_at: 1700000000000, updated_at: 1700000000000,
  }));
  input.data.counts = { subjects: 1301, images: 1069, storageLinks: 582, devices: 32, settings: 1, schedules: 491 };
  input.data.sequences = restoredSequences(input.data);
  return input;
}

test("four-part ZIP restores all 3476 rows and 1279 image references into a blank isolated Worker", async () => {
  const before = await data();
  const input = await fullScaleArchiveInput(before.data.tables);
  assert.equal(Object.values(input.data.tables).reduce((sum, rows) => sum + rows.length, 0), 3476);
  assert.equal(input.assets.length, 1279);
  assert.equal(new Set(input.assets.map(asset => asset.sha256)).size, 1278);
  const files = [];
  for (const part of [4, 2, 3, 1]) {
    const response = await galleryZipPart(input, part);
    assert.equal(response.headers.get("x-test-download-parts"), "4");
    const imageCount = part === 4 ? 78 : 400;
    assert.equal(Number(response.headers.get("x-test-asset-reads")), imageCount);
    assert.equal(Number(response.headers.get("x-test-total-reads")), imageCount + 1);
    files.push(await response.blob());
  }
  // The importer checks identical manifests across parts. Independently compare
  // the exported manifest to the source before relying on restore readback.
  const entry = (await inspectBackupZip(files[0])).find(item => item.name === "backup.json");
  const manifest = JSON.parse(await (await readBackupZipEntry(files[0], entry)).text());
  assert.equal(await siteBackupFingerprint(manifest.data), await siteBackupFingerprint(input.data));
  assert.deepEqual(manifest.assets, input.assets);
  await assert.rejects(runBackupRestoreDrill(files.slice(1)), /缺少数据清单或图片文件/);
  await assert.rejects(runBackupRestoreDrill([...files, files[0]]), /重复图片文件/);
  const result = await runBackupRestoreDrill(files);
  assert.deepEqual(result.counts, input.data.counts);
  assert.equal(result.verifiedImageReferences, 1279);
  assert.equal((await data()).fingerprint, before.fingerprint);
});

test("offline import reuses 1278 existing blobs across four ZIP parts without any image PUT", async () => {
  const before = await data();
  const input = await galleryArchiveInput(1278, true);
  assert.equal(input.assets.length, 1279);
  await seedBackupBlobs(input.blobs);
  const parts = [];
  for (const part of [4, 2, 3, 1]) parts.push(await (await galleryZipPart(input, part)).blob());
  const imported = await importGalleryParts(parts, [], input.blobs.length);
  assert.equal(imported.downloadParts, 4);
  assert.equal(imported.assetBytes, input.blobs.reduce((sum, [, bytes]) => sum + bytes.length, 0));
  assert.equal((await data()).fingerprint, before.fingerprint);
});

test("offline import rechecks pending progress at image 301 and uploads only absent or mismatched blobs", async () => {
  const before = await data();
  const input = await galleryArchiveInput(301);
  const file = await (await galleryZipPart(input, 1)).blob();
  const [entry] = await inspectBackupZip(file);
  const manifest = JSON.parse(await (await readBackupZipEntry(file, entry)).text());
  const { blobs, assets } = input;
  await seedBackupBlobs(blobs.slice(0, 300));
  const start = await api("/api/backup/archive", { action: "upload-start", currentPassword, manifest });
  assert.equal(start.status, 200, start.body.error);
  assert.deepEqual(start.body.missingAssets, [blobs[300][0]]);
  assert.equal(start.body.backup.processedAssets, 300);
  const incomplete = await api("/api/backup/archive", { action: "upload-finish", id: start.body.id, grant: start.body.grant });
  assert.equal(incomplete.status, 400);

  // Simulate a blob stored before an interrupted progress write, plus stale
  // positives in the old 300-hash record. The manifest has not changed.
  await deleteObject(backupPrefix + "blobs/" + assets[0].sha256);
  const wrongBytes = [...blobs[4][1]];
  wrongBytes[wrongBytes.length - 1] ^= 1;
  await seedBackupBlobs([
    blobs[300],
    [assets[1].sha256, blobs[1][1].slice(1), { crc32: assets[1].crc32 }],
    [...blobs[2], { contentType: "image/gif" }],
    [...blobs[3], { crc32: assets[3].crc32 + 1 }],
    [assets[4].sha256, wrongBytes, { crc32: assets[4].crc32 }],
  ]);
  const imported = await importGalleryParts([file], assets.slice(0, 5).map(a => a.sha256), 301);
  assert.equal(imported.id, start.body.id);
  // Re-export from the real local bucket and verify the bytes of all 301 blobs.
  assert.deepEqual((await download(imported.id)).manifest, manifest);
  assert.equal((await data()).fingerprint, before.fingerprint);
});

// The Worker tests above cover real ZIP parsing and R2. Count storage calls
// separately at the manifest limit without writing 25,000 test objects.
function inventoryManifest(count) {
  const assets = Array.from({ length: count }, (_, index) => ({
    kind: "media", urls: [`/api/media-assets?v=${1700100000000 + index}`],
    sha256: sha256("blob-" + index), size: 70, contentType: "image/png", crc32: index,
  }));
  return { assets, data: { counts: { images: count } } };
}

function inventoryObject(asset) {
  return {
    key: backupPrefix + "blobs/" + asset.sha256, size: asset.size,
    httpMetadata: { contentType: asset.contentType }, customMetadata: { crc32: String(asset.crc32) },
  };
}

test("offline import pages through the full asset limit and reuses a completed record without rewriting it", async () => {
  const manifest = inventoryManifest(MAX_ASSETS);
  const pageSize = 500;
  let pages = 0, writes = 0, leases = 0;
  let saved;
  const env = {
    assertBackupLease: async () => { leases++; },
    BUCKET: {
      get: async () => saved && { etag: String(writes), json: async () => JSON.parse(saved) },
      head: async () => assert.fail("large imports must not issue one HEAD per image"),
      list: async ({ prefix, cursor, limit, include }) => {
        assert.equal(prefix, backupPrefix + "blobs/");
        assert.equal(limit, 1000);
        assert.deepEqual(include, ["httpMetadata", "customMetadata"]);
        assert.equal(cursor, pages ? "next-" + pages : undefined);
        const offset = pages++ * pageSize;
        const objects = manifest.assets.slice(offset, offset + pageSize).map(inventoryObject);
        assert.ok(objects.length, "stop when all hashes are found, even with more history");
        return { objects, truncated: true, cursor: "next-" + pages };
      },
      put: async (key, value, { onlyIf }) => {
        assert.ok(key.startsWith(backupPrefix + "records/upload-"));
        assert.deepEqual(onlyIf, writes ? { etagMatches: String(writes) } : { etagDoesNotMatch: "*" });
        saved = value;
        return { etag: String(++writes) };
      },
    },
  };
  const first = await startArchiveUpload(env, owner, manifest);
  assert.deepEqual(first.missingAssets, []);
  assert.equal(first.backup.processedAssets, MAX_ASSETS);
  assert.equal(pages, Math.ceil(MAX_ASSETS / pageSize));
  assert.equal(leases, pages + 1);
  const completed = await finishArchiveUpload(env, owner, first.id);
  assert.equal(completed.status, "complete");
  assert.deepEqual(await startArchiveUpload(env, owner, manifest), { id: first.id, backup: completed, missingAssets: [] });
  assert.deepEqual(await finishArchiveUpload(env, owner, first.id), completed);
  assert.equal(writes, 2);
});

test("offline import rejects incomplete inventories and lost leases without saving partial progress", async () => {
  const manifest = inventoryManifest(301);
  const present = manifest.assets.slice(1).map(inventoryObject);
  const absent = inventoryObject(manifest.assets[0]);
  const objects = [
    ...present, present[0],
    { ...absent, key: "backups-v2/" + sha256("other") + "/blobs/" + manifest.assets[0].sha256 },
    { ...absent, key: backupPrefix + "blobs/nested/" + manifest.assets[0].sha256 },
  ];
  for (const failure of ["missing cursor", "repeated cursor", "lost lease"]) {
    let pages = 0, writes = 0;
    const env = {
      assertBackupLease: async () => {
        if (pages && failure === "lost lease") throw new Error("lost lease");
      },
      BUCKET: {
        get: async () => null,
        list: async () => {
          assert.ok(++pages <= 2, "a stalled cursor must not loop");
          return { objects, truncated: failure !== "lost lease", cursor: failure === "missing cursor" ? undefined : "same" };
        },
        put: async () => { writes++; return { etag: "unexpected" }; },
      },
    };
    await assert.rejects(startArchiveUpload(env, owner, manifest),
      failure === "lost lease" ? /lost lease/ : { code: "backup_unavailable", status: 503 });
    assert.equal(writes, 0);
  }
});

test("OpenList backup access is scoped and resumable, and its confirmed ZIP restores in isolation", async () => {
  const aliases = JSON.stringify([["百合", "分类"], ["__proto__", "特殊标签"], ["token", "/api/media-assets?v=978654"]]);
  await sql([{ sql: "UPDATE user_state SET tag_aliases_json=? WHERE user_key=?", params: [aliases, owner] }]);
  const path = "/api/backup/openlist";
  const token = "fixture-backup-token-not-for-real-deployments";
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  const clock = Date.parse(today + "T05:00:00+08:00");
  const runner = (query, body, now = Date.now()) => request(path + "?" + query, {
    method: query.startsWith("action=") ? "POST" : "GET",
    headers: { cookie: "", authorization: "Bearer " + token, "x-test-now": String(now), "content-type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  assert.equal((await request(path + "?action=poll", { method: "POST" })).status, 401);
  assert.equal((await request(path, { headers: { authorization: "Bearer fixture-agent" } })).status, 401);
  assert.equal((await request("/api/backup/providers", { headers: { cookie: "", authorization: "Bearer " + token } })).status, 401);
  const status = () => api("/api/backup/providers");
  assert.equal((await status()).body.providers[0].ready, false);

  // The server retries only an explicitly busy lease, not every HTTP 409.
  const lease = backupPrefix + "lock.json";
  await putObject(lease, JSON.stringify({ expiresAt: Date.now() + 120000 }), "application/json");
  try {
    const blocked = await runner("action=poll");
    assert.equal(blocked.status, 409);
    assert.deepEqual(await blocked.json(), { error: "backup_busy" });
  } finally {
    await deleteObject(lease);
  }
  assert.equal((await status()).body.providers[0].ready, false);

  await putObject(sources[0].key, Buffer.concat([images[0], Buffer.alloc(4 * 1024 * 1024, 0x3a)]));
  assert.equal((await api("/__test/cron", { now: clock })).status, 200);
  const poll = async (now) => {
    const response = await runner("action=poll", null, now);
    assert.equal(response.status, 200);
    return (await response.json()).job;
  };
  // Cron uses simulated China dates. Provider readiness uses the actual wall clock.
  const staleJob = await poll(Date.now() - 21 * 60000);
  assert.equal((await status()).body.providers[0].ready, false);
  const job = await poll();
  assert.deepEqual(job, staleJob);
  assert.match(job.id, /^daily-\d{4}-\d{2}-\d{2}$/);
  const view = (await status()).body.providers[0];
  assert.equal(view.configured, true);
  assert.equal(view.ready, true);
  assert.equal(view.lastBackup, null);
  const wrongArchive = await runner("id=another&offset=0");
  assert.equal(wrongArchive.status, 409);
  assert.deepEqual(await wrongArchive.json(), { error: "no_pending_backup" });
  assert.equal((await runner("id=" + job.id + "&offset=-1")).status, 400);
  assert.equal((await runner("action=fail", { id: job.id, stage: "upload" })).status, 200);
  assert.match((await status()).body.providers[0].backupStatus, /未确认/);
  assert.deepEqual(await poll(), job);

  const chunks = [];
  for (let offset = 0; offset < job.size;) {
    const chunk = await runner("id=" + job.id + "&offset=" + offset);
    assert.equal(chunk.status, 200);
    assert.equal(chunk.headers.get("cache-control"), "no-store");
    const bytes = Buffer.from(await chunk.arrayBuffer());
    assert.ok(bytes.length > 0 && bytes.length <= 4 * 1024 * 1024);
    chunks.push(bytes);
    offset += bytes.length;
  }
  assert.ok(chunks.length > 1);
  const bytes = Buffer.concat(chunks);
  const uploaded = new Blob([bytes]);
  assert.equal(uploaded.size, job.size);
  const entries = await inspectBackupZip(uploaded);
  const manifest = JSON.parse(await (await readBackupZipEntry(uploaded, entries[0])).text());
  assert.equal(manifest.data.tables.user_state[0].tag_aliases_json, aliases);
  const hashes = new Set(manifest.assets.map(a => a.sha256));
  assert.ok(hashes.size > 0);
  assert.equal(entries.length, hashes.size + 1);
  for (const image of entries.slice(1)) {
    const hash = sha256(Buffer.from(await (await readBackupZipEntry(uploaded, image)).arrayBuffer()));
    assert.equal(image.name, "assets/" + hash);
    assert.ok(hashes.delete(hash));
  }

  const receipt = { ...job, sha256: sha256(bytes) };
  assert.equal((await runner("action=complete", { ...receipt, size: 1 })).status, 400);
  assert.equal((await status()).body.providers[0].lastBackup, null);
  assert.equal((await runner("action=complete", receipt)).status, 200);
  assert.equal((await runner("action=complete", receipt)).status, 200);
  assert.equal((await runner("id=" + job.id + "&offset=0")).status, 409);
  const completeStatus = (await status()).body.providers[0];
  assert.equal(completeStatus.lastBackup, "月下集-" + job.id.slice(6) + "-" + receipt.sha256.slice(0, 16) + ".zip");
  assert.match(completeStatus.backupStatus, /已保存/);
  assert.ok(!JSON.stringify(completeStatus).includes(token));

  const early = clock + 4 * 86400000;
  assert.equal((await api("/__test/cron", { now: early })).status, 200);
  assert.equal(await poll(), null);
  const due = clock + 5 * 86400000;
  assert.equal((await api("/__test/cron", { now: due })).status, 200);
  const next = await poll();
  assert.ok(next && next.id > job.id);

  const drill = await runBackupRestoreDrill([uploaded]);
  assert.deepEqual(drill.counts, manifest.data.counts);
  assert.equal(drill.verifiedImageReferences, manifest.assets.reduce((count, asset) => count + asset.urls.length, 0));
});

test("ZIP validates and restores aliases verbatim, including labels that resemble a migrated image URL", async () => {
  const aliases = JSON.stringify([["百合", sources[0].url], ["constructor", "构造"], ["token", "/api/avatar?v=298764"]]);
  await sql([{ sql: "UPDATE user_state SET tag_aliases_json=? WHERE user_key=?", params: [aliases, owner] }]);
  const { id } = await createComplete();
  const { manifest } = await download(id);
  assert.equal(manifest.data.tables.user_state[0].tag_aliases_json, aliases);
  const tampered = structuredClone(manifest);
  tampered.data.tables.user_state[0].tag_aliases_json = "[]";
  const invalid = await api("/api/backup/archive", { action: "upload-start", currentPassword, manifest: tampered });
  assert.equal(invalid.status, 400);
  assert.match(invalid.body.error, /校验失败/);
  await sql(["UPDATE user_state SET tag_aliases_json='[]'"]);
  await restore(id);
  const { tables } = (await data()).data;
  assert.equal(tables.user_state[0].tag_aliases_json, aliases);
  assert.notEqual(tables.user_subject_images[0].thumbnail, sources[0].url);
  assert.deepEqual(tables.media_storage_links, manifest.data.tables.media_storage_links);
  assert.equal(tables.user_subjects[0].tags, '["百合"]');
});

test("ZIP with no settings row preserves existing aliases and replays the actual applied count", async () => {
  await sql(["DELETE FROM user_state"]);
  const { id } = await createComplete();
  const aliases = JSON.stringify([["百合", "旧包保留"]]);
  await sql([{ sql: "INSERT INTO user_state(user_key, anime_json, tag_aliases_json, font, updated_at) VALUES (?, '[]', ?, 'round', 1)", params: [owner, aliases] }]);
  const result = await restore(id);
  const { tables, counts } = (await data()).data;
  assert.equal(tables.user_state[0].tag_aliases_json, aliases);
  assert.equal(tables.user_state[0].font, "modern");
  assert.equal(counts.settings, 1);
  assert.deepEqual(result.restored, counts);
  const replay = await api("/api/backup/archive", result.parameters);
  assert.equal(replay.status, 200);
  assert.deepEqual(replay.body.restored, counts);
  const progressKey = backupPrefix + "restores/" + result.preRestoreBackupId + ".json";
  const receipt = await (await request("/__test/object?key=" + encodeURIComponent(progressKey))).json();
  receipt.status = "committing";
  delete receipt.restored;
  await putObject(progressKey, JSON.stringify(receipt), "application/json");
  const recovered = await api("/api/backup/archive", result.parameters);
  assert.equal(recovered.status, 200, JSON.stringify(recovered.body));
  assert.deepEqual(recovered.body.restored, counts);
});

test("uploading the original cover after ZIP import skips the write even without historical receipts", async () => {
  await sql(["DELETE FROM agent_operations", { sql: "INSERT INTO user_subjects (id,user_key,type,title,updated_at) VALUES (30,?,'music','音乐',1)", params: [owner] }]);
  const send = key => api("/__test/cover-upload", { input: [...images[0]], key });
  const first = await send("cover-before-restore");
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const backup = await createComplete();
  const { manifest } = await download(backup.id);
  assert.deepEqual(manifest.coverHashes, [{ image: first.body.image, sourceHash: sha256(images[0]) }]);
  await sql(["DELETE FROM agent_operations"]);
  const uploaded = await api("/api/backup/archive", { action: "upload-start", currentPassword, manifest });
  assert.equal(uploaded.status, 200, JSON.stringify(uploaded.body));
  const id = uploaded.body.backup.id;
  assert.equal((await api("/api/backup/archive", { action: "upload-finish", id, grant: uploaded.body.grant })).status, 200);
  await restore(id);
  const current = (await data()).data.tables.user_subjects.find(row => row.id === 30).image;
  assert.notEqual(current, first.body.image);
  const keys = () => api("/__test/objects?prefix=media-assets/");
  const before = (await keys()).body.keys;
  const again = await send("cover-after-restore");
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.equal(again.body.skipped, true);
  assert.equal(again.body.image, current);
  assert.deepEqual((await keys()).body.keys, before);
});

test("an older manifest can reuse local receipts and resume the same pending safety snapshot", async () => {
  await sql(["DELETE FROM agent_operations", { sql: "INSERT INTO user_subjects (id,user_key,type,title,updated_at) VALUES (30,?,'music','音乐',1)", params: [owner] }]);
  const send = key => api("/__test/cover-upload", { input: [...images[0]], key });
  const first = await send("legacy-cover-original");
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const backup = await createComplete();
  const { manifest } = await download(backup.id);
  delete manifest.coverHashes;
  const uploaded = await api("/api/backup/archive", { action: "upload-start", currentPassword, manifest });
  const id = uploaded.body.backup.id;
  assert.equal((await api("/api/backup/archive", { action: "upload-finish", id, grant: uploaded.body.grant })).status, 200);
  const preview = await api("/api/backup/archive", { action: "preview", currentPassword, id });
  const request = { action: "restore", confirmed: true, expectedFingerprint: preview.body.expectedFingerprint, id };
  const start = await api("/api/backup/archive", { ...request, currentPassword });
  assert.equal(start.body.backup.status, "pending");
  request.preRestoreBackupId = start.body.preRestoreBackupId;
  request.grant = start.body.grant;
  const repeat = await api("/api/backup/archive", request);
  assert.equal(repeat.status, 202, JSON.stringify(repeat.body));
  assert.equal(repeat.body.backup.id, request.preRestoreBackupId);
  assert.equal((await list()).backups.filter(row => row.kind === "before-restore").length, 1);
  await complete(request.preRestoreBackupId);
  let result = await api("/api/backup/archive", request);
  while (result.status === 202 && result.body.needsMore) result = await api("/api/backup/archive", request);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  const again = await send("legacy-cover-after-restore");
  assert.equal(again.body.skipped, true);
  assert.notEqual(again.body.image, first.body.image);
  await sql(["UPDATE user_subjects SET image=NULL WHERE id=30"]);
  const replaced = await send("legacy-cover-replaced");
  assert.equal(replaced.status, 200, JSON.stringify(replaced.body));
  assert.notEqual(replaced.body.skipped, true);
  assert.notEqual(replaced.body.image, again.body.image);
});

test("daily backup and legacy ZIP restore preserve a dynamic catalog cover without expecting an R2 file", async () => {
  const cover = "/api/cover?q=" + encodeURIComponent("星空 & 星 / #2?");
  const now = "2026-12-24T20:05:00.000Z";
  await sql([{ sql: "UPDATE user_subjects SET image=? WHERE id=10", params: [cover] }]);
  const result = await api("/__test/cron", { now });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  const current = await list();
  assert.equal(current.lastError, null);
  assert.equal(current.backups.length, 1);
  assert.equal(current.backups[0].status, "complete");
  const { manifest } = await download(current.backups[0].id);
  assert.equal(manifest.data.tables.user_subjects.find(row => row.id === 10).image, cover);
  assert.equal(manifest.assets.length, sources.length);
  assert.ok(!manifest.assets.some(asset => asset.urls.includes(cover)));

  delete manifest.data.sequences;
  delete manifest.data.tables.user_state[0].tag_aliases_json;
  manifest.dataSha256 = await siteBackupFingerprint(manifest.data);
  const path = "/api/backup/archive";
  const incomplete = structuredClone(manifest);
  incomplete.assets.pop();
  const missing = await api(path, { action: "upload-start", currentPassword, manifest: incomplete });
  assert.equal(missing.status, 400);
  assert.match(missing.body.error, /缺少本站图片/);
  const upload = await api(path, { action: "upload-start", currentPassword, manifest });
  assert.equal(upload.status, 200, JSON.stringify(upload.body));
  const id = upload.body.backup.id;
  assert.equal((await api(path, { action: "upload-finish", id, grant: upload.body.grant })).status, 200);
  await sql(["UPDATE user_subjects SET image=NULL WHERE id=10"]);
  await restore(id);
  assert.equal((await data()).data.tables.user_subjects.find(row => row.id === 10).image, cover);
});

test("the catalog cover exception never accepts unknown endpoints, malformed queries or other image slots", async () => {
  for (const image of ["/api/cover", "/api/cover?q=%20", "/api/cover?q=%ZZ", "/api/cover?q=ok&q=extra",
    "/api/cover?q=ok&private=extra", "/api/cover?q=ok#extra", "/api/cover/other?q=extra", "/api/media-assets?q=extra"]) {
    await sql([{ sql: "UPDATE user_subjects SET image=? WHERE id=10", params: [image] }]);
    const rejected = await api("/api/backup/archives", { action: "create", currentPassword });
    assert.equal(rejected.status, 400, image);
    assert.match(rejected.body.error, /无法识别的站内图片/);
    assert.doesNotMatch(rejected.body.error, /extra/);
  }
  await sql(["UPDATE user_subjects SET image=NULL WHERE id=10", "UPDATE user_subjects SET thumbnail='/api/cover?q=other' WHERE id=20"]);
  const rejected = await api("/api/backup/archives", { action: "create", currentPassword });
  assert.equal(rejected.status, 400);
  assert.match(rejected.body.error, /无法识别的站内图片/);
  assert.equal((await list()).backups.length, 0);
});

test("invalid local thumbnails fail backup without disclosing the URL", async () => {
  await sql([{ sql: "UPDATE user_subjects SET thumbnail=? WHERE id=20", params: ["/api/media-assets?v=bad&private=value"] }]);
  const created = await api("/api/backup/archives", { action: "create", currentPassword });
  assert.ok(created.status >= 400);
  assert.match(created.body.error, /站内图片/);
  assert.doesNotMatch(created.body.error, /private/);
});

test("ZIP restore preserves deleted IDs, including empty tables, without lowering newer sequences", async () => {
  await sql([
    { sql: "INSERT INTO user_subjects(id,user_key,type,title,updated_at) VALUES(12001,?,'anime','已删除',1)", params: [owner] },
    { sql: "INSERT INTO user_devices(id,user_key,name,category,updated_at) VALUES(14001,?,'已删除','audio',1)", params: [owner] },
    "DELETE FROM user_subjects WHERE id=12001", "DELETE FROM user_devices",
  ]);
  const { file, manifest } = await download((await createComplete()).id);
  assert.deepEqual(manifest.data.sequences, {
    user_subjects: 12001, user_subject_images: 210, media_storage_links: 301, user_devices: 14001, anime_airing_schedule: 0,
  });
  const tampered = structuredClone(manifest);
  tampered.data.sequences.user_subjects--;
  const invalid = await api("/api/backup/archive", { action: "upload-start", currentPassword, manifest: tampered });
  assert.equal(invalid.status, 400);
  assert.match(invalid.body.error, /校验失败/);
  // First verify a truly fresh D1/R2, including its post-restore sequence fingerprint.
  assert.deepEqual((await runBackupRestoreDrill([file])).counts, manifest.data.counts);
  const upload = await api("/api/backup/archive", { action: "upload-start", currentPassword, manifest });
  assert.equal(upload.status, 200, JSON.stringify(upload.body));
  const id = upload.body.backup.id;
  assert.equal((await api("/api/backup/archive", { action: "upload-finish", id, grant: upload.body.grant })).status, 200);
  // Reset just these synthetic tables to fresh state to exercise actual inserts.
  await sql([
    "DELETE FROM user_subject_images", "DELETE FROM media_storage_links", "DELETE FROM user_subjects",
    "DELETE FROM sqlite_sequence WHERE name IN ('user_subjects','user_devices')",
  ]);
  await restore(id);
  const [sequences] = await sql(["SELECT name,seq,typeof(seq) AS kind FROM sqlite_sequence WHERE name IN ('user_subjects','user_devices') ORDER BY name"]);
  assert.deepEqual(sequences.results, [{ name: "user_devices", seq: 14001, kind: "integer" }, { name: "user_subjects", seq: 12001, kind: "integer" }]);
  const insert = [
    { sql: "INSERT INTO user_subjects(user_key,type,title,updated_at) VALUES(?,'anime','新条目',1) RETURNING id", params: [owner] },
    { sql: "INSERT INTO user_devices(user_key,name,category,updated_at) VALUES(?,'新藏品','audio',1) RETURNING id", params: [owner] },
  ];
  assert.deepEqual((await sql(insert)).map(result => result.results[0].id), [12002, 14002]);
  await restore(id);
  assert.deepEqual((await sql(insert)).map(result => result.results[0].id), [12003, 14003]);
  const [subject] = (await data()).data.tables.user_subjects;
  assert.deepEqual([subject.note, subject.score, subject.tags], ["原始简介", 9, '["百合"]']);
});

test("legacy non-string backdrops and missing images mentioned in notes warn before restore without changing the file", async () => {
  const { manifest } = await download((await createComplete()).id);
  const path = "/api/backup/archive";
  const upload = manifest => api(path, { action: "upload-start", currentPassword, manifest });
  const note = '   {"nested":["/api/media-assets?v=987654&private=demo"]}';
  delete manifest.data.sequences;
  const original = await data();
  for (const backdropImage of [123, true, {}, [sources[1].url]]) {
    const legacy = structuredClone(manifest);
    legacy.data.tables.user_subjects[0].metadata = JSON.stringify({ backdropImage, overview: "preserved" });
    legacy.dataSha256 = await siteBackupFingerprint(legacy.data);
    const { status, body } = await upload(legacy);
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.warnings.length, 1);
    assert.match(body.warnings[0], /背景图片.*无图/);
  }
  manifest.data.tables.user_subjects[0].note = note;
  manifest.dataSha256 = await siteBackupFingerprint(manifest.data);
  const textOnly = await upload(manifest);
  assert.equal(textOnly.status, 200);
  assert.equal(textOnly.body.warnings.length, 1);
  assert.match(textOnly.body.warnings[0], /备注.*1 个.*保留/);
  assert.doesNotMatch(JSON.stringify(textOnly.body.warnings), /987654|private|demo/);
  const required = structuredClone(manifest);
  required.data.tables.user_subjects[0].image = JSON.parse(note).nested[0];
  required.dataSha256 = await siteBackupFingerprint(required.data);
  assert.match((await upload(required)).body.error, /缺少本站图片/);
  manifest.data.tables.user_subjects[0].metadata = '{"backdropImage":true,"overview":"preserved"}';
  assert.match((await upload(manifest)).body.error, /校验失败/);
  manifest.dataSha256 = await siteBackupFingerprint(manifest.data);
  const { body: { id, grant, warnings } } = await upload(manifest);
  assert.equal(warnings.length, 2);
  assert.equal((await api(path, { action: "upload-finish", id, grant })).status, 200);
  const preview = await api(path, { action: "preview", id, currentPassword });
  assert.deepEqual(preview.body.warnings, warnings);
  assert.equal((await data()).fingerprint, original.fingerprint);
  await restore(id);
  const restored = (await data()).data.tables.user_subjects[0];
  assert.deepEqual(JSON.parse(restored.metadata), { overview: "preserved" });
  assert.equal(restored.note, note);
  assert.deepEqual((await download(id)).manifest, manifest);
});

test("a direct restore cannot skip the mandatory image check or create a safety snapshot first", async () => {
  const { id } = await createComplete();
  const key = backupPrefix + "records/" + id + ".json";
  const record = await (await request("/__test/object?key=" + encodeURIComponent(key))).json();
  record.manifest.assets.pop();
  await putObject(key, JSON.stringify(record), "application/json");
  const expectedFingerprint = (await data()).fingerprint;
  const denied = await api("/api/backup/archive", { action: "restore", confirmed: true, id, currentPassword, expectedFingerprint });
  assert.equal(denied.status, 400);
  assert.match(denied.body.error, /缺少本站图片/);
  assert.equal((await data()).fingerprint, expectedFingerprint);
  assert.equal((await list()).backups.length, 1);
});

test("new archives still reject invalid backdrop data at the source", async () => {
  await sql([`UPDATE user_subjects SET metadata='{"backdropImage":true}' WHERE id=10`]);
  const denied = await api("/api/backup/archives", { action: "create", currentPassword });
  assert.equal(denied.status, 400);
  assert.match(denied.body.error, /背景图片地址格式无效/);
  assert.equal((await list()).backups.length, 0);
});

test("v1 import rejects missing or unrecognized local images before writing and accepts complete legacy packages", async () => {
  const { manifest } = await download((await createComplete()).id);
  delete manifest.data.sequences;
  delete manifest.data.tables.user_state[0].background_transform_json;
  delete manifest.data.tables.user_state[0].tag_aliases_json;
  const existingAliases = JSON.stringify([["百合", "旧包保留"]]);
  await sql([{ sql: "UPDATE user_state SET tag_aliases_json=? WHERE user_key=?", params: [existingAliases, owner] }]);
  manifest.data.tables.user_subjects[0].note = "/api/some-ordinary-note";
  manifest.data.tables.user_subjects[0].metadata = '{"backdropImage":null}';
  manifest.dataSha256 = await siteBackupFingerprint(manifest.data);
  const before = await data();
  const missing = structuredClone(manifest);
  missing.assets.pop();
  const incomplete = await api("/api/backup/archive", { action: "upload-start", currentPassword, manifest: missing });
  assert.equal(incomplete.status, 400);
  assert.match(incomplete.body.error, /缺少本站图片/);
  const missingBackdrop = structuredClone(manifest);
  missingBackdrop.data.tables.user_subjects[0].metadata = '  {"backdropImage":"/api/media-assets?v=09876"}';
  missingBackdrop.dataSha256 = await siteBackupFingerprint(missingBackdrop.data);
  const backdrop = await api("/api/backup/archive", { action: "upload-start", currentPassword, manifest: missingBackdrop });
  assert.equal(backdrop.status, 400);
  assert.match(backdrop.body.error, /缺少本站图片/);
  const unknown = structuredClone(manifest);
  unknown.data.tables.user_subjects[0].image = "/api/media-assets?v=bad&private=value";
  unknown.dataSha256 = await siteBackupFingerprint(unknown.data);
  const rejected = await api("/api/backup/archive", { action: "upload-start", currentPassword, manifest: unknown });
  assert.equal(rejected.status, 400);
  assert.match(rejected.body.error, /无法识别的站内图片/);
  assert.doesNotMatch(rejected.body.error, /private/);
  assert.equal((await data()).fingerprint, before.fingerprint);
  assert.equal((await list()).backups.filter(record => record.kind === "uploaded").length, 0);
  const upload = await api("/api/backup/archive", { action: "upload-start", currentPassword, manifest });
  assert.equal(upload.status, 200, JSON.stringify(upload.body));
  const id = upload.body.backup.id;
  assert.equal((await api("/api/backup/archive", { action: "upload-finish", id, grant: upload.body.grant })).status, 200);
  await sql([
    "DELETE FROM user_subject_images", "DELETE FROM media_storage_links", "DELETE FROM user_subjects",
    "DELETE FROM sqlite_sequence WHERE name='user_subjects'",
  ]);
  await restore(id);
  assert.equal(JSON.parse((await data()).data.tables.user_subjects[0].metadata).backdropImage, null);
  assert.equal((await data()).data.tables.user_state[0].tag_aliases_json, existingAliases);
  const [inserted] = await sql([{ sql: "INSERT INTO user_subjects(user_key,type,title,updated_at) VALUES(?,'anime','新条目',1) RETURNING id", params: [owner] }]);
  assert.equal(inserted.results[0].id, 21);
});

test("a session alone cannot create, advance, configure, queue, upload or preview a backup", async () => {
  const archives = "/api/backup/archives", archive = "/api/backup/archive", providers = "/api/backup/providers";
  const original = await list();
  const config = { action: "configure", enabled: false, retentionDays: 7 };
  assert.equal((await api(archives, { action: "create" })).status, 401);
  assert.equal((await api(archives, config)).status, 401);
  assert.deepEqual(await list(), original);
  assert.equal((await api(providers, {})).status, 401);
  assert.equal((await request(providers, { method: "POST" })).status, 401);
  assert.equal((await api(providers, { currentPassword })).status, 200);
  const { backup: { id }, grant } = (await api(archives, { action: "create", currentPassword })).body;
  assert.ok(grant);
  assert.equal((await api(archives, { action: "continue", id })).status, 401);
  assert.equal((await api(archives, { action: "continue", id: "other", grant })).status, 401);
  assert.equal((await api(archives, { ...config, grant })).status, 401);
  assert.equal((await list()).backups[0].processedAssets, 0);
  await complete(id, grant);
  assert.equal((await api(archive, { action: "preview", id })).status, 401);
  assert.equal((await api(archive, { action: "preview", id, currentPassword })).status, 200);
  const { manifest } = await download(id);
  assert.equal((await api(archive, { action: "upload-start", manifest })).status, 401);
  assert.equal((await list()).backups.length, 1);
  assert.equal((await api(archives, { ...config, currentPassword })).status, 200);
  assert.equal((await list()).settings.enabled, false);
});

async function enableRecovery(t) {
  const codes = Array.from({ length: 10 }, () => randomUUID().slice(0, 10).toUpperCase());
  const hashes = codes.map(sha256);
  await sql([{ sql: "UPDATE admin_account SET two_factor_enabled=1,totp_secret='unavailable',backup_codes=?", params: [JSON.stringify(hashes)] }]);
  t.after(async () => { await sql(["UPDATE admin_account SET two_factor_enabled=0,totp_secret='',backup_codes='[]'"]); });
  const remaining = async count => {
    const [row] = await sql(["SELECT backup_codes FROM admin_account"]);
    assert.deepEqual(JSON.parse(row.results[0].backup_codes), hashes.slice(10 - count));
  };
  return { proof: { currentPassword, totpCode: codes[0] }, remaining };
}

test("invalid restore inputs preserve the code and a full multi-batch preview and restore consumes it once", async t => {
  const { id } = await createComplete();
  const { manifest } = await download(id);
  const { proof, remaining } = await enableRecovery(t);
  const path = "/api/backup/archive";
  const expectedFingerprint = (await data()).fingerprint;
  const apply = { action: "restore", id, confirmed: true, expectedFingerprint };
  const lock = backupPrefix + "lock.json";
  await putObject(lock, JSON.stringify({ expiresAt: Date.now() + 60_000 }), "application/json");
  assert.equal((await api(path, { ...apply, ...proof, currentPassword: "wrong" })).status, 401);
  await deleteObject(lock);
  for (const [params, status] of [
    [{ ...apply, expectedFingerprint: "bad" }, 400],
    [{ ...apply, expectedFingerprint: "0".repeat(64) }, 409],
    [{ ...apply, preRestoreBackupId: id }, 409],
    [{ ...apply, preRestoreBackupId: 1 }, 400],
    [{ action: "preview", id, preRestoreBackupId: "gone-snapshot" }, 404],
    [{ action: "preview", id, currentPassword: "wrong" }, 401],
    [{ action: "upload-start", manifest: { ...manifest, assets: [] } }, 400],
    [{ action: "upload-start", manifest, forRestore: "yes" }, 400],
  ]) {
    const result = await api(path, { ...proof, ...params });
    assert.equal(result.status, status);
    assert.equal(result.body.grant, undefined);
    await remaining(10);
  }
  assert.equal((await list()).backups.length, 1);
  assert.ok(!(await api("/__test/objects")).body.keys.includes(lock));
  await sql(["UPDATE user_subjects SET title='本地临时标题' WHERE id=10"]);
  const restored = await restore(id, proof);
  assert.ok(restored.continuations > 0);
  assert.equal((await data()).data.tables.user_subjects[0].title, "备份作品");
  await remaining(9);
  assert.equal((await api(path, { action: "preview", id, ...proof })).status, 401);
  await remaining(9);
});

// Exercise the activity write on the next request without sleeping or expiring the grant.
async function ageSession() {
  const [update] = await sql([{
    sql: "UPDATE admin_sessions SET last_used_at=? WHERE session_token_hash=?",
    params: [Date.now() - 120_000, sha256(cookie.split("=")[1])],
  }]);
  assert.equal(update.meta.changes, 1);
}

test("an offline ZIP keeps its upload and preview grants across session refreshes with one code", async t => {
  const original = await createComplete();
  const { manifest, parts } = await download(original.id);
  await request("/__test/objects?prefix=" + encodeURIComponent(backupPrefix + "blobs/"), { method: "DELETE" });
  const { proof, remaining } = await enableRecovery(t);
  const path = "/api/backup/archive";
  const start = await api(path, { action: "upload-start", ...proof, manifest, forRestore: true });
  assert.equal(start.status, 200);
  const { id, missingAssets } = start.body;
  let { grant } = start.body;
  assert.equal(start.body.previewGrant, undefined);
  assert.equal(missingAssets.length, 3);
  await remaining(9);
  assert.equal((await api(path, { action: "upload-finish", id, grant })).status, 400);
  for (const hash of missingAssets) {
    await ageSession();
    const image = await request(path + "?id=" + id + "&sha256=" + hash, {
      method: "PUT", headers: { "content-type": "application/octet-stream", "x-backup-grant": grant },
      body: await parts.get("assets/" + hash).arrayBuffer(),
    });
    assert.equal(image.status, 200);
    grant = (await image.json()).grant;
  }
  await ageSession();
  const finished = await api(path, { action: "upload-finish", id, grant });
  assert.equal(finished.status, 200);
  const { previewGrant } = finished.body;
  assert.ok(previewGrant.grant && previewGrant.grant !== grant);
  assert.equal((await api(path, { action: "upload-finish", id, grant: previewGrant.grant })).status, 401);
  assert.equal((await api(path, { action: "preview", id, grant })).status, 401);
  assert.equal((await api(path, { action: "preview", id: original.id, grant: previewGrant.grant })).status, 401);
  const direct = { action: "restore", id, confirmed: true, expectedFingerprint: (await data()).fingerprint };
  assert.equal((await api(path, { ...direct, grant: previewGrant.grant })).status, 401);
  await ageSession();
  await restore(id, { grant: previewGrant.grant });
  await remaining(9);
});

test("a restore grant survives session refresh between image batches without reauthentication", async () => {
  const { id, counts } = await createComplete();
  const path = "/api/backup/archive";
  const { grant, expectedFingerprint } = (await api(path, { action: "preview", id, currentPassword })).body;
  const restore = { action: "restore", id, expectedFingerprint, confirmed: true };
  const start = await api(path, { ...restore, grant });
  assert.equal(start.status, 202);
  const { preRestoreBackupId } = start.body;
  await complete(preRestoreBackupId, start.body.grant, { restoreId: id, expectedFingerprint });
  const first = await api(path, { ...restore, preRestoreBackupId, grant: start.body.grant });
  assert.equal(first.status, 202);
  assert.equal(first.body.needsMore, true);
  await ageSession();
  const last = await api(path, { ...restore, preRestoreBackupId, grant: first.body.grant });
  assert.equal(last.status, 200);
  assert.deepEqual(last.body.restored, counts);
});

test("one preview creates just one safety snapshot even if its first response is lost", async t => {
  const { id } = await createComplete();
  const { proof, remaining } = await enableRecovery(t);
  const path = "/api/backup/archive";
  const { grant, expectedFingerprint } = (await api(path, { action: "preview", id, ...proof })).body;
  const start = { action: "restore", id, confirmed: true, grant, expectedFingerprint };
  const first = await api(path, start);
  assert.equal(first.status, 202);
  const safety = first.body.preRestoreBackupId;
  assert.equal(first.body.backup.status, "pending");
  const retry = await api(path, start);
  assert.equal(retry.status, 202);
  assert.equal(retry.body.preRestoreBackupId, safety);
  await complete(safety, retry.body.grant, { restoreId: id, expectedFingerprint });
  const afterCapture = await api(path, start);
  assert.equal(afterCapture.body.backup.id, safety);
  assert.equal(afterCapture.body.backup.status, "complete");
  assert.equal((await list()).backups.filter(item => item.kind === "before-restore").length, 1);
  assert.equal((await api(path, { ...start, grant: afterCapture.body.grant, preRestoreBackupId: safety })).status, 202);
  await remaining(9);
});

test("a freshly authorized second archive cannot claim a snapshot before restore progress exists", async t => {
  const a = await createComplete();
  const b = await createComplete();
  const path = "/api/backup/archive";
  const { grant, expectedFingerprint } = (await api(path, { action: "preview", id: a.id, currentPassword })).body;
  const first = await api(path, { action: "restore", id: a.id, confirmed: true, grant, expectedFingerprint });
  const preRestoreBackupId = first.body.preRestoreBackupId;
  assert.equal(first.status, 202);
  const { proof, remaining } = await enableRecovery(t);
  const swapped = { id: b.id, preRestoreBackupId, ...proof };
  for (const body of [{ action: "preview" }, { action: "restore", confirmed: true, expectedFingerprint }]) {
    const rejected = await api(path, { ...swapped, ...body });
    assert.equal(rejected.status, 409);
    assert.equal(rejected.body.grant, undefined);
    await remaining(10);
  }
  const valid = await api(path, { ...swapped, action: "preview", id: a.id });
  assert.equal(valid.status, 200);
  assert.equal(valid.body.expectedFingerprint, expectedFingerprint);
  await remaining(9);
});

test("legacy safety snapshots resume only with matching saved progress, with no code spent on an unbound snapshot", async t => {
  const { id } = await createComplete();
  const path = "/api/backup/archive";
  const expectedFingerprint = (await data()).fingerprint;
  const start = { action: "restore", id, confirmed: true, currentPassword, expectedFingerprint };
  const first = await api(path, start);
  assert.equal(first.status, 202);
  const { preRestoreBackupId } = first.body;
  assert.equal((await api(path, start)).body.preRestoreBackupId, preRestoreBackupId);
  await complete(preRestoreBackupId);
  const key = backupPrefix + "records/" + preRestoreBackupId + ".json";
  const snapshot = await (await request("/__test/object?key=" + encodeURIComponent(key))).json();
  assert.equal(snapshot.restoreArchiveId, id);
  assert.ok(!("restoreArchiveId" in (await download(preRestoreBackupId)).manifest));
  delete snapshot.restoreArchiveId;
  await putObject(key, JSON.stringify(snapshot), "application/json");
  const { proof, remaining } = await enableRecovery(t);
  const preview = { action: "preview", id, preRestoreBackupId, ...proof };
  assert.equal((await api(path, preview)).status, 409);
  const progress = { archiveId: id, preRestoreBackupId, fingerprint: expectedFingerprint, processed: 0, urls: {}, status: "preparing" };
  const save = fields => putObject(backupPrefix + "restores/" + preRestoreBackupId + ".json", JSON.stringify({ ...progress, ...fields }), "application/json");
  for (const field of ["archiveId", "preRestoreBackupId", "fingerprint"]) {
    await save({ [field]: "different" });
    assert.equal((await api(path, preview)).status, 409);
  }
  await remaining(10);
  await save({});
  const accepted = await api(path, preview);
  assert.equal(accepted.status, 200);
  const resumed = await api(path, { ...start, currentPassword: undefined, preRestoreBackupId, grant: accepted.body.grant });
  assert.equal(resumed.status, 202);
  assert.equal(resumed.body.needsMore, true);
  assert.equal(resumed.body.preRestoreBackupId, preRestoreBackupId);
  await remaining(9);
});

test("ZIP grants cannot cross sessions, archives, actions, fingerprints or safety snapshots", async () => {
  const path = "/api/backup/archive";
  const { id } = await createComplete();
  const preview = await api(path, { action: "preview", currentPassword, id });
  const restore = { action: "restore", id, confirmed: true, expectedFingerprint: preview.body.expectedFingerprint };
  const authorize = { action: "authorize-download", id };
  assert.notEqual((await request(path + "?id=" + encodeURIComponent(id))).status, 200);
  assert.equal((await api(path, authorize)).status, 401);
  assert.equal((await api(path, restore)).status, 401);
  assert.equal((await list()).backups.length, 1);
  const { grant } = (await api(path, { ...authorize, currentPassword })).body;
  assert.ok(grant);
  assert.equal((await streamArchive(id, "")).status, 401);
  assert.equal((await streamArchive(id, grant, { origin: "https://other.invalid" })).status, 403);
  assert.equal((await streamArchive(id + "-different", grant)).status, 401);
  assert.equal((await streamArchive(id, "1000000000000" + grant.slice(13))).status, 401);
  const other = randomUUID();
  const now = Date.now();
  await sql([{
    sql: "INSERT INTO admin_sessions(session_token_hash,created_at,expires_at,last_used_at) VALUES(?,?,?,?)",
    params: [sha256(other), now, now + 600000, now],
  }]);
  const otherSession = { cookie: "__Host-yuexiaji_session=" + other };
  assert.equal((await request("/api/backup/archives", { headers: otherSession })).status, 200);
  assert.equal((await streamArchive(id, grant, otherSession)).status, 401);
  const start = { ...restore, grant: preview.body.grant };
  assert.ok(start.grant);
  assert.equal((await request(path, {
    method: "POST", body: JSON.stringify(start), headers: { ...otherSession, "content-type": "application/json" },
  })).status, 401);
  assert.equal((await streamArchive(id, start.grant)).status, 401);
  for (const mismatch of [{ id: id + "-other" }, { expectedFingerprint: "0".repeat(64) },
    { preRestoreBackupId: id }, { grant: "1000000000000" + start.grant.slice(13) }]) {
    assert.equal((await api(path, { ...start, ...mismatch })).status, 401);
  }
  assert.equal((await api(path, { ...start, confirmed: false })).status, 400);
  assert.equal((await list()).backups.length, 1);
  assert.equal((await api(path, { ...restore, grant })).status, 401);
  const initial = await api(path, start);
  assert.equal(initial.status, 202);
  const task = { ...restore, grant: initial.body.grant, preRestoreBackupId: initial.body.preRestoreBackupId };
  assert.equal((await api(path, { ...task, grant: start.grant })).status, 401);
  const resumed = await api(path, { action: "preview", id, preRestoreBackupId: task.preRestoreBackupId, currentPassword });
  assert.equal(resumed.status, 200);
  assert.equal((await api(path, { ...start, grant: resumed.body.grant })).status, 401);
  assert.equal((await api(path, { ...task, grant: resumed.body.grant })).status, 202);
  assert.equal((await list()).backups.length, 2);
  assert.equal((await streamArchive(id, task.grant)).status, 401);
  for (const field of ["id", "expectedFingerprint", "preRestoreBackupId"]) {
    assert.equal((await api(path, { ...task, [field]: "different" })).status, 401, field);
  }
  assert.equal((await api(path, { ...task, grant: undefined })).status, 401);
  assert.equal((await api(path, task)).status, 202);
});
