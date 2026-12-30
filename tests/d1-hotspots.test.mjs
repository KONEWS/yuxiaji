import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { test } from "node:test";
import wrangler from "wrangler";
import { backupJsonChunks } from "../app/lib/site-backup-data.ts";

const owner = "media-conflicts-owner";
const series = n => `WITH RECURSIVE s(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM s WHERE i<${n}) `;

test("real list, gallery write, asset cleanup and backup queries stay within local D1 budgets", async t => {
  const worker = await wrangler.unstable_dev("tests/fixtures/d1-hotspots-worker.mjs", {
    config: "tests/fixtures/media-conflicts-wrangler.jsonc", envFiles: ["tests/fixtures/.env.test"],
    persist: false, local: true, logLevel: "error",
    experimental: { disableExperimentalWarning: true, disableDevRegistry: true, showInteractiveDevSession: false, testMode: true, watch: false },
  });
  t.after(() => worker.stop());
  const call = async (url, body) => {
    const response = await worker.fetch(url, {
      method: body ? "POST" : "GET", headers: { authorization: "Bearer media-conflicts-nova", "content-type": "application/json" },
      body: body && JSON.stringify(body),
    });
    assert.equal(response.status, 200, url);
    const data = await response.json();
    assert.equal(data.result?.error, undefined, url);
    return data;
  };
  const seed = statements => call("/seed", statements);
  for (const file of (await readdir("drizzle")).filter(f => f.endsWith(".sql")).sort()) {
    await seed(wrangler.unstable_splitSqlQuery(await readFile("drizzle/" + file, "utf8")));
  }
  await seed([
    series(470) + `INSERT INTO user_subjects(id,user_key,type,title,image,global_score,updated_at)
      SELECT i,'${owner}',CASE WHEN i<=220 THEN 'visual' ELSE 'music' END,'行 "quoted" '||i,
        CASE WHEN i>220 THEN '/api/media-assets?v='||i END,CASE WHEN i%3=0 THEN 7.125 ELSE 8.0 END,1+i/8 FROM s`,
    series(400) + `INSERT INTO user_subject_images(id,user_key,subject_id,thumbnail,is_cover,sort_order,created_at,updated_at)
      SELECT i,'${owner}',CASE WHEN i<=59 THEN 1 ELSE 2+(i-60)%219 END,'https://example.invalid/'||i,
        i=1 OR i BETWEEN 60 AND 278,CASE WHEN i<=59 THEN i-1 ELSE (i-60)/219 END,1,1 FROM s`,
    series(300) + `INSERT INTO media_storage_links(user_key,media_id,provider,path,is_primary,created_at,updated_at)
      SELECT '${owner}',i,'local','/file/'||i,1,1,1 FROM s`,
    series(3000) + `INSERT INTO agent_operations(user_key,agent,idempotency_key,resource,action,status_code,response_json,created_at)
      SELECT '${owner}','nova','key-'||i,'music_cover',CASE WHEN i<=500 THEN 'upload' ELSE 'update' END,201,
        json_object('imageHash',printf('%064x',i),'image','/api/media-assets?v='||i),i FROM s`,
    `INSERT INTO agent_operations(user_key,agent,idempotency_key,resource,action,status_code,response_json,created_at)
      VALUES ('${owner}','nova','malformed','music_cover','upload',201,'{bad',1),
        ('other','nova','foreign','gallery_asset','upload',200,json_object('thumbnailUrl','/api/media-assets?v=221','imageHash',printf('%064x',900)),1),
        ('${owner}','nova','error','music_cover','upload',400,json_object('image','/api/media-assets?v=221','imageHash',printf('%064x',901)),1)`,
    `INSERT INTO user_subjects(id,user_key,type,title,updated_at) VALUES(2000,'other','visual','private',1)`,
    `INSERT INTO user_subject_images(user_key,subject_id,thumbnail,created_at,updated_at) VALUES('other',1,'/private',1,1)`,
    `INSERT INTO media_storage_links(user_key,media_id,provider,path,created_at,updated_at) VALUES('other',1,'local','/private',1,1)`,
  ]);
  let initial;
  for (const analyze of [false, true]) {
    if (analyze) await seed(["ANALYZE"]);
    const within = async (url, reads, body) => {
      const { result, cost } = await call(url, body);
      assert.equal(cost.writes, 0, url);
      assert.ok(cost.reads > 0 && cost.reads <= reads, `${url} read ${cost.reads} rows, ANALYZE=${analyze}`);
      return result;
    };
    const library = await within("/library", 1200);
    const media = await within("/api/agent/media", 1200);
    assert.equal(library.length, 470);
    assert.deepEqual(media.subjects.map(x => x.id), library.map(x => x.id));
    const { galleries } = await within("/api/agent/gallery", 910);
    assert.equal(galleries.length, 220);
    assert.deepEqual(galleries.map(x => x.revision), library.filter(x => x.type === "visual").map(x => x.revision));
    const filtered = await within("/api/agent/media?type=visual&q=quoted", 1700);
    assert.deepEqual(filtered.subjects, media.subjects.filter(x => x.type === "visual"));
    const sparse = await within("/api/agent/media?type=visual&q=9", 700);
    assert.deepEqual(sparse.subjects, media.subjects.filter(x => x.type === "visual" && x.title.includes("9")));
    for (const id of [1, 3, 220]) {
      const detail = (await within("/api/agent/gallery?id=" + id, 70)).gallery;
      assert.deepEqual(galleries.find(x => x.id === id), detail);
      assert.deepEqual(detail.storageLinks.map(x => x.path), ["/file/" + id]);
      assert.equal(detail.revision, library.find(x => x.id === id).revision);
    }
    initial = galleries.find(x => x.id === 1);
    assert.equal(initial.images.length, 59);
    const search = await within("/search", 490, { limit: 5, offset: 2 });
    assert.equal(search.total, 470);
    assert.equal(search.nextOffset, 7);
    assert.deepEqual(search.subjects.map(x => x.id), library.slice(2, 7).map(x => x.id));
    assert.ok(search.subjects.every(x => !("images" in x || "storageLinks" in x || "userKey" in x)));
    const backup = await within("/backup", 1250);
    assert.deepEqual(backup.tables.user_subjects.map(x => x.id), Array.from({ length: 470 }, (_, i) => i+1));
    const hashes = await within("/hashes", 1350, backup);
    assert.equal(hashes.length, 250);
    assert.ok(hashes.every(x => x.sourceHash === Number(x.image.split("=")[1]).toString(16).padStart(64, "0")));
    const cleanup = await call("/cleanup", ["/api/media-assets?v=unreferenced_000001"]);
    assert.equal(cleanup.cost.statements, 6, "check both snapshot windows and all four live tables");
    assert.ok(cleanup.cost.reads < 1250, "must not scan the full audit history or each reference column");
  }
  const edit = async (row, patch, budget) => {
    const { result, cost } = await call("/edit", { id: row.id, expectedRevision: row.revision, ...patch });
    assert.ok(cost.writes > 0 && cost.writes <= budget, "wrote " + cost.writes + " rows");
    return result;
  };
  const added = await edit(initial, { images: [...initial.images, { thumbnail: "https://example.invalid/new" }] }, 10);
  assert.equal(added.images.length, 60);
  assert.deepEqual(added.images.slice(0, 59), initial.images);
  const changed = await edit(added, { images: added.images.map((x, i) => ({ ...x, isCover: i === 1 })) }, 7);
  assert.equal(changed.thumbnail, changed.images[1].thumbnail);
  assert.deepEqual(changed.images.slice(2), added.images.slice(2));
  const renamed = await edit(changed, { title: "New title", images: changed.images }, 3);
  assert.equal(renamed.title, "New title");
  assert.deepEqual(renamed.images, changed.images);
});

test("cover URL batches bound encoded bytes and preserve escaped, multibyte values", () => {
  const urls = Array.from({ length: 2900 }, (_, i) => "/api/media-assets?v=" + i + "&ref=" + '月"'.repeat(130));
  const chunks = backupJsonChunks(urls);
  assert.ok(chunks.length > 1 && chunks.every(x => Buffer.byteLength(x) <= 1_000_000));
  assert.deepEqual(chunks.flatMap(x => JSON.parse(x)), urls);
  assert.deepEqual(backupJsonChunks([]), []);
});
