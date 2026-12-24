import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import wrangler from "wrangler";

const { unstable_splitSqlQuery: splitSqlQuery, unstable_dev } = wrangler;
let worker;
let cookie;
async function api(path, method = "GET", body) {
  const response = await worker.fetch(path, {
    method, headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() };
}
async function setup(path, body) {
  const result = await api(path, "POST", body);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return result.body;
}
const sql = (statements) => setup("/__test/sql", statements);
const query = (statement) => setup("/__test/query", { statement });

before(async () => {
  worker = await unstable_dev("tests/fixtures/preferences-sync-worker.mjs", {
    config: "tests/fixtures/preferences-sync-wrangler.jsonc", envFiles: ["tests/fixtures/.env.test"], persist: false, local: true, logLevel: "error",
    experimental: { disableExperimentalWarning: true, disableDevRegistry: true, showInteractiveDevSession: false, testMode: true, watch: false },
  });
  for (const name of (await readdir("drizzle")).filter((name) => name.endsWith(".sql")).sort()) {
    await sql(splitSqlQuery(await readFile(`drizzle/${name}`, "utf8")));
  }
  const response = await worker.fetch("/__test/setup", { method: "POST" });
  assert.equal(response.status, 200, await response.text());
  cookie = response.headers.get("set-cookie").split(";")[0];
});
after(async () => { await worker?.stop(); });

test("empty and unknown-only preference requests do not create a default row", async () => {
  assert.equal((await api("/api/state")).body.state, null);
  await setup("/api/state", {});
  await setup("/api/state", { anime: [{ title: "must not be stored" }], userKey: "other" });
  assert.equal((await api("/api/state")).body.state, null);
});

test("only confirmed alias writes initialize their column and stale or foreign sessions cannot replace it", async () => {
  const path = "/api/state";
  const read = async () => (await api(path)).body;
  const owner = "preferences-sync-test-owner";
  const { tagAliasesRevision } = await read();
  assert.match(tagAliasesRevision, /^[a-f0-9]{64}$/);
  const save = (tagAliases, expectedTagAliasesRevision = tagAliasesRevision, extra = {}) =>
    api(path, "POST", { tagAliases, expectedTagAliasesRevision, ...extra });
  for (const invalid of [null, [], {}, { "": "x" }, { x: " x" }, { x: "x" }, { x: 1 }, { x: [] },
    { x: "y".repeat(81) }, JSON.parse('{"__proto__":{"polluted":true}}'),
    Object.fromEntries(Array.from({ length: 301 }, (_, i) => [String(i), "label"]))]) {
    assert.equal((await save(invalid)).status, 400);
  }
  assert.equal((await api(path, "POST", { tagAliases: { x: "y" } })).status, 409);
  assert.equal((await read()).state, null);
  const aliases = JSON.parse('{"__proto__":"原型","constructor":"构造","token":"标签","角色":"人物"}');
  const initial = await save(aliases);
  assert.equal(initial.status, 200, JSON.stringify(initial.body));
  const revision = initial.body.tagAliasesRevision;
  assert.notEqual(revision, tagAliasesRevision);
  assert.deepEqual((await read()).state.tagAliases, aliases);
  await setup(path, { font: "serif", hidden: ["角色"], pinned: ["人物"] });
  assert.equal((await read()).tagAliasesRevision, revision);
  assert.deepEqual((await read()).state.tagAliases, aliases);
  assert.equal((await save({ stale: "older" }, tagAliasesRevision, { font: "round" })).status, 409);
  assert.equal((await read()).state.font, "serif");
  const { createHash, randomUUID } = await import("node:crypto");
  const value = randomUUID();
  const hash = createHash("sha256").update(value).digest("hex");
  const now = Date.now();
  await sql([`INSERT INTO admin_sessions(session_token_hash,created_at,last_used_at,expires_at) VALUES('${hash}',${now},${now},${now + 60000})`]);
  const firstCookie = cookie;
  try {
    cookie = "__Host-yuexiaji_session=" + value;
    const other = await read();
    assert.notEqual(other.tagAliasesRevision, revision);
    assert.deepEqual(other.state.tagAliases, aliases);
    assert.equal((await save({ x: "new" }, revision)).status, 409);
  } finally {
    cookie = firstCookie;
    await sql([`DELETE FROM admin_sessions WHERE session_token_hash='${hash}'`]);
  }
  const results = await Promise.all(["A", "B"].map(label => save({ x: label }, revision)));
  assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
  const winner = await read();
  assert.deepEqual(winner.state.tagAliases, { x: results[0].status === 200 ? "A" : "B" });
  assert.equal((await save({}, winner.tagAliasesRevision)).status, 400);
  assert.equal((await save({}, winner.tagAliasesRevision, { clearTagAliases: true })).status, 200);
  const cleared = await read();
  assert.deepEqual(cleared.state.tagAliases, {});
  assert.notEqual(cleared.tagAliasesRevision, tagAliasesRevision);
  assert.equal((await save(aliases)).status, 409);
  await sql(["UPDATE user_state SET tag_aliases_json='invalid' WHERE user_key='" + owner + "'"]);
  assert.equal((await api(path)).status, 500);
  await sql(["DELETE FROM user_state WHERE user_key='" + owner + "'"]);
  assert.equal((await save(aliases, cleared.tagAliasesRevision)).status, 409);
  assert.equal((await read()).state, null);
});

test("first partial preference write initializes defaults and rejects invalid bodies", async () => {
  for (const body of [null, [], "invalid"]) assert.equal((await api("/api/state", "POST", body)).status, 400);
  await setup("/api/state", { font: "serif" });
  const { state } = (await api("/api/state")).body;
  assert.equal(state.font, "serif");
  assert.equal(state.tagAliases, null);
  assert.equal(state.primaryColor, "#66CCFF");
  assert.deepEqual(state.collections, []);
});

test("background framing is bounded, independent of the file and retained on partial updates", async () => {
  const original = { coverZoom: 175, coverOffsetX: -9.25, coverOffsetY: 17, mirrorX: true, mirrorY: false };
  await setup("/api/state", { backgroundVersion: 123, backgroundTransform: original });
  await setup("/api/state", { softness: 60 });
  const saved = (await api("/api/state")).body.state;
  assert.equal(saved.backgroundVersion, 123);
  assert.deepEqual(saved.backgroundTransform, original);
  await setup("/api/state", { backgroundTransform: { coverZoom: 900, coverOffsetX: -500, coverOffsetY: {}, mirrorX: "true", mirrorY: true, extra: "ignore" } });
  const clamped = (await api("/api/state")).body.state;
  assert.deepEqual(clamped.backgroundTransform, { coverZoom: 500, coverOffsetX: -50, coverOffsetY: 0, mirrorX: false, mirrorY: true });
  assert.equal(clamped.backgroundVersion, 123);
  await setup("/api/state", { backgroundTransform: {} });
  assert.deepEqual((await api("/api/state")).body.state.backgroundTransform, { coverZoom: 100, coverOffsetX: 0, coverOffsetY: 0, mirrorX: false, mirrorY: false });
});

test("gallery labels keep built-ins while video labels preserve ordering and removals", async () => {
  const labels = { custom_2: "  自定义  ", "bad name": "无效", other: "其他", empty: " ", custom_1: "合集" };
  await setup("/api/state", { visualSubtypeLabels: labels, videoSubtypeLabels: labels });
  const { visualSubtypeLabels, videoSubtypeLabels } = (await api("/api/state")).body.state;
  assert.equal(visualSubtypeLabels.illustration, "插画");
  assert.equal(visualSubtypeLabels.custom_2, "自定义");
  assert.equal(visualSubtypeLabels["bad name"], undefined);
  assert.equal(visualSubtypeLabels.empty, undefined);
  assert.deepEqual(Object.entries(videoSubtypeLabels), [["custom_2", "自定义"], ["other", "其他"], ["custom_1", "合集"]]);
  await setup("/api/state", { visualSubtypeLabels: {}, videoSubtypeLabels: {} });
  const defaults = (await api("/api/state")).body.state;
  assert.equal(defaults.videoSubtypeLabels.mad_amv, "MAD/AMV");
  assert.equal(defaults.visualSubtypeLabels.wallpaper, "壁纸");
});

test("partial and concurrent preference edits preserve unrelated configuration and media", async () => {
  const original = {
    collections: ["收藏夹"], bangumiSyncTypes: ["light_novel"], mediaOrder: ["music", "anime"],
    deviceSubCategories: { audio: ["耳机"] }, deviceCategoryLabels: { audio: "音频" },
    avatarImage: "/api/avatar?v=original", font: "serif", softness: 60, backgroundVersion: 2,
    primaryColor: "#112233", accentColor: "#445566", titleMode: "jp",
    syncSettings: { bangumi: { cover: false, title: true, overview: false, score: false }, vndb: { cover: true, title: false, overview: true, score: false } },
  };
  await setup("/api/state", original);
  await sql(["UPDATE user_state SET anime_json='legacy-media-do-not-touch' WHERE user_key='preferences-sync-test-owner'"]);
  const responses = await Promise.all([
    api("/api/state", "POST", { font: "round" }),
    api("/api/state", "POST", { accentColor: "#aabbcc" }),
  ]);
  for (const result of responses) assert.equal(result.status, 200);
  const { state } = (await api("/api/state")).body;
  for (const [key, value] of Object.entries(original)) {
    assert.deepEqual(state[key], key === "font" ? "round" : key === "accentColor" ? "#AABBCC" : value, key);
  }
  assert.equal((await query("SELECT anime_json FROM user_state"))[0].anime_json, "legacy-media-do-not-touch");
  await setup("/api/state", { collections: [], avatarImage: "" });
  const cleared = (await api("/api/state")).body.state;
  assert.deepEqual(cleared.collections, []);
  assert.equal(cleared.avatarImage, "");
  assert.equal(cleared.font, "round");
});

const remoteCollections = () => [
  { subject_id: 101, subject_type: 1, type: 3, vol_status: 2, ep_status: 99, subject: { id: 101, name: "Book", volumes: 20, eps: 99, tags: [{ name: "小说" }] } },
  { subject_id: 102, subject_type: 1, type: 3, vol_status: 3, ep_status: 1, subject: { id: 102, name: "Manga", volumes: 12, eps: 100, tags: [{ name: "漫画" }] } },
  { subject_id: 103, subject_type: 3, type: 3, vol_status: 2, ep_status: 9, subject: { id: 103, name: "Music", volumes: 5, tags: [] } },
];

test("Bangumi book progress survives push/pull using volumes while manga and music keep their mapping", async () => {
  await setup("/__test/upstream", remoteCollections());
  await sql([
    "INSERT INTO user_subjects (id,user_key,type,subject_id,title,source,progress,total,updated_at) VALUES (101,'preferences-sync-test-owner','light_novel',101,'Manual book','bangumi',7,20,1),(102,'preferences-sync-test-owner','manga',102,'Manga','bangumi',15,100,1),(103,'preferences-sync-test-owner','music',103,'Music','bangumi',2,5,1)",
  ]);
  const pushed = await setup("/api/bangumi/account/sync", { direction: "push", types: ["light_novel", "manga", "music"] });
  assert.equal(pushed.synced, 3);
  assert.equal(pushed.failed, 0);
  const writes = (await api("/__test/writes")).body;
  assert.equal(writes.find((item) => item.subjectId === 101).body.vol_status, 7);
  assert.equal(writes.find((item) => item.subjectId === 101).body.ep_status, undefined);
  assert.equal(writes.find((item) => item.subjectId === 102).body.ep_status, 15);
  assert.equal(writes.find((item) => item.subjectId === 102).body.vol_status, undefined);
  assert.equal(writes.find((item) => item.subjectId === 103).body.vol_status, undefined, "music must not gain a new writeback behavior");
  await sql(["UPDATE user_subjects SET progress=0"]);
  const pulled = await setup("/api/bangumi/account/sync", { direction: "pull", types: ["light_novel", "manga", "music"] });
  assert.equal(pulled.synced, 3);
  assert.equal(pulled.failed, 0);
  assert.deepEqual(await query("SELECT id,progress,title FROM user_subjects ORDER BY id"), [
    { id: 101, progress: 7, title: "Manual book" }, { id: 102, progress: 15, title: "Manga" }, { id: 103, progress: 2, title: "Music" },
  ]);
});

test("invalid book volume progress is not replaced by an unrelated chapter count", async () => {
  const collections = remoteCollections();
  collections[0].vol_status = -1;
  await setup("/__test/upstream", collections);
  await setup("/api/bangumi/account/sync", { direction: "pull", types: ["light_novel"] });
  assert.equal((await query("SELECT progress FROM user_subjects WHERE id=101"))[0].progress, 0);
  assert.equal((await query("SELECT progress FROM user_subjects WHERE id=102"))[0].progress, 15);
});

test("a newly imported book uses volumes for both progress and total", async () => {
  await setup("/__test/upstream", [{
    subject_id: 104, subject_type: 1, type: 3, vol_status: 7, ep_status: 99,
    subject: { id: 104, name: "New book", volumes: 20, eps: 100, tags: [{ name: "小说" }] },
  }]);
  const pulled = await setup("/api/bangumi/account/sync", { direction: "pull", types: ["light_novel"] });
  assert.equal(pulled.synced, 1);
  assert.equal(pulled.failed, 0);
  assert.deepEqual(await query("SELECT type,progress,total FROM user_subjects WHERE subject_id=104"), [
    { type: "light_novel", progress: 7, total: 20 },
  ]);
});

const sample = id => ({
  subject_id: id, subject_type: 2, type: 2, ep_status: 9, comment: "Remote", rate: 3, tags: ["Remote"],
  subject: { id, name_cn: "远端", name: "Remote", eps: 24, score: 8.2, summary: "Remote text", images: { large: "https://example.org/remote.jpg" } },
});
const importArgs = { mode: "import", username: "fixture", types: ["anime"] };
const allFields = { bangumi: { title: true, score: true, cover: true, overview: true } };
async function syncAgent(agent, body) {
  const response = await worker.fetch("/api/agent/sync", {
    method: "POST", body: JSON.stringify(body),
    headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID(),
      authorization: "Bearer fixture-preferences-" + agent, "x-bangumi-user-token": "unused-legacy-header" },
  });
  return { status: response.status, body: await response.json() };
}

test("Bangumi imports keep personal fields including a deliberately empty rating across browser, account and Agent", async () => {
  await setup("/__test/upstream", [sample(280), sample(281)]);
  await sql([280, 281].map(id => `INSERT INTO user_subjects
    (id,user_key,type,subject_id,title,jp,source,note,score,tags,character_tags,collection,metadata,music_artist,updated_at)
    VALUES (${id},'preferences-sync-test-owner','anime',${id},'Local','JP','bangumi','Memo',${id === 280 ? 10 : "NULL"},
      '["Local"]','["Role"]','Series','{"overview":"Manual","unknown":"retained"}','Performer',1)`));
  const rows = () => query("SELECT title,jp,score,note,tags,character_tags,collection,metadata,music_artist FROM user_subjects WHERE id IN (280,281) ORDER BY id");
  const original = await rows();
  for (const via of [
    () => setup("/api/bangumi/sync", importArgs),
    () => setup("/api/bangumi/account/sync", { direction: "pull", types: ["anime"] }),
    async () => (await syncAgent("nova", importArgs)).body,
  ]) {
    await sql(["UPDATE user_subjects SET progress=1,status='watching' WHERE id IN (280,281)"]);
    const result = await via();
    assert.equal(result.synced, 2, JSON.stringify(result));
    assert.deepEqual(await rows(), original);
    assert.deepEqual(await query("SELECT progress,status FROM user_subjects WHERE id=280"), [{ progress: 9, status: "finished" }]);
  }
});

test("Agent sync is bound to the site identity, and Hikari only creates or fills blanks", async () => {
  await setup("/__test/upstream", [sample(280), sample(282)]);
  await setup("/api/state", { syncSettings: allFields });
  await sql(["UPDATE user_subjects SET progress=2, global_score=7, total=12 WHERE id=280"]);
  for (const body of [{ ...importArgs, username: "stranger" }, { ...importArgs, userToken: "injected" }]) {
    assert.equal((await syncAgent("nova", body)).status, 403);
  }
  for (const body of [{ ...importArgs, direction: "push" }, { ...importArgs, syncSettings: allFields },
    { types: ["anime"], subjectIds: [] }, { types: ["anime"], subjectIds: [0] }, { types: ["anime"], subjectIds: Array(101).fill(280) }]) {
    assert.equal((await syncAgent("hikari", body)).status, 400);
  }
  assert.deepEqual((await api("/__test/reads")).body, []);
  const result = await syncAgent("hikari", { ...importArgs, agent: "nova" });
  assert.equal(result.status, 200);
  assert.equal(result.body.skipped, 1);
  assert.equal(result.body.synced, 1);
  assert.equal((await query("SELECT count(*) AS n FROM user_subjects WHERE subject_id=282"))[0].n, 1);
  const refreshed = await syncAgent("hikari", { types: ["anime"], subjectIds: [280], syncSettings: allFields });
  assert.equal(refreshed.body.synced, 1);
  assert.deepEqual(await query("SELECT progress,title,global_score,total,image,metadata FROM user_subjects WHERE id=280"),
    [{ progress: 2, title: "Local", global_score: 7, total: 12, image: "https://example.org/remote.jpg", metadata: '{"overview":"Manual","unknown":"retained"}' }]);
  const reads = (await api("/__test/reads")).body;
  assert.ok(reads.length >= 3 && reads.every(read => read.bound));
  assert.deepEqual((await api("/__test/writes")).body, []);
});

test("server sync switches are a ceiling; in-flight local changes abort stale Bangumi writes", async () => {
  await setup("/__test/upstream", [sample(280)]);
  await setup("/api/state", { syncSettings: { bangumi: { title: false, cover: false, overview: false, score: true } } });
  await sql(["UPDATE user_subjects SET image='local-image' WHERE id=280"]);
  const args = { types: ["anime"], subjectIds: Array.from({ length: 100 }, (_, i) => 280 + i), syncSettings: allFields };
  for (const run of [() => setup("/api/bangumi/sync", args), async () => (await syncAgent("nova", args)).body]) {
    await sql(["UPDATE user_subjects SET global_score=5 WHERE id=280"]);
    const result = await run();
    assert.equal(result.failed, 0);
    assert.equal(result.updates[0].title, undefined);
    assert.deepEqual(await query("SELECT title,global_score,image,metadata FROM user_subjects WHERE id=280"), [
      { title: "Local", global_score: 8.2, image: "local-image", metadata: '{"overview":"Manual","unknown":"retained"}' },
    ]);
  }
  const noFields = await syncAgent("nova", { ...args, syncSettings: { bangumi: { score: false } } });
  assert.equal(noFields.body.synced, 0);
  await setup("/__test/change", { statement: "UPDATE user_subjects SET global_score=4,note='Concurrent' WHERE id=280" });
  const conflict = await syncAgent("nova", { types: ["anime"], subjectIds: [280] });
  assert.equal(conflict.body.failed, 1);
  assert.match(conflict.body.errors[0].error, /其他页面/);
  assert.deepEqual(await query("SELECT note,global_score FROM user_subjects WHERE id=280"), [{ note: "Concurrent", global_score: 4 }]);
  await sql(["DELETE FROM bangumi_account"]);
  assert.equal((await syncAgent("nova", importArgs)).status, 403);
  assert.equal((await syncAgent("hikari", { types: ["anime"] })).status, 403);
});

test("recent activity avoids repeated timestamp writes and session state is still checked", async () => {
  const stamp = Date.now() - 5000;
  await sql([`UPDATE admin_sessions SET last_used_at=${stamp}`]);
  assert.equal((await api("/api/state")).status, 200);
  assert.equal((await query("SELECT last_used_at FROM admin_sessions"))[0].last_used_at, stamp);
  await sql([`UPDATE admin_sessions SET last_used_at=${Date.now() - 120000}`]);
  assert.equal((await api("/api/state")).status, 200);
  assert.ok((await query("SELECT last_used_at FROM admin_sessions"))[0].last_used_at > stamp);
  await sql(["UPDATE admin_sessions SET pending=1"]);
  assert.equal((await api("/api/state")).status, 401);
  await sql(["UPDATE admin_sessions SET pending=0, expires_at=1"]);
  assert.equal((await api("/api/state")).status, 401);
  assert.equal((await query("SELECT count(*) AS total FROM admin_sessions"))[0].total, 0);
});

test("sessions inactive for more than 30 days expire even with a later absolute expiry", async () => {
  const { createHash, randomUUID } = await import("node:crypto");
  const value = randomUUID();
  const hash = createHash("sha256").update(value).digest("hex");
  cookie = "__Host-yuexiaji_session=" + value;
  await sql([`INSERT INTO admin_sessions(session_token_hash,created_at,last_used_at,expires_at) VALUES('${hash}',1,1,${Date.now()+60000})`]);
  assert.equal((await api("/api/state")).status, 401);
  assert.equal((await query("SELECT count(*) AS total FROM admin_sessions"))[0].total, 0);
});
