import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import wrangler from "wrangler";
import { receiptExpirySql } from "../app/lib/receipt-expiry.ts";

const migrations = readdirSync("drizzle").filter(name => name.endsWith(".sql")).sort()
  .map(name => readFileSync(join("drizzle", name), "utf8"));
const now = 1_800_000_000_000;
const insert = `WITH RECURSIVE series(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM series WHERE n < ?)
  INSERT INTO agent_operations
    (user_key, agent, idempotency_key, resource, action, status_code, retry_safe, redact_after, created_at, deletion_snapshot)
  SELECT 'owner','codex',? || n,'media',?,?,?,?,1,json_object('n',n) FROM series`;
// Repeated future deadlines can lead to a skip-scan after ANALYZE. Old excluded
// receipts must not be revisited on each run, even if they have a deadline.
const excluded = [
  [2000, "future", "update", 200, 0, now + 1],
  [2000, "legacy", "update", 200, 0, null],
  [500, "asset", "upload", 201, 0, 1],
  [200, "failed", "update", 500, 0, 1],
  [200, "retry", "update", 200, 1, 1],
  [100, "pending", "create", 102, 0, 1],
];

test("both expiry statements seek by deadline and use index order before and after ANALYZE", t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  for (const sql of migrations) db.exec(sql);
  const seed = db.prepare(insert);
  for (const row of excluded) seed.run(...row);
  seed.run(237, "due", "delete", 499, 0, now);
  // This later ID expires first. A missing snapshot must still consume a slot.
  seed.run(1, "earlier", "update", 200, 0, now - 1);
  db.exec("UPDATE agent_operations SET deletion_snapshot=NULL WHERE idempotency_key='earlier1'");

  for (const analyze of [false, true]) {
    if (analyze) db.exec("ANALYZE");
    for (const sql of receiptExpirySql) {
      const plan = db.prepare("EXPLAIN QUERY PLAN " + sql).all(now).map(row => row.detail).join(" | ");
      assert.match(plan, /SEARCH agent_operations USING COVERING INDEX agent_operations_redact_idx \(redact_after</);
      assert.doesNotMatch(plan, /SCAN agent_operations|USE TEMP B-TREE/);
    }
  }

  const [snapshots, redact] = receiptExpirySql.map(sql => db.prepare(sql));
  for (const [start, count, changed] of [[1, 99, 100], [100, 100, 100], [200, 38, 38], [238, 0, 0]]) {
    const ids = snapshots.all(now).map(row => JSON.parse(row.deletion_snapshot).n).sort((a, b) => a - b);
    assert.deepEqual(ids, Array.from({ length: count }, (_, i) => start + i));
    assert.equal(redact.run(now).changes, changed);
  }
  assert.equal(db.prepare("SELECT count(*) n FROM agent_operations WHERE response_json='{}'").get().n, 5000);
});

test("local D1 expiry reads stay bounded and follow pending, retry and completed status changes", async t => {
  const worker = new Miniflare(convertV4MiniflareOptions({ modules: true, script: "export default {}", d1Databases: ["DB"] }));
  t.after(() => worker.dispose());
  const db = await worker.getD1Database("DB");
  for (const sql of migrations) {
    await db.batch(wrangler.unstable_splitSqlQuery(sql).map(query => db.prepare(query)));
  }
  await db.batch(excluded.map(row => db.prepare(insert).bind(...row)));
  await db.prepare("ANALYZE").run();
  const expire = async expected => {
    const [snapshots, update] = await db.batch(receiptExpirySql.map(sql => db.prepare(sql).bind(now)));
    assert.equal(update.meta.changes, expected);
    assert.equal(snapshots.results.length, expected);
    const reads = snapshots.meta.rows_read + update.meta.rows_read;
    // Leave room for D1 accounting changes while rejecting scans of the 5,000 unrelated rows.
    assert.ok(reads < 100, `read ${reads} rows for ${expected} due receipts`);
  };
  await expire(0);
  await db.prepare(`UPDATE agent_operations SET status_code=200, retry_safe=0
    WHERE idempotency_key IN ('pending1','failed1','retry1')`).run();
  await expire(3);
  const { results } = await db.prepare(`SELECT idempotency_key FROM agent_operations
    WHERE redact_after IS NULL AND deletion_snapshot IS NULL AND json_extract(response_json,'$.code')='receipt_expired'
    ORDER BY idempotency_key`).all();
  assert.deepEqual(results.map(row => row.idempotency_key), ["failed1", "pending1", "retry1"]);
  await expire(0);
});
