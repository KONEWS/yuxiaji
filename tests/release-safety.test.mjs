import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { ESLint } from "eslint";
import ts from "typescript";
import { checkReleaseSource } from "../scripts/check-release-source.mjs";
import { previousVersions } from "../scripts/record-deployment.mjs";
import { verifyOutput } from "../scripts/verified-output.mjs";
import { checkJournal, checkOperations, remoteSchema } from "../scripts/operation-schema.mjs";

test("local checks include application code and skip nested worktrees and generated files", async t => {
  const { directory, put } = sandbox(t);
  const roots = ["work/old-checkout", ".codex", ".wrangler", ".vinext/cache", ".sites-runtime", "dist", "outputs", "coverage"];
  const sample = "app/route.ts";
  const paths = roots.map(root => root + "/" + sample);
  for (const name of [sample, ...paths]) put(name, "export {};");
  const { config, error } = ts.readConfigFile("tsconfig.json", ts.sys.readFile);
  assert.equal(error, undefined);
  const parsed = ts.parseJsonConfigFileContent(config, ts.sys, directory);
  assert.deepEqual(parsed.fileNames.map(name => name.replaceAll("\\", "/")), [join(directory, sample).replaceAll("\\", "/")]);
  const eslint = new ESLint();
  assert.equal(await eslint.isPathIgnored(sample), false);
  for (const name of paths) assert.equal(await eslint.isPathIgnored(name), true, name);
});

function sandbox(t) {
  const directory = mkdtempSync(join(tmpdir(), "yuexiaji-release-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const put = (name, text = "") => {
    const path = join(directory, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };
  return { directory, put };
}

test("a detached checkout behind master is blocked even when its own build passes", t => {
  const { directory, put } = sandbox(t);
  const git = (...args) => execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
    "-c", "commit.gpgsign=false", "-c", "core.hooksPath=.disabled-hooks", ...args], {
    cwd: directory, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  git("init", "--initial-branch=master");
  git("remote", "add", "origin", directory);
  const commit = name => {
    put("worker.txt", name);
    git("add", "worker.txt");
    git("commit", "-m", name);
    return git("rev-parse", "HEAD");
  };
  const old = commit("old");
  const current = commit("current");
  assert.equal(checkReleaseSource(directory, {}), current);
  git("checkout", "--detach", old);
  assert.throws(() => checkReleaseSource(directory, {}), /未包含/);
  git("checkout", "--detach", current);
  const ci = { GITHUB_ACTIONS: "true", GITHUB_REF: "refs/heads/master", GITHUB_SHA: current };
  assert.throws(() => checkReleaseSource(directory, { ...ci, VERIFIED_MASTER: old }), /未核实/);
  assert.equal(checkReleaseSource(directory, { ...ci, VERIFIED_MASTER: current }), current);
  const next = commit("verified local fix");
  assert.equal(checkReleaseSource(directory, {}), next);
});

test("a verified build is invalidated by a changed upload route, bundle or Wrangler redirect", t => {
  const { directory, put } = sandbox(t);
  for (const path of ["app/route.ts", "db/schema.ts", "worker/index.ts", "drizzle/one.sql", "tests/test.mjs",
    "public/file", "scripts/build.mjs", "package.json", "package-lock.json", "wrangler.jsonc", "tsconfig.json",
    "eslint.config.mjs", "postcss.config.mjs", "next.config.ts", "vite.config.ts", "drizzle.config.ts",
    "dist/server/index.js", "dist/client/asset.js"]) put(path);
  const target = {
    name: "fixture", account_id: "fixture-account",
    d1_databases: [{ binding: "DB", database_name: "fixture-db", database_id: "db-id" }],
    r2_buckets: [{ binding: "BUCKET", bucket_name: "fixture-store" }], images: { binding: "IMAGES" },
  };
  put("wrangler.jsonc", JSON.stringify({ ...target, main: "dist/server/index.js",
    assets: { binding: "ASSETS", directory: "dist/client" } }));
  const built = { ...target, main: "index.js", assets: { binding: "ASSETS", directory: "../client" } };
  const setTarget = changes => put("dist/server/wrangler.json", JSON.stringify({ ...built, ...changes }));
  setTarget({});
  const run = stage => verifyOutput(stage, directory, "fixture-account");
  run("start");
  run("built");
  assert.throws(() => run("verify"), /完整测试记录/);
  run("pass");
  run("verify");
  assert.throws(() => verifyOutput("verify", directory, "other-account"), /账户/);
  setTarget({ d1_databases: [{ ...target.d1_databases[0], database_id: "other-db" }] });
  assert.throws(() => run("verify"), /发布目标/);
  setTarget({ r2_buckets: [{ binding: "BUCKET", bucket_name: "other-bucket" }] });
  assert.throws(() => run("verify"), /发布目标/);
  setTarget({ assets: { binding: "ASSETS", directory: "../../other-assets" } });
  assert.throws(() => run("verify"), /静态资源/);
  setTarget({});
  put("app/route.ts", "edited");
  assert.throws(() => run("verify"), /源码/);
  put("app/route.ts");
  put("dist/server/index.js", "stale");
  assert.throws(() => run("verify"), /产物/);
  put("dist/server/index.js");
  put(".wrangler/deploy/config.json", JSON.stringify({ configPath: "../../dist/server/wrangler.json" }));
  run("verify");
  put(".wrangler/deploy/config.json", JSON.stringify({ configPath: "../../previous/server/wrangler.json" }));
  assert.throws(() => run("verify"), /路径/);
  run("start");
  assert.throws(() => run("verify"), /完整测试记录/);
});

test("D1 schema reads retry only transient failures and reject writes and partial results", async t => {
  const warning = t.mock.method(console, "warn", () => {});
  const sql = "PRAGMA table_info(agent_operations);";
  let calls = 0;
  const run = async () => {
    calls++;
    if (calls === 1) throw Object.assign(new Error(), { stdout: "fetch failed" });
    return { stdout: JSON.stringify([{ success: true, results: [{ name: "id" }] }]) };
  };
  const pauses = [];
  assert.deepEqual(await remoteSchema(sql, run, ms => pauses.push(ms)), [[{ name: "id" }]]);
  assert.deepEqual(pauses, [1000]);
  assert.equal(calls, 2);
  await assert.rejects(remoteSchema(sql + "DROP TABLE fixture", run), /只允许查询/);
  assert.equal(calls, 2);
  await assert.rejects(remoteSchema(sql + sql, run), /不完整/);
  let denied = 0;
  await assert.rejects(remoteSchema(sql, async () => { denied++; throw new Error("no access"); }), /读取失败/);
  assert.equal(denied, 1);
  assert.equal(warning.mock.callCount(), 1);
});

test("only the canonical 0026 migration owns request_hash, including on legacy production databases", t => {
  const recovery = "0026_agent_operation_recovery.sql";
  const extra = "0026_agent_operation_request_hash.sql";
  const fields = [
    { name: "request_hash", type: "TEXT", notnull: 0, dflt_value: null },
    { name: "retry_safe", type: "INTEGER", notnull: 1, dflt_value: "false" },
    { name: "started_at", type: "INTEGER", notnull: 0, dflt_value: null },
  ];
  checkJournal("drizzle");
  checkOperations([], [], true);
  checkOperations(fields, [recovery, extra]);
  checkOperations(fields, [recovery]);
  assert.throws(() => checkOperations(fields, [extra], true), /0026/);
  assert.throws(() => checkOperations(fields.slice(0, 1), [], true), /0026/);
  assert.throws(() => checkOperations(fields.slice(1), [recovery], true), /request_hash/);
  assert.throws(() => checkOperations([{ ...fields[0], notnull: 1 }, ...fields.slice(1)], [recovery]), /request_hash/);
  assert.throws(() => checkOperations([fields[0], { ...fields[1], dflt_value: "true" }, fields[2]], [recovery]), /retry_safe/);
  const { directory, put } = sandbox(t);
  put("meta/_journal.json", JSON.stringify({ entries: [{ tag: recovery.slice(0, -4) }] }));
  put(recovery);
  checkJournal(directory);
  put(extra);
  assert.throws(() => checkJournal(directory), /迁移文件/);
});

test("release summary picks the latest traffic split and rejects malformed deployment metadata", () => {
  const one = { version_id: "00000000-0000-4000-8000-000000000001", percentage: 80 };
  const two = { version_id: "00000000-0000-4000-8000-000000000002", percentage: 20 };
  const latest = { created_on: "2026-12-22T08:00:00Z", versions: [one, two] };
  const older = { created_on: "2026-12-21T08:00:00Z", versions: [{ ...one, percentage: 100 }] };
  for (const history of [[older, latest], [latest, older]]) {
    assert.equal(previousVersions(history), one.version_id + " (80%), " + two.version_id + " (20%)");
  }
  assert.match(previousVersions([]), /首次部署/);
  assert.throws(() => previousVersions([{ ...latest, versions: [one] }]));
  assert.throws(() => previousVersions([{ ...latest, versions: [{ ...one, version_id: "invalid" }, two] }]));
});

test("offline inventory follows real object versions, includes derivatives and withholds candidates on bad references", async t => {
  const { DatabaseSync } = await import("node:sqlite");
  const { createHash } = await import("node:crypto");
  let db;
  t.after(() => db?.close());
  const { directory, put } = sandbox(t);
  const database = join(directory, "offline.sqlite");
  const inventory = join(directory, "objects.json");
  const user = "fixture";
  const media = "media-assets/" + createHash("sha256").update(user).digest("hex") + "/gallery/";
  db = new DatabaseSync(database);
  db.exec(`
    CREATE TABLE user_subjects(user_key TEXT, image TEXT, thumbnail TEXT, metadata TEXT);
    CREATE TABLE user_subject_images(user_key TEXT, thumbnail TEXT);
    CREATE TABLE user_devices(user_key TEXT, cover_image TEXT, receipt_image TEXT);
    INSERT INTO user_subjects VALUES('fixture', '', '/api/media-assets?v=000123&ref=0', '{}');
    INSERT INTO user_subject_images VALUES('fixture', '/api/media-assets?ref=1&v=000123');
    INSERT INTO user_devices VALUES('fixture', '/api/device-assets?purpose=cover&v=000456', '');
    INSERT INTO user_subject_images VALUES('other-user', '/api/media-assets?v=0');
  `);
  put("objects.json", JSON.stringify([media + "000123", media + "000123.wall-v1.webp",
    "device-assets/fixture/cover/000456", "unrelated", media + "987654"]));
  const run = () => {
    const output = execFileSync(process.execPath, ["scripts/asset-inventory.mjs", database, inventory, user],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    assert.doesNotMatch(output, /media-assets|000123|fixture|987654/);
    return JSON.parse(output);
  };
  assert.deepEqual(run(), { references: 3, restored: 2, invalid: 0, objects: 4, candidates: 1, missing: 0 });
  db.exec("INSERT INTO user_subject_images VALUES('fixture', '/api/media-assets?v=0000000000000000')");
  assert.deepEqual(run(), { references: 3, restored: 2, invalid: 1, objects: 4, candidates: null, missing: 0 });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM user_subject_images").get().n, 3);
});
