import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import wrangler from "wrangler";
import { assetVersion } from "../app/lib/asset-version.mjs";
import { checkOperations } from "../scripts/operation-schema.mjs";

const { unstable_splitSqlQuery: splitSqlQuery, unstable_dev } = wrangler;
const CALLBACK = "https://chatgpt.com/connector_platform_oauth_redirect";
const MUSE_CALLBACK = "https://agent.meta.ai/api/hatch/oauth/callback";
const FULL_SCOPE = "content:read content:write offline_access";
let worker;
let origin;
let resource;
let adminCookie;
let writable;
let readable;
let deletable;
let rpcId = 0;

// Assertions deliberately avoid logging OAuth credentials, even on failure.
async function fetchLocal(path, init = {}) {
  return worker.fetch(path, { redirect: "manual", ...init });
}
async function jsonRequest(path, body, headers = {}) {
  return fetchLocal(path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
}
async function sql(statements) {
  const response = await jsonRequest("/__test/sql", statements);
  assert.equal(response.status, 200, "fixture SQL executes against local D1");
}
async function query(statement, params = []) {
  const response = await jsonRequest("/__test/query", { statement, params });
  assert.equal(response.status, 200, "fixture query executes against local D1");
  return response.json();
}
function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}
async function register(redirectUri = CALLBACK) {
  const response = await jsonRequest("/api/mcp/oauth/register", {
    client_name: "Isolated MCP test", redirect_uris: [redirectUri], token_endpoint_auth_method: "none",
  });
  assert.equal(response.status, 201, "a permitted MCP client registers");
  const result = await response.json();
  assert.ok(typeof result.client_id === "string" && result.client_id.length > 10, "registration returns a client ID");
  return result.client_id;
}
function oauthParams(values) {
  return new URLSearchParams(Object.entries(values).filter(([, value]) => value !== undefined));
}
function authorizeUrl(clientId, challenge, scope = FULL_SCOPE, extra = {}) {
  const params = oauthParams({
    response_type: "code", client_id: clientId, redirect_uri: CALLBACK,
    code_challenge: challenge, code_challenge_method: "S256", resource,
    scope, state: "fixture-state", ...extra,
  });
  return `/connect/chatgpt?${params}`;
}
async function consentPage(path, cookie = adminCookie) {
  const response = await fetchLocal(path, { headers: cookie ? { cookie } : {} });
  const html = await response.text();
  return { response, html, csrf: html.match(/name="csrf_token"\s+value="([^"]+)"/)?.[1] ?? html.match(/value="([^"]+)"\s+name="csrf_token"/)?.[1] };
}
async function consent(path, csrf, { cookie = adminCookie, decision = "allow", headers = {}, allowDelete = false } = {}) {
  return fetchLocal(path, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", cookie, origin, ...headers },
    body: new URLSearchParams({ decision, ...(csrf ? { csrf_token: csrf } : {}), ...(allowDelete ? { allow_delete: "yes" } : {}) }).toString(),
  });
}
async function issueCode(scope = FULL_SCOPE, clientId) {
  const client = clientId ?? await register();
  const proof = pkce();
  const path = authorizeUrl(client, proof.challenge, scope);
  const page = await consentPage(path);
  assert.equal(page.response.status, 200, "authenticated consent renders");
  assert.ok(page.csrf, "consent includes a session-bound CSRF value");
  const response = await consent(path, page.csrf);
  assert.equal(response.status, 302, "approval redirects to the registered callback");
  const callback = new URL(response.headers.get("location"));
  assert.equal(callback.origin + callback.pathname, CALLBACK);
  assert.equal(callback.searchParams.get("state"), "fixture-state");
  const code = callback.searchParams.get("code");
  assert.ok(typeof code === "string" && code.length > 20, "approval issues a code");
  return { clientId: client, code, verifier: proof.verifier, scope };
}
async function tokenRequest(params) {
  return fetchLocal("/api/mcp/oauth/token", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: oauthParams(params).toString(),
  });
}
async function exchange(flow, overrides = {}) {
  return tokenRequest({
    grant_type: "authorization_code", client_id: flow.clientId, redirect_uri: CALLBACK,
    code: flow.code, code_verifier: flow.verifier, resource, ...overrides,
  });
}
async function connection(scope = FULL_SCOPE) {
  const flow = await issueCode(scope);
  const response = await exchange(flow);
  assert.equal(response.status, 200, "bound authorization code exchanges successfully");
  const credentials = await response.json();
  assert.ok(typeof credentials.access_token === "string" && credentials.access_token.length > 20, "an access token is issued");
  return { ...credentials, clientId: flow.clientId };
}
async function rpc(method, params = {}, credentials = writable, headers = {}) {
  const response = await jsonRequest("/mcp", { jsonrpc: "2.0", id: ++rpcId, method, params }, {
    ...(credentials?.access_token ? { authorization: `Bearer ${credentials.access_token}` } : {}), ...headers,
  });
  const body = await response.json();
  return { response, body };
}
async function call(name, args = {}, credentials = writable) {
  const { response, body } = await rpc("tools/call", { name, arguments: args }, credentials);
  assert.equal(response.status, 200, "tool call uses a JSON-RPC response");
  return body;
}
function successful(body) {
  assert.ok(!body.error, "JSON-RPC call succeeds");
  assert.ok(body.result && !body.result.isError, "content tool succeeds");
  assert.ok(body.result.structuredContent, "content tool includes structured data");
  return body.result.structuredContent;
}
function toolDenied(body) {
  assert.ok(body.error || body.result?.isError, "operation is rejected before writing");
}

test("music cover tool declares native ChatGPT file inputs and restricts writes before downloads", async () => {
  const listed = await rpc("tools/list");
  const tool = listed.body.result.tools.find((entry) => entry.name === "upload_music_cover");
  assert.deepEqual(tool._meta["openai/fileParams"], ["file"]);
  assert.deepEqual(tool.inputSchema.properties.file.required, ["download_url", "file_id"]);
  assert.deepEqual(Object.keys(tool.inputSchema.properties.file.properties).sort(), ["download_url", "file_id", "file_name", "mime_type"]);
  const media = successful(await call("create_media", { type: "music", title: "Cover permissions", idempotencyKey: "cover-permissions-create" })).media;
  const base = { id: media.id, expectedTitle: media.title, idempotencyKey: "cover-permissions", file: { file_id: "file-fixture", download_url: "https://files.oaiusercontent.com/fixture.webp" } };
  const before = await (await fetchLocal("/__test/image-downloads")).json();
  toolDenied(await call("upload_music_cover", base, readable));
  toolDenied(await call("upload_music_cover", { ...base, expectedTitle: "Wrong song" }));
  toolDenied(await call("upload_music_cover", { ...base, id: 9100, expectedTitle: "Private foreign music" }));
  toolDenied(await call("upload_music_cover", { ...base, file: { ...base.file, token: "not-allowed" } }));
  for (const download_url of ["http://127.0.0.1/private", "https://files.oaiusercontent.com.attacker.invalid/image", "https://files.oaiusercontent.com@evil.invalid/image", "https://files.oaiusercontent.com:444/image"]) {
    toolDenied(await call("upload_music_cover", { ...base, file: { ...base.file, download_url } }));
  }
  const after = await (await fetchLocal("/__test/image-downloads")).json();
  assert.equal(after.count, before.count, "rejected requests never download files");
});

test("music cover upload stores a display image, preserves song fields, reads back and replays without downloading again", async () => {
  const media = successful(await call("create_media", { type: "music", title: "Cover roundtrip", musicArtist: "Artist", musicAlbum: "Album", tags: ["keep"], score: 9, metadata: { duration: "03:42", overview: "Keep overview", coverZoom: 25, coverOffsetX: 11.25, coverOffsetY: -6.03 }, idempotencyKey: "cover-roundtrip-create" })).media;
  assert.equal(media.metadata.coverZoom, 25);
  assert.equal(media.metadata.coverOffsetX, 11.25);
  assert.equal(media.metadata.coverOffsetY, -6.03);
  const base = { id: media.id, expectedTitle: media.title, idempotencyKey: "cover-roundtrip", file: { file_id: "file-roundtrip", download_url: "https://files.oaiusercontent.com/fixture.webp?temporary-secret=do-not-log", mime_type: "image/webp", file_name: "cover.webp" } };
  const result = successful(await call("upload_music_cover", base));
  assert.match(result.media.image, /^\/api\/media-assets\?v=\d+$/);
  assert.equal(result.media.musicArtist, "Artist");
  assert.equal(result.media.musicAlbum, "Album");
  assert.deepEqual(result.media.tags, ["keep"]);
  assert.equal(result.media.score, 9);
  assert.equal(result.media.metadata.duration, "03:42");
  assert.equal(result.media.metadata.overview, "Keep overview");
  assert.equal(result.media.metadata.coverZoom, 100);
  assert.equal(result.media.metadata.coverOffsetX, 0);
  assert.equal(result.media.metadata.coverOffsetY, 0);
  const image = await fetchLocal(result.media.image, { headers: { cookie: adminCookie } });
  assert.equal(image.status, 200);
  assert.equal(image.headers.get("content-type"), "image/webp");
  assert.equal((await image.arrayBuffer()).byteLength, 16);
  const before = await (await fetchLocal("/__test/image-downloads")).json();
  const replay = successful(await call("upload_music_cover", { ...base, file: { ...base.file, download_url: "https://files.oaiusercontent.com/expired.webp" } }));
  assert.equal(replay.media.image, result.media.image);
  assert.equal((await (await fetchLocal("/__test/image-downloads")).json()).count, before.count);
  toolDenied(await call("upload_music_cover", { ...base, file: { ...base.file, file_id: "file-different" } }));
  const logs = await query("SELECT response_json FROM agent_operations WHERE resource='music_cover'");
  assert.ok(!JSON.stringify(logs).includes("temporary-secret"), "signed URLs never enter operation logs");
  assert.ok(!JSON.stringify(logs).includes("file-roundtrip"), "file references are fingerprinted");
});

test("failed music cover downloads leave the existing cover untouched", async () => {
  const media = successful(await call("create_media", { type: "music", title: "Cover failure", image: "https://example.com/keep.webp", idempotencyKey: "cover-failure-create" })).media;
  for (const [index, path] of ["oversize.webp", "not-image.html"].entries()) {
    const failed = await call("upload_music_cover", { id: media.id, expectedTitle: media.title, idempotencyKey: `cover-failure-${index}`, file: { file_id: `file-failure-${index}`, download_url: `https://files.oaiusercontent.com/${path}?temporary-secret=never-return` } });
    toolDenied(failed);
    assert.equal(failed.result.structuredContent.error.code, "music_cover_upload_failed");
    assert.equal(failed.result.structuredContent.error.stage, "download");
    assert.equal(failed.result.structuredContent.error.reason, index === 0 ? "image_too_large" : "invalid_image");
    assert.ok(!JSON.stringify(failed).includes("temporary-secret"), "download URLs never enter tool failures");
    const saved = successful(await call("get_media", { id: media.id })).media;
    assert.equal(saved.image, media.image);
  }
});

test("renamed identical music files warn without replacing the cover, resetting crop or creating another object", async () => {
  const media = successful(await call("create_media", { type: "music", title: "Duplicate cover", idempotencyKey: "duplicate-cover-create" })).media;
  const base = { id: media.id, expectedTitle: media.title, idempotencyKey: "duplicate-cover-first", file: { file_id: "file-duplicate-first", download_url: "https://files.oaiusercontent.com/fixture.webp", file_name: "first.webp" } };
  const first = successful(await call("upload_music_cover", base));
  successful(await call("update_media", { id: media.id, expectedRevision: successful(await call("get_media", { id: media.id })).media.revision, metadata: { coverZoom: 500, coverOffsetX: -23.01 }, idempotencyKey: "duplicate-cover-crop" }));
  const objectsBefore = await (await fetchLocal("/__test/assets")).json();
  const transformsBefore = (await (await fetchLocal("/__test/image-downloads")).json()).transforms;
  const repeat = { ...base, idempotencyKey: "duplicate-cover-renamed", file: { ...base.file, file_id: "file-renamed", file_name: "renamed.webp" } };
  const duplicate = successful(await call("upload_music_cover", repeat));
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.skipped, true);
  assert.equal(duplicate.warnings[0].code, "duplicate_file");
  assert.equal(duplicate.warnings[0].existingId, media.id);
  assert.equal(duplicate.media.image, first.media.image);
  assert.equal(duplicate.media.metadata.coverZoom, 500);
  assert.equal(duplicate.media.metadata.coverOffsetX, -23.01);
  assert.deepEqual(await (await fetchLocal("/__test/assets")).json(), objectsBefore);
  assert.equal((await (await fetchLocal("/__test/image-downloads")).json()).transforms, transformsBefore);
  const replay = successful(await call("upload_music_cover", { ...repeat, file: { ...repeat.file, download_url: "https://files.oaiusercontent.com/expired.webp" } }));
  assert.deepEqual(replay.warnings, duplicate.warnings);
  assert.deepEqual(await query(`SELECT COUNT(upload_confirmed_at) AS saved, SUM(upload_display_bytes) AS d, SUM(upload_preview_bytes) AS p
    FROM agent_operations WHERE resource_id=? AND resource='music_cover'`, [media.id]), [{ saved: 1, d: 16, p: 0 }]);
});

function galleryUpload(source, key, galleryId, token, fileName) {
  const form = preparedForm(key, galleryId, source);
  if (fileName) form.set("display", webp(displayBytes), fileName);
  return postGalleryForm(form, token);
}

async function postGalleryForm(form, token = "test-nova-token") {
  const request = new Request("http://localhost/api/agent/gallery/upload", { method: "POST", body: form });
  const response = await fetchLocal("/api/agent/gallery/upload", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": request.headers.get("content-type") }, body: await request.arrayBuffer() });
  const body = await response.json();
  assert.equal(Object.hasOwn(body, "objectKey"), false, "gallery receipts omit objectKey");
  assert.equal(Object.hasOwn(body.asset ?? {}, "objectKey"), false, "gallery receipts omit asset.objectKey");
  return { response, body };
}
const webpBytes = new Uint8Array([0x52,0x49,0x46,0x46,12,0,0,0,0x57,0x45,0x42,0x50,0x56,0x50,0x38,0x20]);

// Real, transparent 8x4 and 4x2 static WebPs (VP8X + ALPH + VP8).
const displayBytes = Buffer.from("UklGRmAAAABXRUJQVlA4WAoAAAAQAAAABwAAAwAAQUxQSAoAAAABB9DMiAhERP8DVlA4IDAAAADwAQCdASoIAAQAAUAiJaACdLoB+AAEyAAA/pcX/yU1/jblq/++BPvAn3gT/bYAAAA=", "base64");
const previewBytes = Buffer.from("UklGRl4AAABXRUJQVlA4WAoAAAAQAAAAAwAAAQAAQUxQSAkAAAAAmZmZmZmZmZkAVlA4IC4AAADwAQCdASoEAAIAAgAwJaACdLoB+AAFQIAA/m8f9T6rnr9/9nd+nd+nd/e+AAAA", "base64");
const webp = bytes => new Blob([bytes], { type: "image/webp" });
const transformCount = async () => (await (await fetchLocal("/__test/image-downloads")).json()).transforms;
const assetList = async () => (await fetchLocal("/__test/assets")).json();
const readAsset = async path => Buffer.from(await (await fetchLocal(path, { headers: { cookie: adminCookie } })).arrayBuffer());

// Use the local URL's version verbatim, including backup IDs, browser UUIDs and leading zeros.
function fixtureGalleryKey(thumbnailUrl) {
  assert.match(thumbnailUrl, /^\/api\/media-assets\?/);
  const version = assetVersion(new URL(thumbnailUrl, origin).searchParams.get("v"));
  assert.ok(version);
  return `media-assets/${createHash("sha256").update("mcp-test-owner").digest("hex")}/gallery/${version}`;
}

function preparedForm(key, galleryId, source = "prepared source") {
  const form = new FormData();
  form.set("idempotencyKey", key);
  if (galleryId) form.set("galleryId", String(galleryId));
  form.set("uploadMode", "prepared-v1");
  form.set("sourceSha256", createHash("sha256").update(source).digest("hex"));
  form.set("display", webp(displayBytes), "display.webp");
  form.set("wallPreview", webp(previewBytes), "preview.webp");
  return form;
}

test("Nova and Hikari attach prepared files with no Images service and share a single gallery entry", async () => {
  const before = await transformCount();
  const gallery = successful(await call("create_media", {
    type: "visual", title: "Client-side WebP pair", idempotencyKey: "no-binding-pair",
  })).media;
  const send = (agent, form) => postGalleryForm(form, "test-" + agent + "-token");
  const form = preparedForm("nova-pair", gallery.id, "shared archived original");
  form.set("sourceSha256", form.get("sourceSha256").toUpperCase());
  const first = await send("nova", form);
  assert.equal(first.response.status, 201);
  assert.equal(first.body.imageHash, form.get("sourceSha256").toLowerCase());
  const second = await send("hikari", preparedForm("hikari-pair", gallery.id, "shared archived original"));
  assert.equal(second.response.status, 200);
  assert.equal(second.body.skipped, true);
  assert.equal(second.body.uploadMode, "prepared-v1");
  assert.equal(second.body.images.length, 1);
  assert.equal(second.body.thumbnailUrl, first.body.thumbnailUrl);
  assert.deepEqual(await readAsset(second.body.thumbnailUrl + "&preview=wall"), previewBytes);
  const replay = await send("nova", form);
  assert.equal(replay.response.headers.get("x-idempotent-replay"), "true");
  assert.deepEqual(replay.body, first.body);
  form.set("sourceSha256", "b".repeat(64));
  assert.equal((await send("nova", form)).body.code, "idempotency_conflict");
  assert.equal(await transformCount(), before);
});

test("ambiguous form fields, damaged static frames and animation never reach a write or Images", async () => {
  const keys = await assetList();
  const calls = await transformCount();
  const key = "ambiguous-gallery-form";
  const send = form => postGalleryForm(form, "test-hikari-token");
  for (const name of ["uploadMode", "sourceSha256", "display", "wallPreview", "idempotencyKey"]) {
    const form = preparedForm(key);
    form.append(name, form.get(name));
    assert.equal((await send(form)).response.status, 400, name);
  }
  for (const id of ["", "-1", "0", "1.2", "1e3", "9007199254740992"]) {
    const form = preparedForm(key);
    form.set("galleryId", id);
    assert.equal((await send(form)).response.status, 400, id);
  }
  const mixed = preparedForm(key);
  mixed.delete("uploadMode");
  mixed.set("image", webp(displayBytes));
  assert.equal((await send(mixed)).response.status, 400);
  const badId = preparedForm(key, 1);
  badId.set("id", "2");
  assert.equal((await send(badId)).response.status, 400);
  for (const mutate of [
    bytes => { bytes[20] |= 2; }, // VP8X animation flag
    bytes => { bytes[24]++; }, // conflicting canvas and frame
    bytes => { bytes[4]--; }, // inconsistent RIFF size
    bytes => { bytes.write("ANMF", 30); },
    bytes => { bytes.writeUInt32LE(0xffffffff, 34); },
    bytes => { bytes[bytes.indexOf("VP8 ") + 8] |= 1; }, // inter frame
  ]) {
    const bytes = Buffer.from(displayBytes);
    mutate(bytes);
    const form = preparedForm(key);
    form.set("display", webp(bytes));
    assert.equal((await send(form)).response.status, 422);
  }
  assert.deepEqual(await query("SELECT id FROM agent_operations WHERE idempotency_key=?", [key]), []);
  assert.deepEqual(await assetList(), keys);
  assert.equal(await transformCount(), calls);
});

test("interrupted prepared pair removes its preview and preserves unrelated R2 keys", async () => {
  const keys = await assetList();
  const result = await fetchLocal("/__test/failed-pair", { method: "POST" });
  assert.equal((await result.json()).interrupted, true);
  assert.deepEqual(await assetList(), keys);
});

test("original-only uploads are rejected before reserving a key or writing assets", async () => {
  const keys = await assetList();
  const calls = await transformCount();
  const key = "retired-original";
  const form = new FormData();
  form.set("image", webp(displayBytes), "original.webp");
  form.set("idempotencyKey", key);
  for (const mode of [undefined, "legacy", "prepared-v1"]) {
    if (mode) form.set("uploadMode", mode);
    const result = await postGalleryForm(form);
    assert.equal(result.response.status, 400);
    assert.match(result.body.error, /prepared-v1/);
  }
  assert.deepEqual(await query("SELECT id FROM agent_operations WHERE idempotency_key=?", [key]), []);
  assert.deepEqual(await assetList(), keys);
  assert.equal(await transformCount(), calls);
  assert.equal((await postGalleryForm(preparedForm(key, null, "corrected"))).response.status, 201);
});

test("prepared gallery stores both WebPs verbatim and binds replay to both files without Images", async () => {
  const count = await transformCount();
  const form = preparedForm("prepared-standalone");
  const first = await postGalleryForm(form);
  assert.equal(first.response.status, 201);
  assert.equal(first.body.uploadMode, "prepared-v1");
  assert.ok(Number.isSafeInteger(first.body.assetId) && first.body.assetId > 0);
  assert.equal(first.body.asset.assetId, first.body.assetId);
  assert.equal(first.body.asset.thumbnailUrl, first.body.thumbnailUrl);
  assert.equal(first.body.imageHash, form.get("sourceSha256"));
  assert.deepEqual(await readAsset(first.body.thumbnailUrl), displayBytes);
  assert.deepEqual(await readAsset(first.body.thumbnailUrl + "&preview=wall"), previewBytes);
  const replay = await postGalleryForm(form);
  assert.equal(replay.response.headers.get("x-idempotent-replay"), "true");
  assert.deepEqual(replay.body, first.body);
  for (const [name, encoded] of [["display", "UklGRh4AAABXRUJQVlA4TBEAAAAvB8AAAAdQ1UZ0t/+BiOh/AAA="], ["wallPreview", "UklGRh4AAABXRUJQVlA4TBEAAAAvA0AAAAdQ1UZ0t/+BiOh/AAA="]]) {
    const changed = preparedForm("prepared-standalone");
    changed.set(name, webp(Buffer.from(encoded, "base64")));
    assert.equal((await postGalleryForm(changed)).body.code, "idempotency_conflict");
  }
  assert.equal(await transformCount(), count);
});

test("gallery replays hide only the two legacy R2 fields and leave hashed and pre-hash receipts intact", async () => {
  const form = preparedForm("legacy-gallery-receipt", null, "archived gallery upload");
  const first = await postGalleryForm(form);
  assert.equal(first.response.status, 201);
  const readAudit = () => query("SELECT * FROM agent_operations WHERE user_key=? AND agent='nova' AND idempotency_key=?",
    ["mcp-test-owner", form.get("idempotencyKey")]);
  const [original] = await readAudit();
  assert.deepEqual(JSON.parse(original.response_json), first.body);
  assert.ok(original.request_hash);
  const expected = {
    ...first.body,
    metadata: { objectKey: "user-supplied metadata" },
    asset: { ...first.body.asset, archive: { objectKey: "originals/keep.png" } },
  };
  const objectKey = fixtureGalleryKey(first.body.thumbnailUrl);
  const stored = JSON.stringify({ ...expected, objectKey, asset: { ...expected.asset, objectKey } });
  const keys = await assetList();
  for (const hash of [original.request_hash, null]) {
    await query("UPDATE agent_operations SET response_json=?, request_hash=? WHERE id=?", [stored, hash, original.id]);
    const before = await readAudit();
    assert.equal(before[0].request_hash, hash);
    assert.equal(before[0].response_json, stored);
    const replay = await postGalleryForm(form);
    assert.equal(replay.response.status, 201);
    assert.equal(replay.response.headers.get("x-idempotent-replay"), "true");
    assert.equal(replay.response.headers.get("cache-control"), "no-store");
    assert.deepEqual(replay.body, expected);
    assert.deepEqual(await readAudit(), before);
    assert.deepEqual(await assetList(), keys);
  }
});

test("a damaged historical gallery receipt cannot leak raw storage details or trigger another upload", async () => {
  const form = preparedForm("damaged-gallery-receipt");
  const damaged = '{"objectKey":"media-assets/private/gallery/123",';
  await query(`INSERT INTO agent_operations (user_key,agent,idempotency_key,resource,action,status_code,response_json,created_at)
    VALUES ('mcp-test-owner','nova',?,'gallery_asset','upload',201,?,1)`, [form.get("idempotencyKey"), damaged]);
  const keys = await assetList();
  const { response, body } = await postGalleryForm(form);
  assert.equal(response.status, 409);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(body.code, "invalid_upload_receipt");
  assert.equal(body.retryable, false);
  assert.doesNotMatch(JSON.stringify(body), /objectKey|media-assets\/private/);
  assert.deepEqual(await query("SELECT response_json FROM agent_operations WHERE idempotency_key=?", [form.get("idempotencyKey")]),
    [{ response_json: damaged }]);
  assert.deepEqual(await assetList(), keys);
});

test("same-gallery external duplicates keep their URL and can become the cover without storage writes", async () => {
  const external = "https://cdn.example.org/api/media-assets?v=123";
  const imageHash = createHash("sha256").update(displayBytes).digest("hex");
  const created = await jsonRequest("/api/agent/media", {
    type: "visual", title: "External images", idempotencyKey: "external-gallery",
    images: ["https://cdn.example.org/cover.webp", { thumbnail: external, imageHash, mime: "image/png" }],
  }, { authorization: "Bearer test-nova-token" });
  assert.equal(created.status, 201);
  const { subject } = await created.json();
  const existing = subject.images[1];
  const keys = await assetList();
  const calls = await transformCount();

  const duplicate = await galleryUpload(displayBytes, "external-duplicate", subject.id);
  assert.equal(duplicate.response.status, 200, JSON.stringify(duplicate.body));
  assert.equal(duplicate.body.galleryImage.isCover, false);
  const form = preparedForm("external-cover", subject.id, displayBytes);
  form.set("isCover", "true");
  const promoted = await postGalleryForm(form);
  assert.equal(promoted.response.status, 200, JSON.stringify(promoted.body));
  for (const { body } of [duplicate, promoted]) {
    assert.equal(body.duplicate, true);
    assert.equal(body.skipped, true);
    assert.equal(body.warnings[0].existingImageId, existing.id);
    assert.equal(body.thumbnailUrl, external);
    assert.equal(body.galleryImage.id, existing.id);
    assert.equal(body.assetId, null);
    assert.equal(body.asset.assetId, null);
    assert.equal(body.asset.thumbnailUrl, external);
    assert.equal(body.asset.contentType, "image/png");
  }
  assert.deepEqual(promoted.body.images.map(image => image.isCover), [false, true]);
  assert.deepEqual(await query("SELECT thumbnail FROM user_subjects WHERE id=?", [subject.id]), [{ thumbnail: external }]);
  const replay = await postGalleryForm(form);
  assert.equal(replay.response.headers.get("x-idempotent-replay"), "true");
  assert.deepEqual(replay.body, promoted.body);
  assert.deepEqual(await assetList(), keys);
  assert.equal(await transformCount(), calls);
});

for (const [kind, version] of [
  ["backup", `backup-${createHash("sha256").update(displayBytes).digest("hex")}-0123456789abcdef`],
  ["browser", "6713e8ad-548a-4d61-a55d-5be702ad9fd1"],
]) {
  test(`a ${kind} gallery image is repaired and reused at its original URL without a numeric asset ID`, async () => {
    const source = `${kind} original`;
    const imageHash = createHash("sha256").update(source).digest("hex");
    const thumbnail = `/api/media-assets?v=${version}`;
    const created = await jsonRequest("/api/agent/media", {
      type: "visual", title: `${kind} gallery`, idempotencyKey: `create-${kind}-gallery`,
      images: [{ thumbnail, imageHash, mime: "image/webp" }],
    }, { authorization: "Bearer test-nova-token" });
    assert.equal(created.status, 201);
    const { subject } = await created.json();
    const key = fixtureGalleryKey(thumbnail);
    const before = await assetList();
    assert.ok(!before.includes(key) && !before.includes(key + ".wall-v1.webp"));
    const repair = await galleryUpload(source, `repair-${kind}-image`, subject.id);
    assert.equal(repair.response.status, 201);
    assert.equal(repair.body.restored, true);
    assert.equal(repair.body.skipped, false);
    const repairedKeys = await assetList();
    assert.deepEqual(repairedKeys, [...before, key, key + ".wall-v1.webp"].sort());
    const reuse = await galleryUpload(source, `reuse-${kind}-image`, subject.id);
    assert.equal(reuse.response.status, 200);
    assert.equal(reuse.body.skipped, true);
    for (const { body } of [repair, reuse]) {
      assert.equal(body.duplicate, true);
      assert.equal(body.warnings[0].code, "duplicate_file");
      assert.equal(body.assetId, null);
      assert.equal(body.asset.assetId, null);
      assert.equal(body.thumbnailUrl, thumbnail);
      assert.equal(body.asset.thumbnailUrl, thumbnail);
      assert.equal(body.galleryImage.id, subject.images[0].id);
      assert.equal(body.galleryImage.subjectId, subject.id);
      assert.equal(body.galleryImage.imageHash, imageHash);
      assert.equal(body.galleryImage.thumbnail, thumbnail);
      assert.deepEqual(body.images, [body.galleryImage]);
    }
    assert.deepEqual(await assetList(), repairedKeys);
    assert.deepEqual(await readAsset(thumbnail), displayBytes);
    assert.deepEqual(await readAsset(thumbnail + "&preview=wall"), previewBytes);
    assert.deepEqual(await query(`SELECT COUNT(upload_confirmed_at) AS saved FROM agent_operations
      WHERE resource_id=? AND resource='gallery_asset'`, [subject.id]), [{ saved: 0 }]);
  });
}

test("an invalid local asset URL cannot be reused as an external duplicate", async () => {
  const form = preparedForm("invalid-local-upload", null, "invalid local asset");
  const created = await jsonRequest("/api/agent/media", {
    type: "visual", title: "Invalid local asset", idempotencyKey: "invalid-local-gallery",
    images: [{ thumbnail: "/api/media-assets?v=0", imageHash: form.get("sourceSha256") }],
  }, { authorization: "Bearer test-nova-token" });
  assert.equal(created.status, 201);
  form.set("galleryId", String((await created.json()).subject.id));
  const result = await postGalleryForm(form);
  assert.equal(result.response.status, 409);
  assert.equal(result.body.error, "无法确认已有图片的存储位置");
});

test("prepared attachments fall back to display, repair missing assets and deduplicate across Agents", async () => {
  const gallery = successful(await call("create_media", { type: "visual", title: "Prepared images", idempotencyKey: "prepared-create" })).media;
  const original = new Uint8Array([...webpBytes, 87]);
  const count = await transformCount();
  const upload = key => postGalleryForm(preparedForm(key, gallery.id, original));
  const first = await upload("prepared-first");
  assert.equal(first.response.status, 201);
  assert.equal(first.body.galleryImage.width, 8);
  assert.equal(first.body.galleryImage.height, 4);
  const { thumbnailUrl } = first.body;
  const objectKey = fixtureGalleryKey(thumbnailUrl);
  const keys = await assetList();
  await jsonRequest("/__test/delete-asset", { key: objectKey + ".wall-v1.webp" });
  const fallback = await fetchLocal("/__test/wall?key=" + encodeURIComponent(objectKey));
  assert.match(fallback.headers.get("cache-control"), /no-store/);
  assert.deepEqual(Buffer.from(await fallback.arrayBuffer()), displayBytes);
  assert.deepEqual(await readAsset(thumbnailUrl + "&preview=wall"), displayBytes);
  assert.ok(!(await assetList()).includes(objectKey + ".wall-v1.webp"));
  const duplicate = await upload("prepared-preview-repair");
  assert.equal(duplicate.response.status, 200);
  assert.equal(duplicate.body.skipped, true);
  assert.deepEqual(await readAsset(thumbnailUrl + "&preview=wall"), previewBytes);
  await jsonRequest("/__test/delete-asset", { key: objectKey });
  const repaired = await upload("prepared-display-repair");
  assert.equal(repaired.body.restored, true);
  assert.equal(repaired.body.thumbnailUrl, thumbnailUrl);
  assert.equal(repaired.body.images.length, 1);
  assert.deepEqual(await readAsset(thumbnailUrl), displayBytes);
  assert.deepEqual(await assetList(), keys);
  const repeat = await galleryUpload(original, "repeat-after-repair", gallery.id, "test-hikari-token");
  assert.equal(repeat.body.skipped, true);
  assert.equal(repeat.body.thumbnailUrl, thumbnailUrl);
  assert.equal(await transformCount(), count);
  assert.deepEqual(await query(`SELECT COUNT(upload_confirmed_at) AS saved, SUM(upload_display_bytes) AS d, SUM(upload_preview_bytes) AS p
    FROM agent_operations WHERE resource_id=? AND resource='gallery_asset'`, [gallery.id]),
    [{ saved: 1, d: displayBytes.length, p: previewBytes.length }]);
});

test("invalid prepared uploads never fall back to Images or write files", async () => {
  const keys = await assetList();
  const count = await transformCount();
  const invalid = [
    ["uploadMode", null, 400], ["uploadMode", "unknown", 400], ["image", webp(displayBytes), 400],
    ["display", null, 400], ["sourceSha256", "invalid", 400], ["wallPreview", null, 400],
    ["wallPreview", new Blob([previewBytes], { type: "image/png" }), 415],
    ["display", webp(webpBytes), 422], ["wallPreview", webp(previewBytes.subarray(0, 31)), 422],
    ["display", webp(Buffer.from("UklGRiQAAABXRUJQVlA4TBcAAAAvQAYAAAdQ1UZ0t/8BICH8P69G9D89AAA=", "base64")), 422],
    ["wallPreview", webp(Buffer.from("UklGRh4AAABXRUJQVlA4TBEAAAAvA8AAAAdQ1UZ0t/+BiOh/AAA=", "base64")), 422],
    ["display", webp(Buffer.alloc(5 * 1024 * 1024 + 1)), 413], ["wallPreview", webp(Buffer.alloc(1024 * 1024 + 1)), 413],
  ];
  for (const [name, value, status] of invalid) {
    const form = preparedForm("prepared-rejected");
    if (value === null) form.delete(name);
    else form.set(name, value);
    assert.equal((await postGalleryForm(form)).response.status, status, name);
  }
  assert.equal((await postGalleryForm(preparedForm("prepared-rejected"), "invalid")).response.status, 401);
  assert.deepEqual(await assetList(), keys);
  assert.equal(await transformCount(), count);
});

test("Nova, Hikari, Codex and ChatGPT share exact-file warnings while separate records keep independent assets", async () => {
  const gallery = successful(await call("create_media", { type: "visual", title: "Agent duplicate gallery", idempotencyKey: "duplicate-gallery-create" })).media;
  const bytes = new Uint8Array([...webpBytes, 1]);
  const first = await galleryUpload(bytes, "gallery-original", gallery.id);
  assert.equal(first.response.status, 201);
  assert.equal(first.body.duplicate, undefined);
  const transformsBefore = (await (await fetchLocal("/__test/image-downloads")).json()).transforms;
  const assetsBefore = await (await fetchLocal("/__test/assets")).json();
  assert.ok(assetsBefore.includes(fixtureGalleryKey(first.body.thumbnailUrl) + ".wall-v1.webp"));
  for (const agent of ["hikari", "codex"]) {
    const duplicate = await galleryUpload(bytes, `gallery-repeat-${agent}`, gallery.id, `test-${agent}-token`, "renamed.webp");
    assert.equal(duplicate.response.status, 200);
    assert.equal(duplicate.body.duplicate, true);
    assert.equal(duplicate.body.skipped, true);
    assert.equal(duplicate.body.warnings[0].existingId, gallery.id);
    assert.equal(duplicate.body.thumbnailUrl, first.body.thumbnailUrl);
    assert.equal(duplicate.body.images.length, 1);
    const replay = await galleryUpload(bytes, `gallery-repeat-${agent}`, gallery.id, `test-${agent}-token`);
    assert.equal(replay.response.headers.get("x-idempotent-replay"), "true");
    assert.deepEqual(replay.body.warnings, duplicate.body.warnings);
  }
  assert.equal((await (await fetchLocal("/__test/image-downloads")).json()).transforms, transformsBefore);
  assert.deepEqual(await (await fetchLocal("/__test/assets")).json(), assetsBefore);
  const music = successful(await call("create_media", { type: "music", title: "Shared album cover", idempotencyKey: "shared-cover-create" })).media;
  const cover = successful(await call("upload_music_cover", { id: music.id, expectedTitle: music.title, idempotencyKey: "shared-cover-upload", file: { file_id: "shared-cover", download_url: "https://files.oaiusercontent.com/different.webp?secret=never-echo" } }));
  assert.equal(cover.duplicate, true);
  assert.equal(cover.skipped, false);
  assert.equal(cover.warnings[0].existingId, gallery.id);
  assert.notEqual(cover.media.image, first.body.thumbnailUrl);
  assert.ok(!JSON.stringify(cover.warnings).includes("secret"));
  const otherGallery = successful(await call("create_media", { type: "visual", title: "Other gallery", idempotencyKey: "other-gallery-create" })).media;
  const other = await galleryUpload(bytes, "other-gallery-upload", otherGallery.id);
  assert.equal(other.response.status, 201);
  // The 17-byte original produced a 16-byte cover. Count only persisted bytes.
  assert.deepEqual(await query(`SELECT agent, upload_display_bytes, upload_preview_bytes FROM agent_operations
    WHERE resource_id=? AND resource='music_cover' AND upload_confirmed_at IS NOT NULL`, [music.id]),
    [{ agent: "chatgpt", upload_display_bytes: 16, upload_preview_bytes: 0 }]);
  assert.deepEqual(await query(`SELECT COUNT(upload_confirmed_at) AS saved FROM agent_operations
    WHERE resource='gallery_asset' AND resource_id IN (?,?)`, [gallery.id, otherGallery.id]), [{ saved: 2 }]);
  assert.equal(other.body.duplicate, true);
  assert.equal(other.body.skipped, false);
  assert.notEqual(other.body.thumbnailUrl, first.body.thumbnailUrl);
  // Deleting the original gallery must not remove another record's cover.
  const deleted = await fetchLocal(`/api/agent/media?id=${gallery.id}`, { method: "DELETE", headers: { authorization: "Bearer test-nova-token", "idempotency-key": "delete-duplicate-gallery" } });
  assert.equal(deleted.status, 200);
  assert.equal((await fetchLocal(cover.media.image, { headers: { cookie: adminCookie } })).status, 200);
  assert.equal((await fetchLocal(other.body.thumbnailUrl, { headers: { cookie: adminCookie } })).status, 200);
});

test("standalone uploads warn across agents, ignore deleted objects and do not match filenames alone", async () => {
  const bytes = new Uint8Array([...webpBytes, 3]);
  const first = await galleryUpload(bytes, "standalone-first", null);
  assert.equal(first.response.status, 201);
  const firstKey = fixtureGalleryKey(first.body.thumbnailUrl);
  assert.ok((await assetList()).includes(firstKey + ".wall-v1.webp"));
  assert.equal(first.body.duplicate, undefined);
  const different = await galleryUpload(new Uint8Array([...webpBytes, 4]), "standalone-different", null);
  assert.equal(different.body.duplicate, undefined);
  const second = await galleryUpload(bytes, "standalone-second", null, "test-codex-token", "renamed.webp");
  assert.equal(second.body.duplicate, true);
  assert.equal(second.body.skipped, false);
  assert.equal(second.body.warnings[0].existingAssetId, first.body.assetId);
  assert.notEqual(first.body.thumbnailUrl, second.body.thumbnailUrl);
  await jsonRequest("/__test/delete-asset", { key: firstKey });
  await jsonRequest("/__test/delete-asset", { key: fixtureGalleryKey(second.body.thumbnailUrl) });
  const afterDeletion = await galleryUpload(bytes, "standalone-after-delete", null);
  assert.equal(afterDeletion.body.duplicate, undefined);
});

test("duplicate lookup ignores foreign owners, malformed receipts and failed uploads", async () => {
  const bytes = new Uint8Array([...webpBytes, 5]);
  const imageHash = createHash("sha256").update(bytes).digest("hex");
  const available = await galleryUpload(new Uint8Array([...webpBytes, 6]), "isolation-source", null);
  await sql([
    `INSERT INTO agent_operations (user_key,agent,idempotency_key,resource,action,status_code,response_json,created_at) VALUES ('mcp-test-owner','nova','bad-json','gallery_asset','upload',201,'{truncated',1)`,
    `INSERT INTO agent_operations (user_key,agent,idempotency_key,resource,action,status_code,response_json,created_at) VALUES ('other-owner','nova','foreign-upload','gallery_asset','upload',201,'{"imageHash":"${imageHash}","thumbnailUrl":"${available.body.thumbnailUrl}"}',1)`,
    `INSERT INTO agent_operations (user_key,agent,idempotency_key,resource,action,status_code,response_json,created_at) VALUES ('mcp-test-owner','nova','failed-upload','gallery_asset','upload',500,'{"imageHash":"${imageHash}","thumbnailUrl":"${available.body.thumbnailUrl}"}',1)`,
    `INSERT INTO user_subjects (id,user_key,type,title,updated_at) VALUES (990001,'other-owner','visual','Foreign private gallery',1)`,
    `INSERT INTO user_subject_images (user_key,subject_id,thumbnail,image_hash,created_at,updated_at) VALUES ('other-owner',990001,'${available.body.thumbnailUrl}','${imageHash}',1,1)`,
  ]);
  const result = await galleryUpload(bytes, "private-isolation", null);
  assert.equal(result.response.status, 201);
  assert.equal(result.body.duplicate, undefined);
});

test("a missing gallery object is repaired instead of returning a duplicate with a broken URL", async () => {
  const gallery = successful(await call("create_media", { type: "visual", title: "Missing image", idempotencyKey: "missing-gallery-create" })).media;
  const bytes = new Uint8Array([...webpBytes, 7]);
  const first = await galleryUpload(bytes, "missing-gallery-first", gallery.id);
  const originalAssets = await assetList();
  const key = fixtureGalleryKey(first.body.thumbnailUrl);
  assert.ok(originalAssets.includes(key + ".wall-v1.webp"));
  await jsonRequest("/__test/delete-asset", { key: key + ".wall-v1.webp" });
  await jsonRequest("/__test/delete-asset", { key });
  assert.equal((await fetchLocal(first.body.thumbnailUrl, { headers: { cookie: adminCookie } })).status, 404);
  const repaired = await galleryUpload(bytes, "missing-gallery-repair", gallery.id);
  assert.equal(repaired.body.duplicate, true);
  assert.equal(repaired.body.skipped, false);
  assert.equal(repaired.body.restored, true);
  assert.equal(repaired.body.thumbnailUrl, first.body.thumbnailUrl);
  assert.equal(repaired.body.images.length, 1);
  assert.deepEqual(await (await fetchLocal("/__test/assets")).json(), originalAssets);
  assert.equal((await fetchLocal(first.body.thumbnailUrl, { headers: { cookie: adminCookie } })).status, 200);
});

test("old music upload receipts cannot cause a replacement cover to be skipped", async () => {
  const media = successful(await call("create_media", { type: "music", title: "Cover changes", idempotencyKey: "cover-change-create" })).media;
  const base = { id: media.id, expectedTitle: media.title, file: { file_id: "cover-change-file", download_url: "https://files.oaiusercontent.com/fixture.webp" } };
  const first = successful(await call("upload_music_cover", { ...base, idempotencyKey: "cover-change-first" }));
  const second = successful(await call("upload_music_cover", { ...base, idempotencyKey: "cover-change-second", file: { file_id: "cover-change-other", download_url: "https://files.oaiusercontent.com/different.webp" } }));
  assert.notEqual(second.media.image, first.media.image);
  const again = successful(await call("upload_music_cover", { ...base, idempotencyKey: "cover-change-third" }));
  assert.notEqual(again.skipped, true);
  assert.notEqual(again.media.image, first.media.image);
  assert.notEqual(again.media.image, second.media.image);
  assert.equal(again.imageHash, first.imageHash);
});
test("temporary cover download failure retries the same operation without duplicating or leaking file URLs", async () => {
  const media = successful(await call("create_media", { type: "music", title: "Recover cover", idempotencyKey: "recover-cover-create" })).media;
  const base = { id: media.id, expectedTitle: media.title, idempotencyKey: "recover-cover", file: { file_id: "file-recover", download_url: "https://files.oaiusercontent.com/unavailable.webp" } };
  const failed = await call("upload_music_cover", base);
  toolDenied(failed);
  assert.equal(failed.result.structuredContent.error.retryable, true);
  const [before] = await query("SELECT id FROM agent_operations WHERE resource='music_cover' AND resource_id=? AND agent='chatgpt'", [media.id]);
  await sql([`UPDATE agent_operations SET started_at=1 WHERE id=${before.id}`]);
  const recovered = successful(await call("upload_music_cover", { ...base, file: { ...base.file, download_url: "https://files.oaiusercontent.com/fixture.webp" } }));
  assert.equal(recovered.media.image, `/api/media-assets?v=${before.id}`);
  const rows = await query("SELECT id,status_code,retry_safe,response_json,upload_confirmed_at,upload_display_bytes FROM agent_operations WHERE resource='music_cover' AND resource_id=? AND agent='chatgpt'", [media.id]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status_code, 200);
  assert.equal(rows[0].retry_safe, 0);
  assert.ok(rows[0].upload_confirmed_at > 1);
  assert.equal(rows[0].upload_display_bytes, 16);
  assert.ok(!rows[0].response_json.includes("oaiusercontent"));
});

async function refresh(credentials, overrides = {}) {
  return tokenRequest({ grant_type: "refresh_token", client_id: credentials.clientId, refresh_token: credentials.refresh_token, resource, ...overrides });
}

before(async () => {
  worker = await unstable_dev("tests/fixtures/mcp-worker.mjs", {
    config: "tests/fixtures/mcp-wrangler.jsonc", envFiles: ["tests/fixtures/.env.test"],
    persist: false, local: true, logLevel: "error",
    experimental: { disableExperimentalWarning: true, disableDevRegistry: true, showInteractiveDevSession: false, testMode: true, watch: false },
  });
  for (const name of (await readdir("drizzle")).filter((entry) => entry.endsWith(".sql")).sort()) {
    if (name === "0026_agent_operation_recovery.sql") {
      await sql(["INSERT INTO agent_operations (user_key,agent,idempotency_key,resource,action,created_at) VALUES ('migration-owner','nova','before-0026','gallery_asset','upload',1)"]);
    }
    await sql(splitSqlQuery(await readFile(`drizzle/${name}`, "utf8")));
  }
  const setup = await fetchLocal("/__test/setup", { method: "POST" });
  assert.equal(setup.status, 200, "isolated admin account and real hashed session are created");
  origin = (await setup.json()).origin;
  resource = `${origin}/mcp`;
  adminCookie = setup.headers.get("set-cookie").split(";")[0];
  await sql([
    "INSERT INTO user_subjects (id,user_key,type,title,updated_at) VALUES (9100,'another-owner','music','Private foreign music',1)",
    "INSERT INTO user_devices (id,user_key,name,category,updated_at) VALUES (9100,'another-owner','Private foreign device','audio',1)",
  ]);
  writable = await connection();
  readable = await connection("content:read");
  deletable = await connection("content:read content:write content:delete offline_access");
});
after(async () => { await worker?.stop(); });

test("the real D1 migration preserves pre-hash operations without making them retryable", async () => {
  const fields = await query("PRAGMA table_info(agent_operations)");
  checkOperations(fields, ["0026_agent_operation_recovery.sql"]);
  const [row] = await query("SELECT request_hash,retry_safe,started_at FROM agent_operations WHERE idempotency_key='before-0026'");
  assert.deepEqual(row, { request_hash: null, retry_safe: 0, started_at: null });
});

test("concurrent valid 2FA submissions consume a pending challenge only once", async () => {
  const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
  const [account] = await query("SELECT two_factor_enabled,totp_secret FROM admin_account WHERE id=1");
  const [before] = await query("SELECT COUNT(*) AS count FROM admin_sessions WHERE pending=0");
  try {
    await sql([`UPDATE admin_account SET two_factor_enabled=1,totp_secret='${secret}' WHERE id=1`]);
    const challenge = await fetchLocal("/__test/session?pending=1", { method: "POST" });
    assert.equal(challenge.status, 200);
    const cookie = challenge.headers.get("set-cookie").split(";")[0];
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
    const digest = createHmac("sha1", "12345678901234567890").update(counter).digest();
    const offset = digest[digest.length - 1] & 15;
    const code = String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
    const responses = await jsonRequest("/__test/2fa-concurrent", { code }, { cookie, origin });
    assert.deepEqual((await responses.json()).sort(), [200, 401, 401]);
    const [after] = await query("SELECT COUNT(*) AS count FROM admin_sessions WHERE pending=0");
    assert.equal(after.count, before.count + 1, "only the request that consumes the challenge creates a session");
    assert.equal((await jsonRequest("/api/auth/2fa", { code }, { cookie, origin })).status, 401, "consumed challenge cannot be replayed");
  } finally {
    await sql([`UPDATE admin_account SET two_factor_enabled=${account.two_factor_enabled},totp_secret='${account.totp_secret.replaceAll("'", "''")}' WHERE id=1`]);
  }
});

test("OAuth discovery binds issuer and resource and advertises S256 and offline access", async () => {
  for (const path of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) {
    const response = await fetchLocal(path);
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.resource, resource);
    assert.deepEqual(data.authorization_servers, [origin]);
    assert.ok(data.scopes_supported.includes("content:read"));
    assert.ok(data.scopes_supported.includes("content:write"));
  }
  const response = await fetchLocal("/.well-known/oauth-authorization-server");
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.issuer, origin);
  assert.equal(data.authorization_endpoint, `${origin}/connect/chatgpt`);
  assert.equal(data.token_endpoint, `${origin}/api/mcp/oauth/token`);
  assert.deepEqual(data.code_challenge_methods_supported, ["S256"]);
  assert.ok(data.scopes_supported.includes("offline_access"));
  assert.ok(data.scopes_supported.includes("content:delete"));
  assert.ok(data.grant_types_supported.includes("refresh_token"));
});

test("MCP rejects anonymous, browser-session, and existing Agent credentials", async () => {
  for (const headers of [{}, { cookie: adminCookie }, { authorization: "Bearer test-nova-token" }, { authorization: "Bearer test-codex-token" }, { "x-agent-token": "test-hikari-token" }]) {
    const { response } = await rpc("tools/list", {}, null, headers);
    assert.equal(response.status, 401);
    assert.match(response.headers.get("www-authenticate") ?? "", /Bearer/i);
    assert.ok(response.headers.get("www-authenticate")?.includes("oauth-protected-resource"));
  }
});

test("dynamic registration permits only supported hosted and loopback callbacks", async () => {
  await register("https://chatgpt.com/connector/oauth/test_123-Ab");
  for (const callback of [
    "https://assistant.example/oauth/other", "http://assistant.example/oauth/return",
    "https://assistant.example.evil.invalid/oauth/return",
    "https://agent.meta.ai/api/hatch/oauth/other", "http://agent.meta.ai/api/hatch/oauth/callback",
    `${MUSE_CALLBACK}?query=1`, `${MUSE_CALLBACK}#fragment`,
    "https://agent.meta.ai.example/api/hatch/oauth/callback",
    "https://claude.ai/api/mcp/auth_callback?", "https://claude.ai/other",
    "https://claude.ai.example/api/mcp/auth_callback", "https://example.com/callback",
    "http://localhost:9000/other", "http://localhost:9000/callback#",
    "http://127.0.0.1:9000/callback?next=/", "http://127.1:9000/callback",
    "http://localhost.example:9000/callback", "http://192.168.0.1:9000/callback",
    "http://localhost:22/callback", "http://localhost/callback", "http://user@localhost:9000/callback",
    "http://chatgpt.com/connector_platform_oauth_redirect",
    "https://chatgpt.com.evil.invalid/connector_platform_oauth_redirect",
    "https://chatgpt.com/connector_platform_oauth_redirect?next=https://evil.invalid",
    "https://chatgpt.com/connector_platform_oauth_redirect#fragment",
    "https://user@chatgpt.com/connector_platform_oauth_redirect",
    "https://chatgpt.com:444/connector_platform_oauth_redirect",
    "https://chatgpt.com/anywhere", "https://chatgpt.com/connector/oauth/../elsewhere",
  ]) {
    const response = await jsonRequest("/api/mcp/oauth/register", { redirect_uris: [callback] });
    assert.equal(response.status, 400, callback);
  }
});

test("hosted and desktop MCP clients authorize, exchange PKCE codes and read content", async () => {
  for (const { registered, redirectUri = registered, browserOrigin, resourceParams = {} } of [
    { registered: "https://assistant.example/oauth/return", browserOrigin: "https://assistant-ui.example" },
    { registered: "https://claude.ai/api/mcp/auth_callback", browserOrigin: "https://claude.ai" },
    { registered: MUSE_CALLBACK, browserOrigin: "https://muse.ai", resourceParams: { resource: undefined } },
    { registered: "http://localhost:41000/callback", redirectUri: "http://localhost:52000/callback" },
    { registered: "http://127.0.0.1:41000/oauth/callback" },
  ]) {
    const clientId = await register(registered);
    const proof = pkce();
    const path = authorizeUrl(clientId, proof.challenge, "content:read content:write content:delete", { redirect_uri: redirectUri, ...resourceParams });
    const page = await consentPage(path);
    assert.equal(page.response.status, 200);
    assert.ok(page.html.includes(redirectUri));
    const formAction = page.response.headers.get("content-security-policy").split(";").map(value => value.trim()).find(value => value.startsWith("form-action "));
    const expectedSources = ["'self'", new URL(redirectUri).origin];
    if (redirectUri === MUSE_CALLBACK) expectedSources.push("https://muse.ai");
    assert.equal(formAction, `form-action ${expectedSources.join(" ")}`);
    assert.ok(page.html.includes('value="read_only"'));
    const approved = await consent(path, page.csrf, { decision: "read_only" });
    assert.equal(approved.status, 302);
    const callback = new URL(approved.headers.get("location"));
    assert.equal(callback.origin + callback.pathname, redirectUri);
    assert.equal(callback.searchParams.get("state"), "fixture-state");
    assert.equal(callback.searchParams.get("iss"), origin);
    const flow = { clientId, verifier: proof.verifier, code: callback.searchParams.get("code") };
    assert.equal((await exchange(flow, { ...resourceParams, redirect_uri: CALLBACK })).status, 400);
    if (registered !== redirectUri) assert.equal((await exchange(flow, { redirect_uri: registered })).status, 400);
    const exchanged = await exchange(flow, { ...resourceParams, redirect_uri: redirectUri });
    assert.equal(exchanged.status, 200);
    const credentials = await exchanged.json();
    assert.equal(credentials.scope, "content:read");
    const headers = browserOrigin ? { origin: browserOrigin } : {};
    const initialized = await rpc("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "External AI", version: "1" } }, credentials, headers);
    assert.equal(initialized.body.result.serverInfo.name, "yuexiaji-content");
    const listed = await rpc("tools/list", {}, credentials, headers);
    assert.ok(listed.body.result.tools.some((tool) => tool.name === "search_media"));
    assert.equal(listed.response.headers.get("access-control-allow-origin"), browserOrigin ?? null);
    const search = await rpc("tools/call", { name: "search_media", arguments: { limit: 1 } }, credentials, headers);
    successful(search.body);
    toolDenied(await call("create_media", { type: "music", title: "Read-only", idempotencyKey: "readonly-third-party" }, credentials));
  }
});

test("Muse grants optional deletion only after the administrator selects it", async () => {
  const cases = [
    { callback: MUSE_CALLBACK, choice: true },
    { callback: MUSE_CALLBACK, choice: true, allowDelete: true, expected: FULL_SCOPE + " content:delete" },
    { callback: MUSE_CALLBACK, choice: true, allowDelete: true, decision: "read_only", expected: "content:read offline_access" },
    { callback: MUSE_CALLBACK, requestScope: "content:read", allowDelete: true, expected: "content:read" },
    { callback: CALLBACK, allowDelete: true },
  ];
  for (const { callback, choice = false, allowDelete, decision, requestScope = FULL_SCOPE, expected = FULL_SCOPE } of cases) {
    const clientId = await register(callback);
    const proof = pkce();
    const path = authorizeUrl(clientId, proof.challenge, requestScope, { redirect_uri: callback });
    const page = await consentPage(path);
    assert.equal(page.response.status, 200);
    const checkbox = page.html.match(/<input type="checkbox" name="allow_delete"[^>]*>/)?.[0];
    assert.equal(Boolean(checkbox), choice);
    if (checkbox) {
      assert.doesNotMatch(checkbox, /\bchecked\b/);
      assert.ok(page.html.includes("30 天内验证身份") && !page.html.includes("永久删除"));
    }
    const approval = await consent(path, page.csrf, { decision, allowDelete });
    assert.equal(approval.status, 302);
    const code = new URL(approval.headers.get("location")).searchParams.get("code");
    const response = await exchange({ clientId, code, verifier: proof.verifier }, { redirect_uri: callback });
    assert.equal(response.status, 200);
    const credentials = { ...await response.json(), clientId };
    assert.equal(credentials.scope, expected);
    const info = successful(await call("connection_info", {}, credentials));
    assert.equal(info.capabilities.deleteContent, expected.includes("content:delete"));
    assert.equal(info.capabilities.offlineAccess, expected.includes("offline_access"));
    if (info.capabilities.deleteContent) {
      const renewed = await refresh(credentials);
      assert.equal(renewed.status, 200);
      assert.equal((await renewed.json()).scope, expected);
    }
  }
});

test("loopback authorization binds the registered hostname and path", async () => {
  const clientId = await register("http://localhost:42000/callback");
  for (const redirect_uri of ["http://127.0.0.1:42000/callback", "http://localhost:42000/oauth/callback", CALLBACK]) {
    const path = authorizeUrl(clientId, pkce().challenge, "content:read", { redirect_uri });
    assert.equal((await consentPage(path)).response.status, 400);
  }
});

test("consent requires admin login and keeps browser session credentials out of HTML", async () => {
  const client = await register();
  const path = authorizeUrl(client, pkce().challenge);
  const anonymous = await consentPage(path, "");
  assert.equal(anonymous.response.status, 302);
  assert.equal(new URL(anonymous.response.headers.get("location"), origin).pathname, "/login");
  const page = await consentPage(path);
  assert.equal(page.response.status, 200);
  assert.ok(page.csrf, "authenticated consent has CSRF protection");
  assert.ok(!page.html.includes(adminCookie.split("=")[1]), "session credential is never embedded in consent");
  assert.match(page.response.headers.get("cache-control") ?? "", /no-store/);
  assert.equal(page.response.headers.get("referrer-policy"), "same-origin", "browser form POST keeps a non-null origin without leaking referrers to ChatGPT");
  assert.match(page.response.headers.get("content-security-policy") ?? "", /form-action 'self' https:\/\/chatgpt\.com(?:;|$)/, "browser policy permits the OAuth POST redirect to ChatGPT");
});

test("consent rejects missing or incorrect CSRF and cross-origin approval, and can decline", async () => {
  const path = authorizeUrl(await register(), pkce().challenge);
  const page = await consentPage(path);
  for (const options of [ { csrf: "" }, { csrf: "invalid-csrf" }, { csrf: page.csrf, headers: { origin: "https://evil.invalid" } } ]) {
    const response = await consent(path, options.csrf, { headers: options.headers });
    assert.equal(response.status, 403);
  }
  const newSession = await fetchLocal("/__test/session", { method: "POST" });
  const anotherCookie = newSession.headers.get("set-cookie").split(";")[0];
  assert.equal((await consent(path, page.csrf, { cookie: anotherCookie })).status, 403, "another valid admin session cannot reuse the original session's CSRF");
  assert.equal((await consent(path.replace("state=fixture-state", "state=different-state"), page.csrf)).status, 403, "CSRF also binds the complete authorization request");
  const denied = await consent(path, page.csrf, { decision: "deny" });
  assert.equal(denied.status, 302);
  const callback = new URL(denied.headers.get("location"));
  assert.equal(callback.searchParams.get("error"), "access_denied");
  assert.ok(!callback.searchParams.has("code"));
});

test("authorization rejects unsupported scopes, weak PKCE, and mismatched resource", async () => {
  const client = await register();
  for (const params of [
    { code_challenge_method: "plain" }, { code_challenge: "short" },
    { scope: "content:read admin:write" }, { resource: "https://evil.invalid/mcp" }, { resource: "" },
    { redirect_uri: "https://evil.invalid/callback" },
  ]) {
    const response = await fetchLocal(authorizeUrl(client, pkce().challenge, FULL_SCOPE, params), { headers: { cookie: adminCookie } });
    assert.ok(response.status >= 400 || new URL(response.headers.get("location"), origin).searchParams.has("error"), "invalid authorization cannot grant access");
  }
});

test("authorization-code exchange binds PKCE, redirect URI, client, and resource", async () => {
  const wrongClient = await register();
  for (const overrides of [
    { code_verifier: "x".repeat(43) }, { redirect_uri: "https://chatgpt.com/connector/oauth/wrong" },
    { client_id: wrongClient }, { resource: `${origin}/different` }, { resource: "" },
  ]) {
    const flow = await issueCode();
    const denied = await exchange(flow, overrides);
    assert.equal(denied.status, 400, "an exchange with mismatched binding fails");
    const allowed = await exchange(flow);
    assert.equal(allowed.status, 200, "a failed binding attempt does not consume the legitimate code");
  }
});

test("authorization codes are single-use and read-only grants do not acquire refresh tokens", async () => {
  const flow = await issueCode("content:read");
  const first = await exchange(flow);
  assert.equal(first.status, 200);
  const credentials = await first.json();
  assert.equal(credentials.scope, "content:read");
  assert.ok(!credentials.refresh_token, "offline access must be explicitly approved");
  const again = await exchange(flow);
  assert.equal(again.status, 400, "consumed authorization code is unusable");
  const body = await again.json();
  assert.equal(body.error, "invalid_grant");
});

test("MCP initialization and tool metadata expose content capabilities", async () => {
  const initialized = await rpc("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "integration-test", version: "1" } });
  assert.equal(initialized.response.status, 200);
  assert.equal(initialized.body.result.protocolVersion, "2025-11-25");
  assert.equal(initialized.body.result.serverInfo.name, "yuexiaji-content");
  assert.deepEqual(initialized.body.result.capabilities, { tools: {} });
  const listed = await rpc("tools/list");
  const names = listed.body.result.tools.map((tool) => tool.name);
  assert.equal(names.length, 17);
  for (const required of ["get_media", "create_media", "update_media", "get_device", "update_device", "list_storage_links"]) assert.ok(names.includes(required));
  for (const required of ["delete_media", "delete_device", "delete_storage_link"]) {
    const tool = listed.body.result.tools.find((item) => item.name === required);
    assert.ok(tool, required);
    assert.equal(tool.annotations.destructiveHint, true);
    assert.ok(tool.securitySchemes[0].scopes.includes("content:delete"));
    assert.ok(!tool.securitySchemes[0].scopes.includes("content:write"), "delete uses an independently granted scope");
  }
  assert.ok(names.every((name) => !/code|deploy|shell|fetch|account/.test(name)), "tools do not expose code or account operations");
  for (const tool of listed.body.result.tools) assert.equal(tool.inputSchema.additionalProperties, false);
  successful(await call("connection_info"));
});

test("MCP reports parse, envelope, method, parameter, and unknown-tool errors", async () => {
  const headers = { "content-type": "application/json", authorization: `Bearer ${writable.access_token}` };
  const parse = await fetchLocal("/mcp", { method: "POST", headers, body: "{" });
  assert.equal(parse.status, 400);
  assert.equal((await parse.json()).error.code, -32700);
  const invalid = await jsonRequest("/mcp", { jsonrpc: "1.0", id: 1, method: "ping" }, headers);
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).error.code, -32600);
  assert.equal((await rpc("arbitrary/method")).body.error.code, -32601);
  assert.equal((await rpc("initialize", {})).body.error.code, -32602);
  assert.equal((await call("delete_everything", { id: 9100 })).error.code, -32602);
  const notification = await jsonRequest("/mcp", { jsonrpc: "2.0", method: "notifications/initialized" }, headers);
  assert.equal(notification.status, 202);
  assert.equal(await notification.text(), "");
});

test("transport rejects unsupported methods, origins, media types, versions, and oversized bodies", async () => {
  const authorization = `Bearer ${writable.access_token}`;
  for (const method of ["GET", "DELETE"]) assert.equal((await fetchLocal("/mcp", { method, headers: { authorization } })).status, 405);
  assert.equal((await rpc("ping", {}, writable, { origin: "https://evil.invalid" })).response.status, 403);
  assert.equal((await rpc("ping", {}, writable, { "content-type": "text/plain" })).response.status, 415);
  assert.equal((await rpc("ping", {}, writable, { "mcp-protocol-version": "invalid" })).response.status, 400);
  const oversized = await fetchLocal("/mcp", { method: "POST", headers: { authorization, "content-type": "application/json" }, body: " ".repeat(128 * 1024 + 1) });
  assert.equal(oversized.status, 413);
  const preflight = await fetchLocal("/mcp", { method: "OPTIONS", headers: { origin: "https://chatgpt.com" } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "https://chatgpt.com");
  const browserOrigin = "https://assistant-ui.example";
  const configured = await fetchLocal("/mcp", { method: "OPTIONS", headers: { origin: browserOrigin } });
  assert.equal(configured.status, 204);
  assert.equal(configured.headers.get("access-control-allow-origin"), browserOrigin);
  const challenge = await fetchLocal("/mcp", { headers: { origin: browserOrigin } });
  assert.equal(challenge.status, 401);
  assert.equal(challenge.headers.get("access-control-allow-origin"), browserOrigin);
  assert.equal(challenge.headers.get("access-control-expose-headers"), "WWW-Authenticate");
  assert.ok(challenge.headers.get("www-authenticate")?.includes("resource_metadata="));
  for (const unlisted of ["https://assistant.example", `${browserOrigin}.invalid`, "null"]) {
    const refused = await fetchLocal("/mcp", { method: "OPTIONS", headers: { origin: unlisted } });
    assert.equal(refused.status, 403);
    assert.equal(refused.headers.get("access-control-allow-origin"), null);
  }
});

test("MCP rejects tool dispatch without a request ID and keeps a denied origin out of CORS", async () => {
  const headers = { authorization: "Bearer " + writable.access_token };
  const params = { name: "create_media", arguments: { title: "No dispatch", type: "music", idempotencyKey: "absent-rpc-id" } };
  for (const id of [undefined, null, {}, [], false, 1.25]) {
    const response = await jsonRequest("/mcp", { jsonrpc: "2.0", method: "tools/call", params, id }, headers);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, -32600);
  }
  const denied = await jsonRequest("/mcp", { jsonrpc: "2.0", method: "tools/call", params, id: 0 }, {
    ...headers, origin: "https://chatgpt.com.invalid",
  });
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get("access-control-allow-origin"), null);
  assert.deepEqual(await query("SELECT id FROM user_subjects WHERE title='No dispatch'"), []);
});

test("older MCP handshakes work and downscoped access cannot inherit wider grant permissions", async () => {
  const credentials = await connection();
  const params = { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "fixture", version: "1" } };
  const init = await rpc("initialize", params, credentials);
  assert.equal(init.body.result.protocolVersion, params.protocolVersion);
  const [grant] = await query("SELECT id FROM mcp_oauth_grants WHERE client_id=?", [credentials.clientId]);
  assert.match(grant.id, /^[A-Za-z0-9_-]+$/);
  await sql(["UPDATE mcp_oauth_grants SET scopes_json='[\"content:read\"]' WHERE id='" + grant.id + "'"]);
  const result = await rpc("tools/list", {}, credentials);
  assert.equal(result.response.status, 401);
  assert.equal(result.response.headers.get("cache-control"), "no-store");
});

test("read-only OAuth connections can read content but cannot write it", async () => {
  successful(await call("search_media", { type: "music" }, readable));
  const beforeCount = (await query("SELECT COUNT(*) AS count FROM user_subjects"))[0].count;
  toolDenied(await call("create_media", { type: "music", title: "Denied read-only creation", idempotencyKey: "readonly-denied" }, readable));
  const afterCount = (await query("SELECT COUNT(*) AS count FROM user_subjects"))[0].count;
  assert.equal(afterCount, beforeCount);
  toolDenied(await call("delete_media", { id: 9100, expectedTitle: "Private foreign music", confirm: true, idempotencyKey: "readonly-delete-denied" }, readable));
});

test("MCP rejects gallery ratings and still allows updates to gallery details", async () => {
  toolDenied(await call("create_media", {
    type: "visual", title: "Denied gallery score", score: 8, idempotencyKey: "gallery-denied-score",
  }));
  assert.deepEqual(await query("SELECT id FROM user_subjects WHERE title='Denied gallery score'"), []);
  const { media } = successful(await call("create_media", {
    type: "visual", title: "Unrated gallery", idempotencyKey: "unrated-gallery",
  }));
  await sql([`UPDATE user_subjects SET score=9, global_score=8.5 WHERE id=${media.id}`]);
  const expectedRevision = successful(await call("get_media", { id: media.id })).media.revision;
  toolDenied(await call("update_media", { id: media.id, expectedRevision, globalScore: 6, idempotencyKey: "gallery-denied-external" }));
  const saved = successful(await call("update_media", {
    id: media.id, expectedRevision, note: "Updated without scores", idempotencyKey: "gallery-note-only",
  })).media;
  assert.equal(saved.note, "Updated without scores");
  assert.equal("score" in saved, false);
  assert.equal("globalScore" in saved, false);
  assert.deepEqual(await query("SELECT score,global_score FROM user_subjects WHERE id=?", [media.id]), [{ score: 9, global_score: 8.5 }]);
});

test("real music creation, retrieval, and duration patch preserve unrelated fields in D1", async () => {
  const created = successful(await call("create_media", {
    type: "music", title: "Fixture song", musicArtist: "Artist A / Artist B", musicAlbum: "Fixture album",
    note: "Private listening note", score: 9, tags: ["FLAC", "J-Pop"],
    metadata: { duration: "03:59", overview: "Original overview" }, idempotencyKey: "music-create",
  }));
  assert.equal(created.ok, true);
  assert.equal(created.verified, true);
  const id = created.media.id;
  const read = successful(await call("get_media", { id })).media;
  assert.equal(read.metadata.duration, "03:59");
  const patched = successful(await call("update_media", { id, expectedRevision: read.revision, metadata: { duration: "04:01" }, idempotencyKey: "music-duration-patch" })).media;
  for (const key of ["title", "musicArtist", "musicAlbum", "note", "score"]) assert.equal(patched[key], read[key], key);
  assert.deepEqual(patched.tags, read.tags);
  assert.equal(patched.metadata.overview, "Original overview");
  assert.equal(patched.metadata.duration, "04:01");
  for (const [i, revision] of [undefined, read.revision].entries()) {
    const result = await call("update_media", { id, expectedRevision: revision, note: "Lost", idempotencyKey: "stale-media-" + i });
    toolDenied(result);
    if (revision) assert.match(JSON.stringify(result), /media_conflict/);
  }
  const [stored] = await query("SELECT user_key,type,title,music_artist,music_album,metadata FROM user_subjects WHERE id=?", [id]);
  assert.equal(stored.user_key, "mcp-test-owner");
  assert.equal(stored.type, "music");
  assert.equal(stored.music_artist, read.musicArtist);
  assert.equal(stored.music_album, read.musicAlbum);
  assert.equal(JSON.parse(stored.metadata).duration, "04:01");
  const [audit] = await query("SELECT agent,status_code FROM agent_operations WHERE resource='media' AND action='update' AND resource_id=?", [id]);
  assert.equal(audit.agent, "chatgpt");
  assert.equal(audit.status_code, 200);
});

test("stable write keys replay the same content operation without duplicate rows", async () => {
  const args = { type: "music", title: "Replay song", idempotencyKey: "music-replay-create" };
  const first = successful(await call("create_media", args));
  const second = successful(await call("create_media", args));
  assert.equal(second.media.id, first.media.id);
  assert.equal(second.replayed, true);
  assert.equal((await query("SELECT COUNT(*) AS count FROM user_subjects WHERE title='Replay song'"))[0].count, 1);
  assert.equal((await query("SELECT COUNT(*) AS count FROM agent_operations WHERE agent='chatgpt' AND idempotency_key LIKE '%:music-replay-create'"))[0].count, 1);
});

test("a changed payload cannot take over an MCP key or replace its original receipt", async () => {
  const args = { type: "music", title: "Original song", idempotencyKey: "music-key-conflict" };
  const original = successful(await call("create_media", args));
  const conflict = await call("create_media", { ...args, title: "Conflicting song" });
  toolDenied(conflict);
  const { code, status, retryable } = conflict.result.structuredContent.error;
  assert.deepEqual({ code, status, retryable }, { code: "idempotency_conflict", status: 409, retryable: false });
  const replay = successful(await call("create_media", args));
  assert.equal(replay.replayed, true);
  assert.equal(replay.media.id, original.media.id);
  assert.deepEqual(await query("SELECT id,title FROM user_subjects WHERE title IN ('Original song','Conflicting song')"),
    [{ id: original.media.id, title: args.title }]);
});

test("a lost MCP receipt never causes a second write, even for a legacy operation", async () => {
  const args = { type: "music", title: "Uncertain song", idempotencyKey: "music-lost-receipt" };
  const { media } = successful(await call("create_media", args));
  const [op] = await query("SELECT id FROM agent_operations WHERE agent='chatgpt' AND idempotency_key LIKE '%:music-lost-receipt'");
  // Simulate a crash after the content commit and before the receipt was saved.
  await sql([`UPDATE agent_operations SET status_code=102, started_at=1, created_at=1, retry_safe=0,
    response_json='{"pending":true}' WHERE id=${op.id}`]);
  for (const legacy of [false, true]) {
    if (legacy) await sql([`UPDATE agent_operations SET request_hash=NULL, started_at=NULL WHERE id=${op.id}`]);
    const attempt = await call("create_media", args);
    toolDenied(attempt);
    const { code, status, retryable } = attempt.result.structuredContent.error;
    assert.deepEqual({ code, status, retryable }, { code: "operation_outcome_unknown", status: 409, retryable: false });
  }
  assert.deepEqual(await query("SELECT id FROM user_subjects WHERE title=?", [args.title]), [{ id: media.id }]);
  assert.deepEqual(await query("SELECT id,status_code FROM agent_operations WHERE agent='chatgpt' AND idempotency_key LIKE '%:music-lost-receipt'"),
    [{ id: op.id, status_code: 102 }]);
});

test("content schemas reject media-type aliases, images, arbitrary URLs, code, and unknown fields", async () => {
  const beforeCount = (await query("SELECT COUNT(*) AS count FROM user_subjects"))[0].count;
  const beforeImageCount = (await query("SELECT COUNT(*) AS count FROM user_subject_images"))[0].count;
  const invalid = [
    { type: "not-a-media-type" }, { mediaType: "music" }, { images: ["https://evil.invalid/image"] },
    { url: "https://evil.invalid/arbitrary" }, { endpoint: "/api/state" }, { code: "DROP TABLE user_subjects" },
    { metadata: { duration: "03:59", token: "credential" } }, { metadata: { duration: "not-duration" } },
  ];
  for (const [index, patch] of invalid.entries()) {
    toolDenied(await call("create_media", { type: "music", title: "Schema denial", idempotencyKey: `invalid-media-${index}`, ...patch }));
  }
  assert.equal((await query("SELECT COUNT(*) AS count FROM user_subjects"))[0].count, beforeCount);
  assert.equal((await query("SELECT COUNT(*) AS count FROM user_subject_images"))[0].count, beforeImageCount);
});

test("content reads and updates respect owner boundaries", async () => {
  const search = successful(await call("search_media", {}));
  assert.ok(!search.subjects.some((item) => item.id === 9100));
  toolDenied(await call("get_media", { id: 9100 }));
  toolDenied(await call("update_media", { id: 9100, expectedRevision: "a".repeat(64), title: "Foreign overwrite", idempotencyKey: "foreign-media-edit" }));
  toolDenied(await call("get_device", { id: 9100 }));
  toolDenied(await call("update_device", { id: 9100, expectedUpdatedAt: 1, name: "Foreign overwrite", idempotencyKey: "foreign-device-edit" }));
  assert.equal((await query("SELECT title FROM user_subjects WHERE id=9100"))[0].title, "Private foreign music");
  assert.equal((await query("SELECT name FROM user_devices WHERE id=9100"))[0].name, "Private foreign device");
});

test("device partial updates preserve price, tags, category, review, and cover configuration", async () => {
  const initial = successful(await call("create_device", {
    name: "Fixture headphones", category: "audio", subCategory: "headphones", status: "backup", price: 1250.5,
    purchaseDate: "2026-10-13", rating: 8, tags: ["wired", "desk"], review: "Keep this review",
    coverPositionX: 30, coverPositionY: 70, coverZoom: 500, coverOffsetX: 11.25, coverOffsetY: -50, idempotencyKey: "device-create",
  })).device;
  const updated = successful(await call("update_device", { id: initial.id, expectedUpdatedAt: initial.updatedAtMs, name: "Renamed headphones", idempotencyKey: "device-name-patch" })).device;
  assert.ok(updated.updatedAtMs > initial.updatedAtMs);
  for (const [i, version] of [undefined, initial.updatedAtMs].entries()) {
    const result = await call("update_device", { id: initial.id, name: "Lost", expectedUpdatedAt: version, idempotencyKey: "device-stale-" + i });
    toolDenied(result);
    if (version) assert.match(JSON.stringify(result), /device_conflict/);
  }
  assert.equal(updated.name, "Renamed headphones");
  for (const key of ["category", "subCategory", "status", "price", "purchaseDate", "rating", "review", "coverPositionX", "coverPositionY", "coverZoom", "coverOffsetX", "coverOffsetY"]) assert.equal(updated[key], initial[key], key);
  assert.deepEqual(updated.tags, initial.tags);
  const reread = successful(await call("get_device", { id: initial.id })).device;
  assert.equal(reread.name, "Renamed headphones");
  assert.equal(reread.price, initial.price);
  assert.equal(reread.review, initial.review);
  assert.equal(reread.coverZoom, 500);
  assert.equal(reread.coverOffsetX, 11.25);
  assert.equal(reread.coverOffsetY, -50);
  assert.deepEqual(reread.tags, initial.tags);
});

test("editing a legacy device preserves tags longer than the connector's new-input limit", async () => {
  const device = successful(await call("create_device", { name: "Legacy headphones", idempotencyKey: "legacy-device-create" })).device;
  const legacyTag = "L".repeat(100);
  await sql([`UPDATE user_devices SET tags='${JSON.stringify([legacyTag])}' WHERE id=${device.id}`]);
  successful(await call("update_device", { id: device.id, expectedUpdatedAt: device.updatedAtMs, name: "Renamed legacy headphones", idempotencyKey: "legacy-device-rename" }));
  const [stored] = await query("SELECT name,tags FROM user_devices WHERE id=?", [device.id]);
  assert.equal(stored.name, "Renamed legacy headphones");
  assert.deepEqual(JSON.parse(stored.tags), [legacyTag], "an unrelated edit does not truncate valid historical content");
});

test("a complete 60-image gallery remains readable when MCP duplicates structured data as text", async () => {
  const id = 9200;
  const thumbnailPrefix = "https://images.invalid/";
  const sourcePrefix = "https://sources.invalid/";
  await sql([
    `INSERT INTO user_subjects (id,user_key,type,title,updated_at) VALUES (${id},'mcp-test-owner','visual','Large valid gallery',1)`,
    ...Array.from({ length: 60 }, (_, index) => {
      const suffix = String(index).padStart(2, "0");
      const thumbnail = thumbnailPrefix + "i".repeat(350 - thumbnailPrefix.length - suffix.length) + suffix;
      const source = sourcePrefix + "s".repeat(700 - sourcePrefix.length - suffix.length) + suffix;
      return `INSERT INTO user_subject_images (user_key,subject_id,thumbnail,source_url,sort_order,is_cover,width,height,mime,created_at,updated_at) VALUES ('mcp-test-owner',${id},'${thumbnail}','${source}',${index},${index === 0 ? 1 : 0},1600,1200,'image/webp',1,1)`;
    }),
  ]);
  const result = await rpc("tools/call", { name: "get_media", arguments: { id } });
  assert.equal(result.response.status, 200);
  const data = successful(result.body);
  assert.equal(data.media.images.length, 60);
  assert.equal(data.media.images[59].sourceUrl.length, 700);
  assert.ok(Buffer.byteLength(JSON.stringify(result.body)) > 160 * 1024, "fixture exercises the original transport response limit");
  assert.deepEqual(JSON.parse(result.body.result.content[0].text), data, "both MCP representations contain the complete gallery");
});

test("OAuth bearer and spoofed ChatGPT headers cannot authenticate directly to Agent routes", async () => {
  const headers = {
    authorization: `Bearer ${writable.access_token}`, cookie: adminCookie,
    "x-agent-token": "chatgpt", "x-agent-name": "chatgpt", "x-chatgpt-user": "mcp-test-owner",
    "x-yuexiaji-content": "chatgpt", "content-type": "application/json", "idempotency-key": "spoofed-direct-write",
  };
  for (const path of ["/api/agent/media", "/api/agent/devices"]) {
    assert.equal((await fetchLocal(path, { headers })).status, 401);
    assert.equal((await fetchLocal(path, { method: "POST", headers, body: JSON.stringify({ title: "Spoofed", name: "Spoofed" }) })).status, 401);
  }
});

test("refresh tokens require the original client and resource and rotate on use", async () => {
  const readOnlyOffline = await connection("content:read offline_access");
  assert.equal((await refresh(readOnlyOffline, { scope: FULL_SCOPE })).status, 400, "refresh cannot expand read-only authorization");
  assert.equal((await refresh(readOnlyOffline)).status, 200, "failed escalation does not consume the legitimate refresh token");
  const credentials = await connection();
  assert.ok(typeof credentials.refresh_token === "string", "offline access grants a refresh token");
  assert.equal((await refresh(credentials, { client_id: await register() })).status, 400);
  assert.equal((await refresh(credentials, { resource: `${origin}/different` })).status, 400);
  const response = await refresh(credentials, { resource: undefined });
  assert.equal(response.status, 200);
  const next = await response.json();
  assert.ok(next.access_token !== credentials.access_token, "refresh rotates access token");
  assert.ok(next.refresh_token !== credentials.refresh_token, "refresh rotates refresh token");
  assert.equal((await rpc("ping", {}, next)).response.status, 200);
  const replay = await refresh(credentials);
  assert.equal(replay.status, 400, "used refresh token cannot be replayed");
  assert.equal((await replay.json()).error, "invalid_grant");
  assert.equal((await rpc("ping", {}, next)).response.status, 401, "refresh-token replay revokes descendants");
});

test("D1 stores only hashes of codes and access and refresh tokens", async () => {
  const flow = await issueCode();
  const hash = (value) => createHash("sha256").update(value).digest("hex");
  const [code] = await query("SELECT * FROM mcp_oauth_codes WHERE code_hash=?", [hash(flow.code)]);
  assert.ok(code && /^[a-f0-9]{64}$/.test(code.code_hash), "the actual code is stored as a hash");
  assert.ok(!JSON.stringify(code).includes(flow.code), "code row contains no plaintext credential");
  const response = await exchange(flow);
  assert.equal(response.status, 200);
  const credentials = await response.json();
  const tokens = await query("SELECT * FROM mcp_oauth_tokens WHERE grant_id=?", [code.grant_id]);
  assert.equal(tokens.length, 2);
  for (const token of tokens) {
    assert.ok(/^[a-f0-9]{64}$/.test(token.token_hash), "credentials are hashed in the real token table");
    assert.ok(!JSON.stringify(token).includes(credentials.access_token), "access token is not stored in plaintext");
    assert.ok(!JSON.stringify(token).includes(credentials.refresh_token), "refresh token is not stored in plaintext");
    assert.equal(token.resource, resource);
    assert.equal(token.client_id, flow.clientId);
  }
  assert.ok(tokens.some((row) => row.token_type === "access" && row.token_hash === hash(credentials.access_token)));
  assert.ok(tokens.some((row) => row.token_type === "refresh" && row.token_hash === hash(credentials.refresh_token)));
});

test("saved storage links are verified, partial edits preserve data, and credentials are rejected", async () => {
  const media = successful(await call("create_media", { type: "music", title: "Storage fixture", idempotencyKey: "storage-media-create" })).media;
  const args = { mediaId: media.id, provider: "mega", path: "/Fixture/music", url: "https://example.invalid/music", note: "Archive note", idempotencyKey: "storage-link-create" };
  const first = successful(await call("add_storage_link", args));
  assert.equal(first.verified, true);
  const duplicate = await call("add_storage_link", { ...args, idempotencyKey: "storage-link-duplicate" });
  toolDenied(duplicate);
  assert.match(JSON.stringify(duplicate), /storage_location_conflict/);
  assert.match(JSON.stringify(duplicate), /核对后使用新幂等键/);
  assert.doesNotMatch(JSON.stringify(duplicate), /版本已变更|example\.invalid|主存储/);
  const edited = successful(await call("update_storage_link", { mediaId: media.id, id: first.storageLink.id, expectedUpdatedAt: first.storageLink.updatedAt, label: "Renamed archive", idempotencyKey: "storage-link-edit" }));
  assert.ok(edited.storageLink.updatedAt > first.storageLink.updatedAt);
  for (const [i, version] of [undefined, first.storageLink.updatedAt].entries()) {
    const result = await call("update_storage_link", { mediaId: media.id, id: first.storageLink.id, expectedUpdatedAt: version, label: "Lost", idempotencyKey: "stale-link-" + i });
    toolDenied(result);
    if (version) assert.match(JSON.stringify(result), /storage_conflict/);
  }
  assert.equal(edited.storageLink.path, "/Fixture/music");
  assert.equal(edited.storageLink.provider, "mega");
  assert.equal(edited.storageLink.note, "Archive note");
  const listed = successful(await call("list_storage_links", { mediaId: media.id }));
  assert.equal(listed.storageLinks.length, 1);
  assert.equal(listed.storageLinks[0].label, "Renamed archive");
  for (const [index, invalid] of [{ token: "forbidden" }, { url: "https://user:password@storage.invalid/share" }, { url: "file:///etc/passwd" }].entries()) {
    toolDenied(await call("add_storage_link", { mediaId: media.id, provider: "test", idempotencyKey: `storage-denied-${index}`, ...invalid }));
  }
  toolDenied(await call("list_storage_links", { mediaId: 9100 }));
  assert.equal((await query("SELECT COUNT(*) AS count FROM media_storage_links WHERE media_id=?", [media.id]))[0].count, 1);
  const tags = successful(await call("list_tags", { q: "FLAC" }));
  assert.ok(tags.tags.some((tag) => tag.tag === "FLAC" && tag.count >= 1));
});


test("delete permission is separate: existing edit grants cannot delete or escalate via refresh", async () => {
  const row = successful(await call("create_media", { type: "music", title: "Permission-protected song", idempotencyKey: "delete-permission-fixture" })).media;
  toolDenied(await call("delete_media", { id: row.id, expectedTitle: row.title, confirm: true, idempotencyKey: "delete-denied" }, writable));
  assert.equal((await query("SELECT COUNT(*) AS count FROM user_subjects WHERE id=?", [row.id]))[0].count, 1);
  assert.equal((await refresh(writable, { scope: "content:read content:write content:delete offline_access" })).status, 400);
  const info = successful(await call("connection_info", {}, deletable));
  assert.equal(info.capabilities.deleteContent, true);
  assert.ok(info.scopes.includes("content:delete"));
  assert.equal(successful(await call("connection_info", {}, writable)).capabilities.deleteContent, false);
});

async function checkDeletionReceipt(resource, id) {
  const [row] = await query(
    "SELECT COUNT(*) AS n FROM agent_operations WHERE agent='chatgpt' AND action='delete' AND resource=? AND resource_id=? AND status_code=200 AND deletion_snapshot IS NOT NULL AND redact_after>?",
    [resource, id, Date.now()],
  );
  assert.equal(row.n, 1, "one recoverable snapshot per confirmed deletion, including retries");
}

test("delete_media requires confirmation and exact title, preserves owner isolation, and audits replay", async () => {
  const item = successful(await call("create_media", { type: "music", title: "Delete this song", idempotencyKey: "delete-media-fixture" })).media;
  const base = { id: item.id, expectedTitle: item.title, confirm: true, idempotencyKey: "delete-media-perform" };
  toolDenied(await call("delete_media", { ...base, confirm: false }, deletable));
  toolDenied(await call("delete_media", { ...base, expectedTitle: "Other song" }, deletable));
  toolDenied(await call("delete_media", { id: 9100, expectedTitle: "Private foreign music", confirm: true, idempotencyKey: "delete-foreign" }, deletable));
  assert.equal((await query("SELECT COUNT(*) AS count FROM user_subjects WHERE id=?", [item.id]))[0].count, 1);
  const deleted = successful(await call("delete_media", base, deletable));
  assert.equal(deleted.verified, true);
  assert.equal(deleted.deleted.id, item.id);
  assert.equal((await query("SELECT COUNT(*) AS count FROM user_subjects WHERE id=?", [item.id]))[0].count, 0);
  assert.equal(successful(await call("delete_media", base, deletable)).replayed, true);
  assert.equal((await query("SELECT title FROM user_subjects WHERE id=9100"))[0].title, "Private foreign music");
  const [audit] = await query("SELECT agent,status_code FROM agent_operations WHERE resource='media' AND action='delete' AND resource_id=?", [item.id]);
  assert.equal(audit.agent, "chatgpt");
  assert.equal(audit.status_code, 200);
  await checkDeletionReceipt("media", item.id);
});

test("delete_device only removes a matching owned device", async () => {
  const item = successful(await call("create_device", { name: "Discarded fixture device", idempotencyKey: "delete-device-fixture" })).device;
  const args = { id: item.id, expectedName: item.name, confirm: true, idempotencyKey: "delete-device-perform" };
  toolDenied(await call("delete_device", { ...args, expectedName: "Another device" }, deletable));
  const gone = successful(await call("delete_device", args, deletable));
  assert.equal(gone.deleted.id, item.id);
  assert.equal(gone.verified, true);
  assert.equal(successful(await call("delete_device", args, deletable)).replayed, true);
  await checkDeletionReceipt("device", item.id);
  assert.equal((await query("SELECT COUNT(*) AS count FROM user_devices WHERE id=?", [item.id]))[0].count, 0);
});

test("delete_storage_link only removes the exact stored reference, not the parent media", async () => {
  const media = successful(await call("create_media", { type: "music", title: "Keep media", idempotencyKey: "delete-link-media" })).media;
  const link = successful(await call("add_storage_link", { mediaId: media.id, provider: "mega", path: "/Temp/file", idempotencyKey: "delete-link-create" })).storageLink;
  const args = { mediaId: media.id, id: link.id, expectedProvider: "mega", confirm: true, idempotencyKey: "delete-link-perform" };
  toolDenied(await call("delete_storage_link", { ...args, expectedProvider: "other" }, deletable));
  const deleted = successful(await call("delete_storage_link", args, deletable));
  assert.equal(deleted.verified, true);
  assert.equal(deleted.deleted.id, link.id);
  assert.equal(successful(await call("delete_storage_link", args, deletable)).replayed, true);
  await checkDeletionReceipt("storage", link.id);
  assert.equal((await query("SELECT COUNT(*) AS count FROM media_storage_links WHERE id=?", [link.id]))[0].count, 0);
  assert.equal((await query("SELECT COUNT(*) AS count FROM user_subjects WHERE id=?", [media.id]))[0].count, 1);
});

test("token revocation immediately disables the entire authorization and browser management can revoke it", async () => {
  const credentials = await connection();
  const revoke = await fetchLocal("/api/mcp/oauth/revoke", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: credentials.clientId, token: credentials.refresh_token, resource }).toString(),
  });
  assert.equal(revoke.status, 200);
  assert.equal((await rpc("ping", {}, credentials)).response.status, 401);
  assert.equal((await refresh(credentials)).status, 400);

  const pending = await issueCode();
  const [grant] = await query("SELECT id FROM mcp_oauth_grants WHERE client_id=?", [pending.clientId]);
  const path = "/connect/chatgpt/manage";
  const bookmark = await fetchLocal(path, { headers: { cookie: adminCookie } });
  assert.equal(bookmark.status, 302);
  assert.equal(new URL(bookmark.headers.get("location")).search, "?security=1&mcp=1");
  const headers = { accept: "application/json", cookie: adminCookie, origin };
  assert.equal((await fetchLocal(path, { headers: { accept: "application/json" } })).status, 401);
  const pendingList = await (await fetchLocal(path, { headers })).json();
  assert.equal(pendingList.grants.find(item => item.id === grant.id)?.status, "pending");
  const exchanged = await exchange(pending);
  assert.equal(exchanged.status, 200);
  const browserManaged = { ...await exchanged.json(), clientId: pending.clientId };
  const list = await (await fetchLocal(path, { headers })).json();
  const completed = list.grants.find(item => item.id === grant.id);
  assert.deepEqual(Object.keys(completed).sort(), ["clientName", "createdAt", "id", "scopes", "status"]);
  assert.equal(completed.status, "completed");
  const revokeFromDialog = (csrf) => fetchLocal(path, {
    method: "POST", headers: { ...headers, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ csrf_token: csrf, grant_id: grant.id, action: "revoke" }).toString(),
  });
  assert.equal((await revokeFromDialog("invalid")).status, 403);
  assert.equal((await revokeFromDialog(list.csrf)).status, 200);
  assert.equal((await rpc("ping", {}, browserManaged)).response.status, 401);
  assert.equal((await refresh(browserManaged)).status, 400);
});

test("expired OAuth tokens cannot fall back to a valid browser session", async () => {
  const credentials = await connection();
  const tokenHash = createHash("sha256").update(credentials.access_token).digest("hex");
  await sql([`UPDATE mcp_oauth_tokens SET expires_at=1 WHERE token_hash='${tokenHash}'`]);
  assert.equal((await rpc("ping", {}, credentials, { cookie: adminCookie })).response.status, 401);
});
