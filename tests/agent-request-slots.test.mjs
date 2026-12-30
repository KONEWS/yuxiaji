import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import wrangler from "wrangler";
import { reserveAgentRequest } from "../app/lib/agent-request-slots.ts";
import { meteredD1 } from "./fixtures/d1-meter.mjs";

test("Agent reservations share the old failure window and successful calls cost two D1 writes", async t => {
  const worker = new Miniflare(convertV4MiniflareOptions({ modules: true, script: "export default {}", d1Databases: ["DB"] }));
  t.after(() => worker.dispose());
  const db = await worker.getD1Database("DB");
  for (const name of ["0014_admin_auth", "0038_agent_request_slots"]) {
    await db.batch(wrangler.unstable_splitSqlQuery(readFileSync("drizzle/" + name + ".sql", "utf8")).map(q => db.prepare(q)));
  }
  const now = 2_000_000;
  const request = new Request("https://local.invalid/api/agent", { headers: { "cf-connecting-ip": "192.0.2.1" } });
  const reserve = (time = now) => reserveAgentRequest(db, request, time);
  // Count the actual production statements, including pruning and release.
  const { DB, cost } = meteredD1(db);
  await db.prepare(`WITH RECURSIVE s(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM s WHERE i<1000)
    INSERT INTO admin_auth_logs(event, username, ip, created_at)
    SELECT 'attempt_agent', '192.0.2.1', '192.0.2.1', i FROM s`).run();
  await (await reserveAgentRequest(DB, request, now))(false);
  assert.equal(cost.writes, 2);
  assert.ok(cost.reads < 10, "old attempts must stay outside the time range");
  await db.prepare(`INSERT INTO admin_auth_logs(event, username, ip, created_at)
    VALUES('attempt_agent','192.0.2.1','192.0.2.1',?)`).bind(now).run();
  const pending = await Promise.all(Array.from({ length: 12 }, () => reserve()));
  const active = pending.filter(Boolean);
  assert.equal(active.length, 9);
  await active[0](true);
  await active[0](true);
  assert.equal(await reserve(), null, "moving a failure cannot open a slot");
  await active[1](false);
  const last = await reserve();
  assert.ok(last, "only the successful request freed a slot");
  assert.equal(await reserve(), null);
  assert.equal(await db.prepare("SELECT count(*) FROM admin_auth_logs WHERE created_at=?").bind(now).first("count(*)"), 2);
  // An audit write error rolls back the transfer. Even an abandoned slot
  // counts through the inclusive expiry boundary and is then reclaimed.
  await db.prepare("CREATE TRIGGER fail_log BEFORE INSERT ON admin_auth_logs BEGIN SELECT RAISE(ABORT,'test'); END").run();
  await assert.rejects(last(true), /test/);
  assert.equal(await reserve(now + 900_000), null);
  const fresh = await reserve(now + 900_001);
  assert.ok(fresh);
  await last(false);
  assert.equal(await db.prepare("SELECT count(*) AS n FROM agent_request_slots").first("n"), 1);
  await fresh(false);
  await db.prepare("DROP TABLE agent_request_slots").run();
  await assert.rejects(reserve(), /agent_request_slots/);
});
