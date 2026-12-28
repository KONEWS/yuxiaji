import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

// expireReceipts（app/lib/deletion-snapshot.ts）每 5 分钟 cron 跑的 due 子查询，
// 原样复制以便断言执行计划；改那条查询时同步更新这里。
const dueQuery = (now) => `SELECT id FROM agent_operations WHERE redact_after <= ${now} AND status_code BETWEEN 200 AND 499
      AND action <> 'upload' AND retry_safe=0 ORDER BY redact_after, id LIMIT 100`;

function fixture() {
  const db = new DatabaseSync(":memory:");
  const migrations = readdirSync("drizzle").filter((name) => name.endsWith(".sql")).sort();
  for (const name of migrations) db.exec(readFileSync(join("drizzle", name), "utf8"));
  return db;
}

test("receipt expiry due query uses the partial covering redact index instead of scanning agent_operations", (t) => {
  const db = fixture();
  t.after(() => db.close());
  const now = 1_800_000_000_000;
  const insert = db.prepare(`INSERT INTO agent_operations
    (user_key, agent, idempotency_key, resource, action, status_code, retry_safe, redact_after, created_at)
    VALUES ('owner', 'codex', ?, 'media', ?, ?, ?, ?, ?)`);
  // 未到期、已脱敏/upload 的 NULL、到期但被条件排除、真正到期，各来一批，
  // 让表里绝大多数行都不该被 due 查询碰到。
  let key = 0;
  const seed = (count, action, statusCode, retrySafe, redactAfter) => {
    for (let i = 0; i < count; i += 1) {
      key += 1;
      insert.run(`receipt-${key}`, action, statusCode, retrySafe, redactAfter, now - 90 * 86400000);
    }
  };
  seed(2000, "update", 200, 0, now + 86400000);
  seed(2000, "update", 200, 0, null);
  seed(500, "upload", 200, 0, now - 86400000);
  seed(200, "update", 500, 0, now - 86400000);
  seed(200, "update", 200, 1, now - 86400000);
  seed(10, "delete", 200, 0, now - 1000);

  const plan = db.prepare(`EXPLAIN QUERY PLAN ${dueQuery(now)}`).all().map((row) => row.detail);
  assert.ok(
    plan.some((detail) => detail.includes("SEARCH agent_operations USING COVERING INDEX agent_operations_redact_idx")),
    `expected covering-index search, got: ${plan.join(" | ")}`,
  );
  assert.ok(
    !plan.some((detail) => detail.includes("SCAN agent_operations")),
    `due query must not scan the table, got: ${plan.join(" | ")}`,
  );

  const due = db.prepare(dueQuery(now)).all();
  assert.equal(due.length, 10);
});
