import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import wrangler from "wrangler";
import { mediaPayload, normalizeLoadedAnime } from "../app/lib/client/media-record.ts";

const { unstable_splitSqlQuery: splitSqlQuery, unstable_dev } = wrangler;
const owner = "media-conflicts-owner";
let worker;
let cookie;

async function api(method = "GET", body, path = "/api/media", headers = {}) {
  const response = await worker.fetch(path, {
    method, headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}), ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, body: await response.json(), timing: response.headers.get("server-timing"), replayed: response.headers.get("x-idempotent-replay") === "true" };
}

async function sql(statements) {
  const result = await api("POST", statements, "/__test/sql");
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return result.body.results;
}

async function asset(url, create = false) {
  const result = await api(create ? "POST" : "GET", undefined, `/__test/asset?url=${encodeURIComponent(url)}`);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return result.body.exists;
}

async function create(fields = {}) {
  const result = await api("POST", {
    mediaType: "anime", title: "Revision test", total: 12, progress: 3, status: "watching", ...fields,
  });
  assert.equal(result.status, 201, JSON.stringify(result.body));
  assert.equal(typeof result.body.subject.revision, "string");
  assert.ok(result.body.subject.revision.length >= 32);
  return result.body.subject;
}

async function read(id) {
  const result = await api();
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return result.body.subjects.find((subject) => subject.id === id);
}

function conflict(result) {
  assert.equal(result.status, 409, JSON.stringify(result.body));
  assert.equal(result.body.code, "media_conflict");
}

before(async () => {
  worker = await unstable_dev("tests/fixtures/media-conflicts-worker.mjs", {
    config: "tests/fixtures/media-conflicts-wrangler.jsonc", envFiles: ["tests/fixtures/.env.test"], persist: false, local: true, logLevel: "error",
    experimental: { disableExperimentalWarning: true, disableDevRegistry: true, showInteractiveDevSession: false, testMode: true, watch: false },
  });
  const migrations = (await readdir("drizzle")).filter((name) => name.endsWith(".sql")).sort();
  for (const name of migrations) await sql(splitSqlQuery(await readFile(`drizzle/${name}`, "utf8")));
  const setup = await worker.fetch("/__test/setup", { method: "POST" });
  assert.equal(setup.status, 200, await setup.text());
cookie = setup.headers.get("set-" + "cookie")?.split(";")[0];
});

test("browser media and device routes reject requests without an admin session", async () => {
  const saved = cookie;
  cookie = undefined;
  try {
    assert.equal((await api("GET")).status, 401);
    assert.equal((await api("GET", undefined, "/api/media?view=library")).status, 401);
    assert.equal((await api("POST", { name: "No session" }, "/api/devices")).status, 401);
  } finally {
    cookie = saved;
  }
  const csrf = await worker.fetch("/api/media", {
    method: "POST",
    headers: { "content-type": "application/json", cookie, origin: "https://evil.invalid" },
    body: JSON.stringify({ title: "Cross site" }),
  });
  assert.equal(csrf.status, 403);
});

async function avatarUpload(bytes, type, withCookie = true) {
  const form = new FormData();
  form.set("avatar", new Blob([bytes], { type }), "avatar.png");
  const request = new Request("http://localhost/api/avatar", { method: "POST", body: form });
  return worker.fetch("/api/avatar", {
    method: "POST",
    headers: { "content-type": request.headers.get("content-type"), ...(withCookie && cookie ? { cookie } : {}) },
    body: await request.arrayBuffer(),
  });
}

test("avatar uploads verify image magic bytes, not only the declared type", async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const accepted = await avatarUpload(png, "image/png");
  assert.equal(accepted.status, 200, await accepted.text());
  const rejected = await avatarUpload(new TextEncoder().encode("<html>not an image</html>"), "image/png");
  assert.equal(rejected.status, 415);
  const anonymous = await avatarUpload(png, "image/png", false);
  assert.equal(anonymous.status, 401);
});

after(async () => { await worker?.stop(); });

test("browser revisions describe the returned content and remain stable until an edit", async () => {
  const created = await create({ title: "Stable revision", globalScore: 8.5 });
  const firstRead = await read(created.id);
  assert.equal(firstRead.revision, created.revision);
  assert.equal((await read(created.id)).revision, created.revision);
  const edited = await api("POST", { id: created.id, expectedRevision: created.revision, note: "new note" });
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
  assert.equal(edited.body.subject.note, "new note");
  assert.equal(edited.body.subject.progress, 3);
  assert.notEqual(edited.body.subject.revision, created.revision);
  assert.equal((await read(created.id)).revision, edited.body.subject.revision);
});

test("opening a detail reads only the requested owned record", async () => {
  const created = await create({ title: "Detail read" });
  const result = await api("GET", undefined, `/api/media?id=${created.id}`);
  assert.equal(result.status, 200);
  assert.equal(result.body.subjects.length, 1);
  assert.equal(result.body.subjects[0].id, created.id);
  assert.equal(result.body.subjects[0].revision, created.revision);
  assert.deepEqual((await api("GET", undefined, "/api/media?id=999999999")).body.subjects, []);
  assert.equal((await api("GET", undefined, "/api/media?id=invalid")).status, 400);
});

test("browser cover adjustments persist on media and devices and survive an unrelated edit", async () => {
  const framing = { coverZoom: 25, coverPositionX: 50, coverPositionY: 50, coverOffsetX: -17.53, coverOffsetY: 50 };
  const media = await create({ metadata: framing });
  await api("POST", { id: media.id, expectedRevision: media.revision, note: "Updated note" });
  const reread = await read(media.id);
  for (const [key, value] of Object.entries(framing)) assert.equal(reread.metadata[key], value, key);

  const deviceFraming = { ...framing, coverZoom: 500, coverOffsetY: 4.25 };
  const created = await api("POST", { name: "Framed device", ...deviceFraming }, "/api/devices");
  assert.equal(created.status, 200);
  const id = created.body.device.id;
  assert.equal((await api("POST", { id, name: "Missing version" }, "/api/devices")).status, 409);
  const edit = await api("POST", { id, expectedUpdatedAt: Date.parse(created.body.device.updatedAt), name: "New device name" }, "/api/devices");
  assert.equal(edit.status, 200);
  const saved = (await api("GET", undefined, "/api/devices")).body.devices.find((device) => device.id === id);
  for (const [key, value] of Object.entries(deviceFraming)) assert.equal(saved[key], value, key);
});

test("same-timestamp server edits invalidate old browser updates without overwriting them", async () => {
  const original = await create({ title: "Server update", note: "old" });
  await sql([`UPDATE user_subjects SET note='Agent note' WHERE id=${original.id} AND user_key='${owner}'`]);
  const remote = await read(original.id);
  assert.equal(remote.updatedAt, original.updatedAt);
  assert.notEqual(remote.revision, original.revision);
  conflict(await api("POST", { id: original.id, expectedRevision: original.revision, title: "stale title", note: "old" }));
  const after = await read(original.id);
  assert.equal(after.title, "Server update");
  assert.equal(after.note, "Agent note");
  assert.equal(after.revision, remote.revision);
});

test("an Agent image appended in the same millisecond survives stale title, score, and image-list saves", async () => {
  const imageA = "/api/media-assets?v=conflict_image_A_0001";
  const imageB = "/api/media-assets?v=conflict_image_B_0001";
  await asset(imageA, true);
  await asset(imageB, true);
  const original = await create({ mediaType: "visual", title: "Append race", images: [{ thumbnail: imageA, isCover: true }] });
  await sql([`INSERT INTO user_subject_images (user_key,subject_id,thumbnail,sort_order,is_cover,created_at,updated_at) VALUES ('${owner}',${original.id},'${imageB}',1,0,${original.updatedAt},${original.updatedAt})`]);
  const remote = await read(original.id);
  assert.equal(remote.updatedAt, original.updatedAt);
  assert.equal(remote.images.length, 2);
  assert.notEqual(remote.revision, original.revision);
  for (const edit of [{ title: "stale title" }, { score: 9 }, { title: "stale title", images: original.images }]) {
    conflict(await api("POST", { id: original.id, expectedRevision: original.revision, ...edit }));
    assert.equal(await asset(imageB), true);
  }
  const unchanged = await read(original.id);
  assert.equal(unchanged.title, "Append race");
  assert.deepEqual(unchanged.images.map((image) => image.thumbnail), [imageA, imageB]);
  const refreshed = await api("POST", { id: original.id, expectedRevision: unchanged.revision, title: "Fresh title" });
  assert.equal(refreshed.status, 200, JSON.stringify(refreshed.body));
  assert.deepEqual(refreshed.body.subject.images.map((image) => image.thumbnail), [imageA, imageB]);
  assert.equal(await asset(imageB), true);
});

test("browser single-field writes also require a revision and preserve unrelated gallery images", async () => {
  const original = await create({ mediaType: "visual", title: "Legacy browser", images: [{ thumbnail: "/test/legacy-A.webp" }, { thumbnail: "/test/legacy-B.webp" }] });
  conflict(await api("POST", { id: original.id, title: "unsafe legacy", images: [original.images[0]] }));
  conflict(await api("POST", { id: original.id, note: "missing revision" }));
  const edited = await api("POST", { id: original.id, expectedRevision: original.revision, note: "compatible partial edit" });
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
  assert.equal(edited.body.subject.title, "Legacy browser");
  assert.equal(edited.body.subject.note, "compatible partial edit");
  assert.equal(edited.body.subject.images.length, 2);
});

test("fresh explicit gallery edits reorder and delete images and clean only the removed asset", async () => {
  const imageA = "/api/media-assets?v=legitimate_image_A_0001";
  const imageB = "/api/media-assets?v=legitimate_image_B_0001";
  await asset(imageA, true);
  await asset(imageB, true);
  const original = await create({ mediaType: "visual", images: [{ thumbnail: imageA, isCover: true }, { thumbnail: imageB }] });
  const reordered = await api("POST", {
    id: original.id, expectedRevision: original.revision,
    images: [...original.images].reverse().map((image, index) => ({ ...image, isCover: index === 0 })),
  });
  assert.equal(reordered.status, 200, JSON.stringify(reordered.body));
  assert.deepEqual(reordered.body.subject.images.map((image) => image.thumbnail), [imageB, imageA]);
  assert.equal(reordered.body.subject.thumbnail, imageB);
  const removed = await api("POST", {
    id: original.id, expectedRevision: reordered.body.subject.revision,
    images: [reordered.body.subject.images[1]],
  });
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  assert.deepEqual(removed.body.subject.images.map((image) => image.thumbnail), [imageA]);
  assert.equal(removed.body.subject.thumbnail, imageA);
  assert.equal(await asset(imageA), true);
  assert.equal(await asset(imageB), false);
});

test("concurrent writes with the same revision commit exactly once", async () => {
  const original = await create({ title: "Concurrent writers", note: "baseline" });
  const results = await Promise.all(Array.from({ length: 4 }, (_, index) => api("POST", {
    id: original.id, expectedRevision: original.revision, note: `writer-${index}`,
  })));
  const successful = results.filter((result) => result.status === 200);
  assert.equal(successful.length, 1, JSON.stringify(results));
  for (const result of results.filter((result) => result.status !== 200)) conflict(result);
  const stored = await read(original.id);
  assert.equal(stored.note, successful[0].body.subject.note);
  assert.equal(stored.revision, successful[0].body.subject.revision);
});

test("the transactional guard rejects an image appended after the update snapshot was already read", async () => {
  const original = await create({ mediaType: "visual", title: "Guard boundary", images: [{ thumbnail: "/test/guard-A.webp" }] });
  const result = await api("POST", { id: original.id, imageUrl: "/test/guard-B.webp" }, "/__test/stale-snapshot");
  conflict(result);
  const stored = await read(original.id);
  assert.equal(stored.title, "Guard boundary");
  assert.deepEqual(stored.images.map((image) => image.thumbnail), ["/test/guard-A.webp", "/test/guard-B.webp"]);
  assert.equal(stored.updatedAt, original.updatedAt);
});

test("a full 60-image gallery supports versioned reorder and deletion within D1 parameter limits", async () => {
  const original = await create({ mediaType: "visual", title: "Sixty images", images: Array.from({ length: 60 }, (_, index) => ({ thumbnail: `/test/sixty-${index}.webp` })) });
  assert.equal(original.images.length, 60);
  const reordered = await api("POST", {
    id: original.id, expectedRevision: original.revision,
    images: [...original.images].reverse().map((image, index) => ({ ...image, isCover: index === 0 })),
  });
  assert.equal(reordered.status, 200, JSON.stringify(reordered.body));
  assert.equal(reordered.body.subject.images.length, 60);
  assert.equal(reordered.body.subject.images[0].thumbnail, "/test/sixty-59.webp");
  const reduced = await api("POST", { id: original.id, expectedRevision: reordered.body.subject.revision, images: [reordered.body.subject.images[0]] });
  assert.equal(reduced.status, 200, JSON.stringify(reduced.body));
  assert.equal(reduced.body.subject.images.length, 1);
});

test("revisions do not grant access to another owner's media", async () => {
  await sql(["INSERT INTO user_subjects (id,user_key,type,title,updated_at) VALUES (900001,'another-owner','visual','Private',1)"]);
  assert.equal(await read(900001), undefined);
  const own = await create();
  const result = await api("POST", { id: 900001, expectedRevision: own.revision, title: "Unauthorized" });
  assert.equal(result.status, 404);
  const [row] = await sql(["SELECT title FROM user_subjects WHERE id=900001"]);
  assert.equal(row.results[0].title, "Private");
});

test("browser and Agent gallery edits omit ratings and leave historical values untouched", async () => {
  const created = await create({
    mediaType: "visual", title: "No gallery ratings", score: 9, globalScore: 8.5,
    images: [{ thumbnail: "/test/no-rating.webp" }],
  });
  const assertUnrated = (subject) => {
    assert.equal("score" in subject, false);
    assert.equal("globalScore" in subject, false);
    assert.equal(subject.images[0].thumbnail, "/test/no-rating.webp");
  };
  const scores = async () => (await sql([`SELECT score, global_score FROM user_subjects WHERE id=${created.id}`]))[0].results[0];
  assertUnrated(created);
  assert.deepEqual(await scores(), { score: null, global_score: null });
  await sql([`UPDATE user_subjects SET score=8, global_score=7.5 WHERE id=${created.id}`]);
  const legacy = await read(created.id);
  assertUnrated(legacy);
  const browser = await api("POST", {
    id: created.id, expectedRevision: legacy.revision, note: "Browser edit", score: 5, globalScore: null,
  });
  assert.equal(browser.status, 200, JSON.stringify(browser.body));
  assert.equal(browser.body.subject.note, "Browser edit");
  assertUnrated(browser.body.subject);
  assert.deepEqual(await scores(), { score: 8, global_score: 7.5 });
  const agent = await api("PATCH", { id: created.id, expectedRevision: browser.body.subject.revision, author: "Agent edit", score: null, globalScore: 6 }, "/api/agent/gallery", {
    authorization: "Bearer media-conflicts-nova", "Idempotency-Key": "gallery-without-ratings",
  });
  assert.equal(agent.status, 200, JSON.stringify(agent.body));
  assert.equal(agent.body.gallery.author, "Agent edit");
  assertUnrated(agent.body.gallery);
  assert.deepEqual(await scores(), { score: 8, global_score: 7.5 });

  const anime = await create({ score: 7, globalScore: 8.5 });
  assert.equal(anime.score, 7);
  assert.equal(anime.globalScore, 8.5);
});

test("Agent gallery writes remain compatible with their independent authorization and idempotency contract", async () => {
  const result = await api("POST", { title: "Agent gallery", images: [{ thumbnail: "/test/agent.webp" }] }, "/api/agent/gallery", {
    authorization: "Bearer media-conflicts-nova", "Idempotency-Key": "agent-gallery-create",
  });
  assert.equal(result.status, 201, JSON.stringify(result.body));
  const updated = await api("PATCH", { id: result.body.gallery.id, expectedRevision: result.body.gallery.revision, title: "Agent updated" }, "/api/agent/gallery", {
    authorization: "Bearer media-conflicts-nova", "Idempotency-Key": "agent-gallery-update",
  });
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  assert.equal(updated.body.gallery.title, "Agent updated");
});

test("browser creation retries replay the original receipt without creating another record", async () => {
  const body = { mediaType: "anime", title: "Lost browser response", idempotencyKey: "browser-lost-response", total: 12, progress: 0 };
  const first = await api("POST", body);
  assert.equal(first.status, 201, JSON.stringify(first.body));
  const replay = await api("POST", { progress: 0, total: 12, idempotencyKey: body.idempotencyKey, title: body.title, mediaType: "anime" });
  assert.equal(replay.status, 201, JSON.stringify(replay.body));
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.body, first.body);
  const [count] = await sql([`SELECT count(*) AS count FROM user_subjects WHERE user_key='${owner}' AND title='Lost browser response'`]);
  assert.equal(count.results[0].count, 1);

  const changed = await api("POST", { ...body, title: "Changed retry content" });
  assert.equal(changed.status, 409, JSON.stringify(changed.body));
  assert.equal(changed.body.code, "idempotency_conflict");
  assert.equal((await read(first.body.subject.id)).title, body.title);
});

test("concurrent browser creates with one key commit only once", async () => {
  const body = { mediaType: "anime", title: "Concurrent browser create", idempotencyKey: "browser-concurrent-create" };
  const results = await Promise.all(Array.from({ length: 4 }, () => api("POST", body)));
  assert.ok(results.some((result) => result.status === 201), JSON.stringify(results));
  for (const result of results) {
    assert.ok([201, 409].includes(result.status), JSON.stringify(result));
    if (result.status === 409) assert.equal(result.body.code, "operation_pending");
  }
  const [count] = await sql([`SELECT count(*) AS count FROM user_subjects WHERE user_key='${owner}' AND title='Concurrent browser create'`]);
  assert.equal(count.results[0].count, 1);
  const replay = await api("POST", body);
  assert.equal(replay.status, 201, JSON.stringify(replay.body));
  assert.equal(replay.replayed, true);
});

test("replaying a browser create after deletion never recreates the deleted record", async () => {
  const body = { mediaType: "anime", title: "Deleted create receipt", idempotencyKey: "browser-deleted-receipt" };
  const created = await api("POST", body);
  assert.equal(created.status, 201);
  assert.equal((await api("DELETE", undefined, `/api/media?id=${created.body.subject.id}`)).status, 200);
  const replay = await api("POST", body);
  assert.equal(replay.status, 409);
  assert.equal(replay.body.code, "operation_resource_missing");
  assert.equal(replay.replayed, true);
  assert.equal(await read(created.body.subject.id), undefined);
  const [count] = await sql([`SELECT count(*) AS count FROM user_subjects WHERE user_key='${owner}' AND title='Deleted create receipt'`]);
  assert.equal(count.results[0].count, 0);
});

test("browser and Agent idempotency scopes remain independent and caller fields cannot select identity", async () => {
  const key = "shared-browser-agent-key";
  const browser = await api("POST", { mediaType: "visual", title: "Browser identity", idempotencyKey: key, agent: "nova", source: "openclaw" });
  assert.equal(browser.status, 201, JSON.stringify(browser.body));
  const agent = await api("POST", { title: "Agent identity", images: [{ thumbnail: "/test/agent-identity.webp" }] }, "/api/agent/gallery", {
    authorization: "Bearer media-conflicts-nova", "Idempotency-Key": key,
  });
  assert.equal(agent.status, 201, JSON.stringify(agent.body));
  assert.notEqual(browser.body.subject.id, agent.body.gallery.id);
  const [operations] = await sql([`SELECT agent,source FROM agent_operations WHERE user_key='${owner}' AND idempotency_key='${key}' ORDER BY agent`]);
  assert.deepEqual(operations.results, [{ agent: "browser", source: "browser" }, { agent: "nova", source: "openclaw" }]);
});

test("an uncertain receipt write leaves a pending reservation and cannot create another record", async () => {
  const body = { mediaType: "anime", title: "Uncertain browser receipt", idempotencyKey: "browser-uncertain-receipt" };
  await sql([`CREATE TRIGGER fail_browser_receipt BEFORE UPDATE ON agent_operations WHEN NEW.agent='browser' AND NEW.idempotency_key='browser-uncertain-receipt' AND NEW.status_code=201 BEGIN SELECT RAISE(ABORT,'simulated receipt failure'); END`]);
  const failed = await api("POST", body);
  assert.equal(failed.status, 503, JSON.stringify(failed.body));
  assert.equal(failed.body.code, "operation_outcome_unknown");
  await sql(["DROP TRIGGER fail_browser_receipt"]);
  const retried = await api("POST", body);
  assert.equal(retried.status, 409, JSON.stringify(retried.body));
  assert.equal(retried.body.code, "operation_pending");
  const [count, operation] = await sql([
    `SELECT count(*) AS count FROM user_subjects WHERE user_key='${owner}' AND title='Uncertain browser receipt'`,
    `SELECT status_code FROM agent_operations WHERE user_key='${owner}' AND agent='browser' AND idempotency_key='browser-uncertain-receipt'`,
  ]);
  assert.equal(count.results[0].count, 1);
  assert.equal(operation.results[0].status_code, 102);
});


test("removing a gallery preserves its image when a media or device still references it", async () => {
  const urls = ["shared_media_cover_0001", "shared_device_cover_0001", "shared_device_receipt_0001", "shared_movie_backdrop_0001"].map((version) => `/api/media-assets?v=${version}`);
  for (const url of urls) await asset(url, true);
  const gallery = await create({ mediaType: "visual", images: urls.map((thumbnail) => ({ thumbnail })) });
  await create({ mediaType: "music", image: urls[0] });
  await create({ mediaType: "movie", metadata: { backdropImage: urls[3] } });
  const device = await api("POST", { name: "Shared artwork", coverImage: urls[1], receiptImage: urls[2] }, "/api/devices");
  assert.equal(device.status, 200);
  const deleted = await api("DELETE", undefined, `/api/media?id=${gallery.id}`);
  assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
  for (const url of urls) assert.equal(await asset(url), true);
});

test("cleanup retains URL aliases in notes, links, reviews and paginated recovery snapshots", async () => {
  const urls = Array.from({ length: 9 }, (_, i) => "/api/media-assets?v=shared_legacy_reference_0" + i);
  for (const url of urls) await asset(url, true);
  const parent = await create({ title: "Shared notes" });
  await sql([
    `UPDATE user_subjects SET metadata='not-json',note='[see](${urls[0]}&ref=alt)',thumbnail='${urls[1]}' WHERE id=${parent.id}`,
    `INSERT INTO user_devices(user_key,name,category,review,updated_at)
       VALUES ('${owner}','photo','audio','Review ${urls[2]}.',1)`,
    `INSERT INTO media_storage_links(user_key,media_id,provider,note,url,path,created_at,updated_at)
       VALUES ('${owner}',${parent.id},'local','${urls[3]}','${urls[4]}','${urls[5]}',1,1)`,
    `WITH RECURSIVE s(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM s WHERE i<26)
       INSERT INTO agent_operations(user_key,agent,idempotency_key,resource,action,status_code,created_at,deletion_snapshot)
       SELECT '${owner}','nova','cleanup-page-'||i,'media','delete',200,1,
         json_object('subject',json_object('thumbnail', CASE WHEN i=26 THEN '${urls[6]}' ELSE '/api/other' END)) FROM s`,
    `INSERT INTO user_subjects(user_key,type,title,note,updated_at) VALUES('other-owner','anime','Private','${urls[7]}',1)`,
  ]);
  try {
    assert.equal((await api("POST", urls, "/__test/cleanup")).status, 200);
    for (const [i, url] of urls.entries()) assert.equal(await asset(url), i < 7, "reference " + i);
    await asset(urls[8], true);
    await sql(["UPDATE agent_operations SET deletion_snapshot='{bad /api/' WHERE idempotency_key='cleanup-page-1'"]);
    await api("POST", [urls[8]], "/__test/cleanup");
    assert.equal(await asset(urls[8]), true, "retain files when a recovery snapshot cannot be checked");
  } finally {
    await sql([
      "DELETE FROM agent_operations WHERE idempotency_key LIKE 'cleanup-page-%'",
      `DELETE FROM user_subjects WHERE id=${parent.id}`,
    ]);
  }
});

test("cleanup batches large asset lists and deletes only assets without current references", async () => {
  const urls = Array.from({ length: 190 }, (_, index) => `/api/media-assets?v=cleanup_batch_image_${String(index).padStart(4, "0")}`);
  await asset(urls[0], true);
  await asset(urls[189], true);
  await create({ mediaType: "music", image: urls[189] });
  const result = await api("POST", urls, "/__test/cleanup");
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(await asset(urls[0]), false);
  assert.equal(await asset(urls[189]), true);
});

test("nested video metadata patches are not overwritten by stored legacy aliases", async () => {
  const video = await create({ mediaType: "video", metadata: { platform: "old", creator: "original", duration: "1:00" } });
  const edited = await api("POST", { id: video.id, expectedRevision: video.revision, metadata: { platform: "new", creator: "updated" } });
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
  assert.equal(edited.body.subject.metadata.platform, "new");
  assert.equal(edited.body.subject.metadata.creator, "updated");
  assert.equal(edited.body.subject.metadata.duration, "1:00");
  const alias = await api("POST", { id: video.id, expectedRevision: edited.body.subject.revision, platform: "explicit alias" });
  assert.equal(alias.status, 200);
  assert.equal(alias.body.subject.metadata.platform, "explicit alias");
});

test("device prices distinguish missing values from an explicit zero", async () => {
  for (const price of [null, "", "  ", undefined, 0, "0", 1.25]) {
    const result = await api("POST", { name: "Price semantics", price }, "/api/devices");
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.device.price, price === 0 || price === "0" ? 0 : price === 1.25 ? 1.25 : null);
  }
  const priced = await api("POST", { name: "Clear price", price: 128 }, "/api/devices");
  const cleared = await api("POST", { id: priced.body.device.id, expectedUpdatedAt: Date.parse(priced.body.device.updatedAt), name: "Clear price", price: null }, "/api/devices");
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.device.price, null);
  for (const body of [null, [], "invalid"]) {
    assert.equal((await api("POST", body, "/api/devices")).status, 400);
  }
});

test("device creates replay one committed result, reject changed input, and never resurrect deleted records", async () => {
  const body = { name: "Retry-safe device", price: 128, idempotencyKey: "browser-device-retry" };
  const original = await api("POST", body, "/api/devices");
  assert.equal(original.status, 200, JSON.stringify(original.body));
  const replay = await api("POST", body, "/api/devices");
  assert.equal(replay.status, 200);
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.body, original.body);
  const changed = await api("POST", { ...body, price: 256 }, "/api/devices");
  assert.equal(changed.status, 409);
  assert.equal(changed.body.code, "idempotency_conflict");
  const [count] = await sql(["SELECT count(*) AS count FROM user_devices WHERE name='Retry-safe device'"]);
  assert.equal(count.results[0].count, 1);
  assert.equal((await api("DELETE", undefined, `/api/devices?id=${original.body.device.id}`)).status, 200);
  const missing = await api("POST", body, "/api/devices");
  assert.equal(missing.status, 409);
  assert.equal(missing.body.code, "operation_resource_missing");
});

test("concurrent device create retries share one reservation", async () => {
  const body = { name: "Concurrent device", idempotencyKey: "browser-device-concurrent" };
  const results = await Promise.all(Array.from({ length: 4 }, () => api("POST", body, "/api/devices")));
  assert.ok(results.some((result) => result.status === 200), JSON.stringify(results));
  for (const result of results) assert.ok(result.status === 200 || result.status === 409 && result.body.code === "operation_pending", JSON.stringify(result));
  const [count] = await sql(["SELECT count(*) AS count FROM user_devices WHERE name='Concurrent device'"]);
  assert.equal(count.results[0].count, 1);
  const replay = await api("POST", body, "/api/devices");
  assert.equal(replay.status, 200);
  assert.equal(replay.replayed, true);
});


test("a device receipt failure preserves the reservation instead of duplicating the committed device", async () => {
  const body = { name: "Uncertain device receipt", idempotencyKey: "device-uncertain-receipt" };
  await sql(["CREATE TRIGGER fail_device_receipt BEFORE UPDATE ON agent_operations WHEN NEW.agent='browser' AND NEW.idempotency_key='device-uncertain-receipt' AND NEW.status_code=200 BEGIN SELECT RAISE(ABORT,'simulated receipt failure'); END"]);
  const failed = await api("POST", body, "/api/devices");
  assert.equal(failed.status, 503, JSON.stringify(failed.body));
  assert.equal(failed.body.code, "operation_outcome_unknown");
  await sql(["DROP TRIGGER fail_device_receipt"]);
  const retried = await api("POST", body, "/api/devices");
  assert.equal(retried.status, 409, JSON.stringify(retried.body));
  assert.equal(retried.body.code, "operation_pending");
  const [count] = await sql(["SELECT count(*) AS count FROM user_devices WHERE name='Uncertain device receipt'"]);
  assert.equal(count.results[0].count, 1);
});

test("bulk library snapshots match individual reads and keep links scoped to the owner", async () => {
  const gallery = await create({ mediaType: "visual", title: "Library gallery", images: [{ url: "/api/media-assets?v=bulk_item", isCover: true }] });
  await sql([
    `INSERT INTO media_storage_links (user_key,media_id,provider,path,created_at,updated_at) VALUES ('${owner}',${gallery.id},'local','/visible',1,1), ('other-owner',${gallery.id},'local','/unrelated',1,1)`,
    `WITH RECURSIVE seq(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM seq WHERE x<185)
      INSERT INTO user_subjects (user_key,type,title,updated_at) SELECT '${owner}','anime','bulk-'||x,100+x FROM seq`,
  ]);
  const all = await api();
  assert.equal(all.status, 200);
  assert.match(all.timing, /^d1;dur=\d+\.\d$/);
  assert.equal(all.body.subjects.filter(item => item.title.startsWith("bulk-")).length, 185);
  const filtered = await api("GET", undefined, "/api/media?q=bulk-");
  assert.equal(filtered.status, 200);
  assert.equal(filtered.timing, null);
  assert.deepEqual(filtered.body.subjects, all.body.subjects.filter(item => item.title.startsWith("bulk-")));
  const row = all.body.subjects.find(item => item.id === gallery.id);
  const byType = await api("GET", undefined, "/api/media?type=visual");
  assert.deepEqual(byType.body.subjects.find(item => item.id === gallery.id), row);
  assert.deepEqual(row, (await api("GET", undefined, `/api/media?id=${gallery.id}`)).body.subjects[0]);
  assert.deepEqual(row.storageLinks.map(link => link.path), ["/visible"]);
  assert.equal(row.revision, gallery.revision);
  assert.equal(row.images[0].isCover, true);
  const [plan] = await sql(["EXPLAIN QUERY PLAN SELECT id FROM user_subjects WHERE user_key='media-conflicts-owner' ORDER BY updated_at DESC"]);
  assert.ok(plan.results.some(row => row.detail.includes("user_subjects_user_updated_idx")));
  assert.ok(!plan.results.some(row => row.detail.includes("TEMP B-TREE")));
});

test("compact library reads preserve complete forms, revisions, zeroes and opt-in scope", async () => {
  const item = await create({
    title: "Compact library", tags: ["preserved"], metadata: {
      calendarTracking: false, coverPositionX: 0, coverOffsetY: 0, overviewOverride: true,
      overview: "manual", actors: ["one", "two"], identifiers: { external: "abc" }, sources: { title: "manual" },
    },
  });
  const gallery = await create({
    title: "Compact gallery", mediaType: "visual", images: [
      { url: "/api/media-assets?v=compact-gallery-item-one", imageHash: "e".repeat(64), width: 800, height: 500 },
      { url: "/api/media-assets?v=compact-gallery-item-two", imageHash: "f".repeat(64), isCover: true },
    ],
  });
  await create({ title: "Compact video", mediaType: "video", platform: "Web", duration: "04:20", creator: "Artist" });
  const full = await api();
  const compact = await api("GET", undefined, "/api/media?view=library");
  assert.equal(compact.status, 200);
  assert.deepEqual(compact.body.stats, full.body.stats);
  assert.ok(JSON.stringify(compact.body).length < JSON.stringify(full.body).length);
  const expected = full.body.subjects.map(normalizeLoadedAnime);
  const actual = compact.body.subjects.map(normalizeLoadedAnime);
  assert.deepEqual(actual, expected);
  const save = row => mediaPayload(row, row.id);
  assert.deepEqual(actual.map(save), expected.map(save));
  const row = compact.body.subjects.find(subject => subject.id === item.id);
  assert.equal(row.revision, item.revision);
  assert.equal(row.metadata.calendarTracking, false);
  assert.equal(row.metadata.coverPositionX, 0);
  assert.equal(row.metadata.coverOffsetY, 0);
  assert.equal(row.metadata.overviewOverride, true);
  assert.equal(actual.find(subject => subject.id === gallery.id).images.length, 2);
  for (const filter of ["id=" + gallery.id, "type=visual", "q=Compact"]) {
    const single = await api("GET", undefined, "/api/media?" + filter);
    assert.deepEqual((await api("GET", undefined, "/api/media?view=library&" + filter)).body, single.body);
  }
  const edit = { id: row.id, expectedRevision: row.revision, note: "verified revision" };
  assert.equal((await api("POST", edit)).status, 200);
  conflict(await api("POST", { ...edit, note: "stale edit" }));
  assert.equal((await read(row.id)).note, "verified revision");
});

test("unversioned browser forms and stale Agent patches cannot roll back manual edits", async () => {
  const first = await create({ note: "old", score: 6, tags: ["old"] });
  const headers = { authorization: "Bearer media-conflicts-nova" };
  const agent = await api("GET", undefined, "/api/agent/media?id=" + first.id, headers);
  assert.equal(agent.body.subject.revision, first.revision);
  assert.equal(agent.body.subject.snapshot, undefined);
  const saved = await api("POST", { id: first.id, expectedRevision: first.revision, note: "manual", score: 9, tags: ["manual"] });
  assert.equal(saved.status, 200);
  conflict(await api("POST", { id: first.id, title: first.title, note: "old", tags: ["old"] }));
  const stale = await api("PATCH", { id: first.id, expectedRevision: first.revision, note: "old" }, "/api/agent/media",
    { ...headers, "Idempotency-Key": "stale-review" });
  assert.equal(stale.status, 409);
  const current = await read(first.id);
  assert.equal(current.note, "manual");
  assert.equal(current.score, 9);
  assert.deepEqual(current.tags, ["manual"]);
});

test("failed child creation and failed parent deletion leave no partial gallery", async () => {
  await sql(["CREATE TRIGGER fail_child BEFORE INSERT ON user_subject_images WHEN NEW.thumbnail='/test/fail' BEGIN SELECT RAISE(ABORT,'fixture'); END"]);
  const failed = await api("POST", { title: "Rollback fixture", mediaType: "visual", images: ["/test/ok", "/test/fail"] });
  assert.ok(failed.status >= 400);
  await sql(["DROP TRIGGER fail_child"]);
  assert.equal((await api()).body.subjects.some(item => item.title === "Rollback fixture"), false);
  const gallery = await create({ mediaType: "visual", images: ["/test/a", "/test/b"] });
  await sql([`CREATE TRIGGER fail_parent BEFORE DELETE ON user_subjects WHEN OLD.id=${gallery.id} BEGIN SELECT RAISE(ABORT,'fixture'); END`]);
  try {
    for (const route of ["media", "agent/gallery", "agent/media"]) {
      const result = await api("DELETE", undefined, "/api/" + route + "?id=" + gallery.id,
        route === "media" ? {} : { authorization: "Bearer media-conflicts-nova", "Idempotency-Key": "rollback-" + route.split("/").pop() });
      assert.equal(result.status, 500);
      assert.equal((await read(gallery.id)).images.length, 2);
    }
  } finally { await sql(["DROP TRIGGER fail_parent"]); }
});

test("Agent deletion snapshots stay private and expired keys cannot execute twice", async () => {
  const item = await create({ mediaType: "visual", note: "fixture-private", images: ["/test/snap"] });
  const path = "/api/agent/media?id=" + item.id;
  const headers = { authorization: "Bearer media-conflicts-nova", "Idempotency-Key": "snapshot-check" };
  const removed = await api("DELETE", undefined, path, headers);
  assert.equal(removed.status, 200);
  assert.doesNotMatch(JSON.stringify(removed.body), /fixture-private/);
  const [results] = await sql(["SELECT deletion_snapshot FROM agent_operations WHERE idempotency_key='snapshot-check'"]);
  const snap = JSON.parse(results.results[0].deletion_snapshot);
  assert.equal(snap.subject.note, "fixture-private");
  assert.equal(snap.images[0].thumbnail, "/test/snap");
  await sql([`UPDATE agent_operations SET response_json='{"code":"receipt_expired","retryable":false}', deletion_snapshot=NULL WHERE idempotency_key='snapshot-check'`]);
  assert.equal((await api("DELETE", undefined, path, headers)).body.code, "receipt_expired");
});
