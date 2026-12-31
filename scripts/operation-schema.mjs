import { execFile } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { versionFields } from "../app/lib/backup/snapshot-versions.ts";

const recovery = "0026_agent_operation_recovery.sql";
const legacyName = "0026_agent_operation_request_hash.sql";
const columns = new Map([
  ["request_hash", ["TEXT", 0, null]],
  ["retry_safe", ["INTEGER", 1, "false"]],
  ["started_at", ["INTEGER", 0, null]],
]);

export function checkJournal(dir) {
  const { entries } = JSON.parse(readFileSync(resolve(dir, "meta/_journal.json"), "utf8"));
  const expected = entries.map(({ tag }) => tag + ".sql").sort();
  const actual = readdirSync(dir).filter(file => file.endsWith(".sql")).sort();
  if (!expected.includes(recovery) || actual.includes(legacyName) || JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error("Drizzle 迁移文件与日志不一致，请核对 0026 及后续迁移");
  }
}

export function checkOperations(fields, migrations, beforeMigration = false) {
  const byName = new Map(fields.map(field => [field.name, field]));
  const applied = new Set(migrations);
  const hasFields = [...columns.keys()].some(name => byName.has(name));
  if (!applied.has(recovery)) {
    if (beforeMigration && !hasFields && !applied.has(legacyName)) return;
    throw new Error("缺少正式 0026 恢复迁移记录，已停止以免重复添加字段");
  }
  for (const [name, [type, required, defaultValue]] of columns) {
    const field = byName.get(name);
    const value = field?.dflt_value;
    const actual = name === "retry_safe" && (value === "0" || value === 0) ? "false" : value;
    if (!field || field.type.toUpperCase() !== type || field.notnull !== required || actual !== defaultValue) {
      throw new Error("生产数据库 agent_operations." + name + " 定义与正式迁移不一致");
    }
  }
}

const run = promisify(execFile);

// Two exact release checks. The version check exposes a single count, never
// the opaque tokens themselves. No general SELECT from application tables.
export const libraryTriggersSql = "SELECT name, sql FROM sqlite_master WHERE type='trigger' AND name GLOB 'library_version_*'";
export const initializedVersionsSql = "SELECT count(*) AS initialized FROM library_versions WHERE id=1 AND " +
  versionFields.map(name => `typeof(${name})='text' AND length(${name})=32 AND ${name} NOT GLOB '*[^0-9A-F]*'`).join(" AND ");

export async function remoteSchema(sql, execute = run, pause = delay) {
  // Never apply this retry policy to a migration, upload or deployment.
  const queries = sql.split(";").map(value => value.trim()).filter(Boolean);
  if (!queries.length || queries.some(value => value !== libraryTriggersSql && value !== initializedVersionsSql &&
    !/^(?:SELECT\s+name\s+FROM\s+(?:sqlite_master|d1_migrations)\b|PRAGMA\s+(?:table_info|index_info)\s*\()/i.test(value))) {
    throw new Error("只允许查询部署所需的数据库结构");
  }
  const cli = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url));
  const args = [cli, "d1", "execute", "yuexiaji-db", "--remote", "--config", "wrangler.jsonc", "--command", sql, "--json"];
  let json;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const result = await execute(process.execPath, args, {
        encoding: "utf8", timeout: 60000, windowsHide: true, maxBuffer: 2 * 1024 * 1024,
      });
      json = result.stdout;
      break;
    } catch (error) {
      const transient = /fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT/i.test([error.stdout, error.stderr, error.code].join(" "));
      if (!transient || attempt === 3) throw new Error("远端 D1 结构读取失败，请核对网络、Wrangler 登录及数据库权限");
      console.warn("D1 网络连接中断，即将重试只读结构查询");
      await pause(attempt * 1000);
    }
  }
  const results = JSON.parse(json);
  if (!Array.isArray(results) || results.length !== queries.length) throw new Error("远端 D1 结构查询返回不完整");
  return results.map(statement => {
    if (!statement.success || !Array.isArray(statement.results)) throw new Error("无法读取远端 D1 结构");
    return statement.results;
  });
}

export async function verifyOperationHistory(beforeMigration = false, read = remoteSchema) {
  checkJournal("drizzle");
  const [fields, tables] = await read("PRAGMA table_info(agent_operations); SELECT name FROM sqlite_master WHERE type='table' AND name='d1_migrations';");
  const [ledger] = tables.length ? await read("SELECT name FROM d1_migrations WHERE name LIKE '0026%';") : [[]];
  const names = ledger.map(row => row.name);
  checkOperations(fields, names, beforeMigration);
  if (names.includes(legacyName)) console.log("Recognized the extra historical 0026 entry. No replay or ledger rewrite required.");
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) await verifyOperationHistory(true);
