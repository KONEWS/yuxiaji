import assert from "node:assert/strict";
import { exec, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { gunzipSync } from "node:zlib";
import { ESLint } from "eslint";
import { load as parseYaml } from "js-yaml";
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

test("a verified build is invalidated by changed toolchain inputs, upload route, bundle or Wrangler redirect", t => {
  const { directory, put } = sandbox(t);
  for (const path of ["app/route.ts", "db/schema.ts", "worker/index.ts", "drizzle/one.sql", "tests/test.mjs",
    "public/file", "scripts/build.mjs", ".nvmrc", ".npmrc", "package.json", "package-lock.json", "wrangler.jsonc", "tsconfig.json",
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
  for (const path of [".nvmrc", ".npmrc"]) {
    put(path, "edited");
    assert.throws(() => run("verify"), /源码/);
    put(path);
  }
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
  await assert.rejects(remoteSchema("SELECT * FROM library_versions", run), /只允许查询/);
  await assert.rejects(remoteSchema("SELECT name, sql FROM sqlite_master", run), /只允许查询/);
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
    CREATE TABLE user_subjects(user_key TEXT, image TEXT, thumbnail TEXT, metadata TEXT, note TEXT);
    CREATE TABLE user_subject_images(user_key TEXT, thumbnail TEXT);
    CREATE TABLE user_devices(user_key TEXT, cover_image TEXT, receipt_image TEXT, review TEXT);
    CREATE TABLE media_storage_links(user_key TEXT, url TEXT, path TEXT, note TEXT);
    INSERT INTO user_subjects VALUES('fixture', '', '/api/media-assets?v=000123&ref=0', '{}', '');
    INSERT INTO user_subject_images VALUES('fixture', '/api/media-assets?ref=1&v=000123');
    INSERT INTO user_devices VALUES('fixture', '/api/device-assets?purpose=cover&v=000456', '', '');
    INSERT INTO user_subject_images VALUES('other-user', '/api/media-assets?v=0');
  `);
  put("objects.json", JSON.stringify([media + "000123", media + "000123.wall-v1.webp",
    "device-assets/fixture/cover/000456", "unrelated", media + "987654"]));
  const run = (scope = user) => {
    const output = execFileSync(process.execPath, ["scripts/asset-inventory.mjs", database, inventory, scope],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    assert.doesNotMatch(output, /media-assets|000123|fixture|987654/);
    return JSON.parse(output);
  };
  assert.deepEqual(run(), { references: 3, restored: 2, invalid: 0, objects: 4, candidates: 1, missing: 0 });
  const wrong = run("wrong-domain");
  assert.equal(wrong.candidates, null);
  assert.match(wrong.warning, /用户域/);
  assert.equal(wrong.objects, 0);
  db.exec("INSERT INTO user_subject_images VALUES('fixture', '/api/media-assets?v=0000000000000000')");
  assert.deepEqual(run(), { references: 3, restored: 2, invalid: 1, objects: 4, candidates: null, missing: 0 });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM user_subject_images").get().n, 3);
  db.exec(`
    DELETE FROM user_subject_images WHERE user_key='fixture' AND thumbnail LIKE '%0000000000000000';
    UPDATE user_subjects SET note='图 [封面](/api/media-assets?v=987654)。';
    UPDATE user_devices SET review='凭证 /api/device-assets?v=11';
    INSERT INTO media_storage_links VALUES('fixture', '/api/media-assets?v=22', '/api/media-assets?v=33', '见 /api/media-assets?ref=1&v=44');
    INSERT INTO media_storage_links VALUES('other', '/api/media-assets?v=55', '', '');
  `);
  put("objects.json", JSON.stringify([media + "000123", media + "987654", media + "22", media + "33",
    media + "44", media + "55", "device-assets/fixture/cover/000456", "device-assets/fixture/receipt/11"]));
  assert.deepEqual(run(), { references: 8, restored: 3, invalid: 0, objects: 8, candidates: 1, missing: 0 });
  put("objects.json", JSON.stringify([media + "55"]));
  assert.equal(run().candidates, null);
  assert.match(run().warning, /离线副本/);
  db.exec("CREATE TABLE agent_operations(user_key TEXT, deletion_snapshot TEXT)");
  const add = db.prepare("INSERT INTO agent_operations VALUES(?,?)");
  const snapshot = JSON.stringify({ subject: { thumbnail: "/api/media-assets?ref=2&v=55" } });
  add.run("other", snapshot);
  assert.equal(run().candidates, null);
  add.run(user, snapshot);
  assert.deepEqual(run(), { references: 9, restored: 4, invalid: 0, objects: 1, candidates: 0, missing: 7 });
  db.exec("UPDATE agent_operations SET deletion_snapshot=NULL WHERE user_key='fixture'");
  assert.equal(run().candidates, null);
  add.run(user, "{");
  assert.equal(run().invalid, 1);
});

test("the documentation gate compares the last successful production tree even when master advanced twice", async t => {
  const { needsProduction } = await import("../scripts/production-changes.mjs");
  const { directory, put } = sandbox(t);
  const git = (...args) => execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=test@example.invalid",
    "-c", "commit.gpgSign=false", "-c", "core.hooksPath=disabled-hooks", ...args],
    { cwd: directory, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init", "-q");
  function commit(path, text) {
    put(path, text);
    git("add", "--", path);
    git("commit", "-qm", "fixture");
    return git("rev-parse", "HEAD");
  }
  const deployed = commit("app/page.tsx", "v1");
  const pending = commit("app/page.tsx", "v2");
  const docs = commit("docs/guide.md", "guide");
  const head = commit("README.md", "intro");
  const success = {
    latestEnvironment: "production", ref: { prefix: "refs/heads/", name: "master" },
    state: "ACTIVE", latestStatus: { state: "SUCCESS" }, createdAt: "2026-01-01T12:00:00Z", commitOid: pending,
  };
  const push = { event: "push", repository: "fixture/demo", head };
  const run = (history, input = push) => needsProduction(input, () => history, directory);
  assert.equal(run([{ ...success, commitOid: deployed }]), true, "A was never deployed, so B must deploy");
  assert.equal(run([success]), false, "only documentation since a successful A");
  assert.equal(run([{ ...success, commitOid: docs }]), false);
  assert.equal(run([success], { ...push, event: "workflow_dispatch" }), true);
  assert.equal(run([success], { ...push, head: deployed }), true, "not an ancestor");
  assert.equal(run([success], { ...push, head: commit("worker/index.ts", "new") }), true);
  for (const bad of [
    [], null, [null], [success, success], [{ ...success, latestEnvironment: "staging" }],
    [{ ...success, ref: { name: "master", prefix: "refs/tags/" } }],
    [{ ...success, state: "FAILURE" }, success], [{ ...success, latestStatus: { state: "IN_PROGRESS" } }],
    [{ ...success, latestStatus: null }], [{ ...success, commitOid: "a".repeat(40) }],
    [{ ...success, commitOid: "not-a-sha" }], [{ ...success, createdAt: null }],
  ]) assert.equal(run(bad), true);
  assert.equal(needsProduction(push, () => { throw new Error("offline"); }, directory), true);
});

test("TOTP envelopes bind to each account, reject malformed data, and rotate without a plaintext fallback", async () => {
  const { isTotpSeed, sealTotp, openTotp, totpKeys } = await import("../app/lib/totp-vault.ts");
  const { randomBytes } = await import("node:crypto");
  const a = randomBytes(32).toString("base64url");
  const b = randomBytes(32).toString("base64url");
  const keys = await totpKeys(a + "," + b);
  const seed = "A".repeat(32);
  for (const invalid of [undefined, "", a + ",", "bad", a + "," + a, "Z".repeat(43), [a, b, a].join(",")]) {
    await assert.rejects(totpKeys(invalid));
  }
  assert.ok(!keys[0].key.extractable);
  const first = await sealTotp(1, seed, keys[0]);
  assert.notEqual(first, await sealTotp(1, seed, keys[0]));
  assert.equal(await openTotp(1, first, keys), seed);
  assert.equal(await openTotp(1, seed, []), seed);
  assert.equal(isTotpSeed(first), false);
  await assert.rejects(openTotp(2, first, keys));
  await assert.rejects(openTotp(1, first, keys.slice(1)));
  await assert.rejects(sealTotp(1, first, keys[1]));
  const tampered = first.slice(0, -1) + (first.endsWith("A") ? "B" : "A");
  for (const bad of ["", "A".repeat(31), tampered, first + "0", first.replace(":v1:", ":v2:"), first.replace(keys[0].id, keys[1].id)]) {
    await assert.rejects(openTotp(1, bad, keys));
  }
});

test("TOTP release preflight rejects an unavailable key, unknown formats, and incomplete reads without fetching secrets", async t => {
  const { DatabaseSync } = await import("node:sqlite");
  const { randomBytes } = await import("node:crypto");
  const { deploymentKeys, verifyTotpDeployment } = await import("../scripts/totp-release.mjs");
  const { sealTotp, totpKeys } = await import("../app/lib/totp-vault.ts");
  const a = randomBytes(32).toString("base64url");
  const b = randomBytes(32).toString("base64url");
  assert.equal(deploymentKeys(a, b, "B"), b + "," + a);
  assert.equal(deploymentKeys(a, ""), a);
  assert.throws(() => deploymentKeys("", b, "A"));
  assert.throws(() => deploymentKeys(a, b, "bad"));
  assert.throws(() => deploymentKeys(a + "," + b));
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE admin_account(two_factor_enabled INTEGER NOT NULL, totp_secret TEXT NOT NULL)");
  const dryRun = (cmd, args) => {
    const query = args[args.indexOf("--command") + 1];
    assert.match(query, /^SELECT count\(\*\) AS incompatible /);
    assert.ok(!args.join(" ").includes(a) && !args.join(" ").includes(b));
    const rows = db.prepare(query).all();
    assert.deepEqual(Object.keys(rows[0]), ["incompatible"]);
    return { status: 0, stdout: JSON.stringify([{ success: true, results: rows }]) };
  };
  const check = (keys, run = dryRun) => verifyTotpDeployment(keys, "fake", {}, run);
  await check(a);
  db.exec("INSERT INTO admin_account VALUES(0, '')");
  await check(a);
  const replace = value => db.prepare("UPDATE admin_account SET two_factor_enabled=1,totp_secret=?").run(value);
  const seed = "A".repeat(32);
  replace(seed);
  await check(a);
  const sealed = await sealTotp(1, seed, (await totpKeys(a))[0]);
  replace(sealed);
  await check(a);
  await check(b + "," + a);
  await assert.rejects(check(b));
  for (const value of ["", "totp:v9:?", sealed.slice(0, -1), sealed.slice(0, -1) + "#",
    sealed.slice(0, -65) + "X" + sealed.slice(-64), sealed.slice(0, -81) + "@" + sealed.slice(-80)]) {
    replace(value);
    await assert.rejects(check(a));
  }
  for (const result of [{ status: 1 }, { status: 0, stdout: "[]" }, { status: 0, stdout: "not JSON" }]) {
    await assert.rejects(check(a, () => result));
  }
  const workflow = readFileSync(".github/workflows/cloudflare.yml", "utf8");
  assert.doesNotMatch(workflow.slice(0, workflow.indexOf("  deploy:")), /YUEXIAJI_TOTP/);
  assert.match(workflow, /environment: production[\s\S]+secrets\.YUEXIAJI_TOTP_KEY_A/);
});

test("verification and deployment share the patched Node 22 pin and lockfile engine floor", () => {
  const version = readFileSync(".nvmrc", "utf8").trim();
  assert.match(version, /^22\.\d+\.\d+$/);
  assert.ok(Number(version.split(".")[1]) >= 24, "Node 22.24.0 security update required");
  const manifest = JSON.parse(readFileSync("package.json", "utf8"));
  const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
  assert.equal(manifest.engines.node, ">=" + version + " <23");
  assert.deepEqual(lock.packages[""].engines, manifest.engines);
  const { verify, deploy } = parseYaml(readFileSync(".github/workflows/cloudflare.yml", "utf8")).jobs;
  for (const job of [verify, deploy]) {
    const setup = job.steps.find(step => step.uses?.startsWith("actions/setup-node@"));
    assert.equal(setup.with["node-version-file"], ".nvmrc");
    assert.equal(setup.with["node-version"], undefined, "an inline pin would override .nvmrc");
  }
});

test("the dependency audit gates installation in CI and the local deploy entry point", () => {
  const { verify } = parseYaml(readFileSync(".github/workflows/cloudflare.yml", "utf8")).jobs;
  const setup = verify.steps.findIndex(step => step.uses?.startsWith("actions/setup-node@"));
  const audit = verify.steps.findIndex(step => step.run === "npm run audit:deps");
  const install = verify.steps.findIndex(step => step.run === "npm ci");
  assert.ok(setup >= 0 && setup < audit && audit < install);
  assert.equal(verify.steps[audit].if, undefined);
  assert.ok(!verify.steps[audit]["continue-on-error"] && !verify["continue-on-error"]);
  const { scripts } = JSON.parse(readFileSync("package.json", "utf8"));
  assert.equal(scripts.deploy.split(" && ")[0], "npm run audit:deps");
});

test("npm audits the complete lock before install and rejects raised severities and registry errors", async t => {
  const { directory, put } = sandbox(t);
  const { scripts } = JSON.parse(readFileSync("package.json", "utf8"));
  assert.ok(scripts["audit:deps"]);
  const root = {
    name: "fixture", version: "1.0.0", dependencies: { runtime: "1.0.0" },
    devDependencies: { tooling: "1.0.0" }, optionalDependencies: { native: "1.0.0" },
  };
  put("package.json", JSON.stringify({ ...root, scripts: { "audit:deps": scripts["audit:deps"] } }));
  const lock = JSON.stringify({ lockfileVersion: 3, packages: {
    "": root,
    "node_modules/runtime": { version: "1.0.0", peerDependencies: { adapter: "1.0.0" } },
    "node_modules/adapter": { version: "1.0.0", peer: true },
    "node_modules/tooling": { version: "1.0.0", dev: true },
    "node_modules/native": { version: "1.0.0", optional: true, os: ["darwin"] },
  } });
  put("package-lock.json", lock);
  put(".npmrc", readFileSync(".npmrc", "utf8") + "\nomit[]=dev\nomit[]=optional\nomit[]=peer\n");
  put("scripts/audit-dependencies.mjs", readFileSync("scripts/audit-dependencies.mjs", "utf8"));
  let severity;
  let submitted;
  const registry = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const send = (status, data) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(data));
    if (severity === "unavailable") return send(503, { error: "mock registry unavailable" });
    if (req.url === "/tooling") return send(200, { name: "tooling", versions: { "1.0.0": { name: "tooling", version: "1.0.0" } } });
    if (req.url !== "/-/npm/v1/security/advisories/bulk") return send(404, {});
    const body = Buffer.concat(chunks);
    submitted = JSON.parse(req.headers["content-encoding"] === "gzip" ? gunzipSync(body) : body);
    send(200, severity ? { tooling: [{
      id: 123, title: "fixture advisory", url: "https://example.invalid/123", severity, vulnerable_versions: "<2.0.0",
    }] } : {});
  });
  await new Promise((resolve, reject) => registry.once("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(() => registry.close());
  const run = () => promisify(exec)("npm run --silent audit:deps -- --json", {
    cwd: directory, windowsHide: true, timeout: 20000,
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: directory, USERPROFILE: directory,
      TMPDIR: directory, TMP: directory, TEMP: directory,
      NODE_ENV: "production", npm_config_fetch_retries: "0", npm_config_registry: "http://127.0.0.1:" + registry.address().port,
    },
  });
  assert.equal(JSON.parse((await run()).stdout).metadata.vulnerabilities.total, 0);
  assert.deepEqual(submitted, { runtime: ["1.0.0"], tooling: ["1.0.0"], native: ["1.0.0"], adapter: ["1.0.0"] });
  severity = "moderate";
  assert.equal(JSON.parse((await run()).stdout).vulnerabilities.tooling.severity, severity);
  // Same ID and affected versions, but the registry raised the severity.
  for (severity of ["high", "critical"]) {
    await assert.rejects(run(), error => error.code === 1 && JSON.parse(error.stdout).vulnerabilities.tooling.severity === severity);
  }
  severity = "unavailable";
  await assert.rejects(run(), { code: 1 });
  assert.equal(readFileSync(join(directory, "package-lock.json"), "utf8"), lock);
  assert.ok(!readdirSync(directory).some(name => name.startsWith("yuexiaji-audit-")));
});

test("OpenList checks run in CI and polling is two minutes after the backup cron", () => {
  const { verify } = parseYaml(readFileSync(".github/workflows/cloudflare.yml", "utf8")).jobs;
  const check = verify.steps.find(step => step.run === "python3 -B tests/openlist_backup_test.py");
  assert.ok(check && !check.if && !check["continue-on-error"]);
  const { config } = ts.parseConfigFileTextToJson("wrangler.jsonc", readFileSync("wrangler.jsonc", "utf8"));
  assert.deepEqual(config.triggers.crons, ["*/5 * * * *"]);
  const timer = readFileSync("scripts/systemd/yuexiaji-openlist-backup.timer", "utf8");
  // Any additional trigger (including OnBootSec) could reintroduce a collision.
  assert.deepEqual(timer.match(/^On\w+=.*$/gm), ["OnCalendar=*:2/5"]);
  assert.match(timer, /^AccuracySec=1s$/m);
  assert.match(timer, /^Persistent=true$/m);
});

test("release actions are pinned and the same commit's complete artifact moves from verify to deploy", () => {
  const workflow = file => parseYaml(readFileSync(".github/workflows/" + file, "utf8"));
  const { verify, deploy } = workflow("cloudflare.yml").jobs;
  for (const job of [verify, deploy, ...Object.values(workflow("secret-scan.yml").jobs)]) {
    for (const { uses } of job.steps) if (uses) assert.match(uses, /^actions\/[\w-]+@[a-f0-9]{40}$/);
  }
  const artifact = (job, action) => {
    const steps = job.steps.filter(step => step.uses?.startsWith("actions/" + action + "-artifact@"));
    assert.equal(steps.length, 1);
    return steps[0];
  };
  const upload = artifact(verify, "upload");
  const download = artifact(deploy, "download");
  // Update these together after verifying an actual production handoff.
  assert.equal(upload.uses, "actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9"); // v7.0.2
  assert.equal(download.uses, "actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333"); // v8.0.2
  const name = "cloudflare-dist-${{ github.sha }}";
  assert.deepEqual(upload.with, {
    name, path: "dist/client\ndist/server\ndist/verified-release.json\n",
    "include-hidden-files": true, "if-no-files-found": "error", "retention-days": 7,
  });
  assert.equal(deploy.needs, "verify");
  assert.deepEqual(download.with, { name, path: "dist" });
});

test("release workflow limits production history reads to the master decision and preserves the final head check", () => {
  const workflow = readFileSync(".github/workflows/cloudflare.yml", "utf8");
  const verify = workflow.slice(workflow.indexOf("  verify:"), workflow.indexOf("      - name: Compare master"));
  assert.match(verify, /run: npm test\s+- name: [^\n]+\s+run: npx playwright install --with-deps --only-shell chromium webkit\s+- name: [^\n]+\s+run: npm run test:browser/);
  assert.equal(JSON.parse(readFileSync("package.json", "utf8")).scripts["test:browser"], "node --test tests/browser-review.mjs");
  assert.doesNotMatch(workflow, /github\.event\.before/);
  assert.match(workflow, /deployments: read/);
  assert.match(workflow, /id: changes\s+if: github\.ref == 'refs\/heads\/master' && github\.event_name != 'pull_request'[\s\S]*?run: node scripts\/production-changes\.mjs/);
  assert.match(workflow, /git\/ref\/heads\/master/);
  assert.match(workflow, /if: needs\.verify\.outputs\.deploy == 'true' && github\.event_name != 'pull_request' && github\.ref == 'refs\/heads\/master'/);
});

test("deployment verifies migrated fields before switching and keeps post-switch protocol checks", () => {
  const scripts = JSON.parse(readFileSync("package.json", "utf8")).scripts;
  assert.deepEqual(scripts["deploy:built"].split(" && "), [
    "npm run verify:release", "node scripts/record-deployment.mjs", "npm run db:migrate:remote",
    "npm run db:tables:remote", "npm run verify:production-schema", "node scripts/deploy-cloudflare-worker.mjs",
    "npm run verify:content-connector",
  ]);
  assert.equal(scripts["verify:production-schema"], "node scripts/verify-production-schema.mjs");
  const protocol = readFileSync("scripts/verify-content-connector.mjs", "utf8");
  assert.doesNotMatch(protocol, /remoteSchema|table_info/);
  assert.match(protocol, /await verifyOAuthSchema\(\)/);
  for (const path of ["/api/library-versions", "/api/agent/gallery/upload", "/mcp", "/connect/chatgpt/manage"]) {
    assert.ok(protocol.includes(path));
  }
});

test("the pre-switch gate stops for incomplete, missing or mismatched 0031–0041 definitions", async t => {
  const { DatabaseSync } = await import("node:sqlite");
  const { verifyProductionSchema, verifyOAuthSchema } = await import("../scripts/verify-production-schema.mjs");
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE d1_migrations(name TEXT PRIMARY KEY)");
  const migration = file => readFileSync(join("drizzle", file), "utf8");
  const files = readdirSync("drizzle").filter(file => file.endsWith(".sql")).sort();
  const retention = "0031_operation_retention.sql";
  const security = "0032_totp_step.sql";
  const aliases = "0033_tag_aliases.sql";
  const usage = "0034_agent_upload_usage.sql";
  const storage = "0035_storage_archive_uniqueness.sql";
  const redact = "0036_receipt_redact_index.sql";
  const lookups = "0037_import_upload_lookups.sql";
  const slots = "0038_agent_request_slots.sql";
  const snapshots = "0039_deletion_snapshot_lookup.sql";
  const coverAliases = "0040_backup_cover_aliases.sql";
  const tableVersions = "0041_backup_table_versions.sql";
  // Exercise these migrations in stages. 0036 needs the column added by 0031.
  const staged = [retention, security, aliases, usage, storage, redact, lookups, slots, snapshots, coverAliases, tableVersions];
  for (const name of files) {
    db.prepare("INSERT INTO d1_migrations(name) VALUES(?)").run(name);
    if (name < retention) db.exec(migration(name));
  }
  const read = sql => remoteSchema(sql, async () => ({
    stdout: JSON.stringify(sql.split(";").map(q => q.trim()).filter(Boolean)
      .map(query => ({ success: true, results: db.prepare(query).all() }))),
  }));
  const steps = JSON.parse(readFileSync("package.json", "utf8")).scripts["deploy:built"].split(" && ");
  const trace = [];
  // The only step executed is the validator above backed by in-memory SQLite.
  const simulate = async () => {
    trace.length = 0;
    for (const step of steps) {
      trace.push(step);
      if (step === "npm run verify:production-schema") await verifyProductionSchema(read);
    }
  };
  const blocked = async error => {
    await assert.rejects(simulate(), error);
    assert.equal(trace.at(-1), "npm run verify:production-schema");
    assert.ok(!trace.includes("node scripts/deploy-cloudflare-worker.mjs"));
  };
  await blocked(/deletion_snapshot/);
  const [first, second] = migration(retention).split("--> statement-breakpoint");
  db.exec(first);
  await blocked(/redact_after/);
  db.exec(second);
  db.exec("INSERT INTO agent_operations(user_key,agent,idempotency_key,resource,action,created_at) VALUES('fixture','nova','old','gallery_asset','upload',1)");
  const uploadSql = migration(usage).split("--> statement-breakpoint");
  for (const column of ["upload_confirmed_at", "upload_display_bytes", "upload_preview_bytes"]) {
    await blocked(new RegExp(column));
    db.exec("SAVEPOINT invalid; ALTER TABLE agent_operations ADD " + column + " INTEGER DEFAULT 0");
    await blocked(/nullable migration definition/);
    db.exec("ROLLBACK TO invalid; RELEASE invalid");
    db.exec(uploadSql.shift());
  }
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM agent_operations WHERE upload_confirmed_at IS NULL AND upload_display_bytes IS NULL AND upload_preview_bytes IS NULL").get().n, 1);
  await blocked(/last_totp_step/);
  db.exec("SAVEPOINT invalid; ALTER TABLE admin_account ADD last_totp_step TEXT");
  await blocked(/last_totp_step/);
  db.exec("ROLLBACK TO invalid; RELEASE invalid");
  db.exec(migration(security));
  await blocked(/tag_aliases_json/);
  db.exec("SAVEPOINT invalid; ALTER TABLE user_state ADD tag_aliases_json TEXT NOT NULL DEFAULT '[]'");
  await blocked(/tag_aliases_json/);
  db.exec("ROLLBACK TO invalid; RELEASE invalid");
  db.exec(migration(aliases));
  await blocked(/agent_operations_user_upload_idx/);
  db.exec("SAVEPOINT invalid; CREATE INDEX agent_operations_user_upload_idx ON agent_operations(user_key,upload_confirmed_at) WHERE upload_confirmed_at IS NULL");
  await blocked(/filter mismatch/);
  db.exec("ROLLBACK TO invalid; RELEASE invalid");
  db.exec(uploadSql.shift());
  const [archiveKey, location] = migration(storage).split("--> statement-breakpoint");
  for (const [definition, index, modified] of [
    [archiveKey, /media_storage_links_archive_key_idx/, archiveKey.replace("UNIQUE ", "")],
    [location, /media_storage_links_location_idx/, location.replace(" AND ", " OR ")],
  ]) {
    await blocked(index);
    for (const invalid of [modified, definition.replace("`provider`,", ""), definition.replace("<> ''", "<> ' '")]) {
      db.exec("SAVEPOINT wrong_index");
      db.exec(invalid);
      db.exec(definition); // IF NOT EXISTS cannot repair a wrong definition.
      await blocked(index);
      db.exec("ROLLBACK TO wrong_index; RELEASE wrong_index");
    }
    db.exec(definition);
  }
  const redactSql = migration(redact);
  await blocked(/agent_operations_redact_idx/);
  for (const invalid of [
    redactSql.replace("`redact_after`,`id`", "`id`,`redact_after`"),
    redactSql.replace(",`id`", ""),
    redactSql.replace(",`retry_safe`", ""),
    redactSql.replace("IS NOT NULL", "IS NULL"),
    redactSql.replace("BETWEEN 200 AND 499", "BETWEEN 200 AND 500"),
    redactSql.replace("'upload'", "'UPLOAD'"),
    redactSql.replace("'upload'", "'up load'"),
    redactSql.replace(" = 0", " = 1"),
    redactSql.replace(/ WHERE .+;/, ";"),
    redactSql.replace("CREATE INDEX", "CREATE UNIQUE INDEX"),
  ]) {
    assert.notEqual(invalid, redactSql);
    db.exec("SAVEPOINT wrong_redact_index");
    db.exec(invalid);
    db.exec(redactSql); // IF NOT EXISTS leaves the incorrect definition in place.
    await blocked(/agent_operations_redact_idx/);
    db.exec("ROLLBACK TO wrong_redact_index; RELEASE wrong_redact_index");
  }
  db.exec(redactSql);
  db.exec(redactSql);
  const lookupSql = migration(lookups);
  for (const statement of lookupSql.split("--> statement-breakpoint")) {
    const name = /CREATE INDEX IF NOT EXISTS `(\w+)`/.exec(statement)[1];
    await blocked(new RegExp(name));
    const invalid = statement.includes("$.imageHash") ? statement.replace("$.imageHash", "$.imagehash")
      : statement.includes(" WHERE ") ? statement.replace(/ WHERE .+;/, ";")
      : statement.replace("CREATE INDEX", "CREATE UNIQUE INDEX");
    assert.notEqual(invalid, statement);
    db.exec("SAVEPOINT bad_lookup");
    db.exec(invalid);
    db.exec(lookupSql);
    await blocked(new RegExp(name));
    db.exec("ROLLBACK TO bad_lookup; RELEASE bad_lookup");
    db.exec(statement);
  }
  db.exec(lookupSql);
  const coverSql = migration(coverAliases);
  await blocked(/agent_operations_cover_alias_idx/);
  for (const bad of [
    coverSql.replace("$.thumbnailUrl", "$.thumbnailurl"),
    coverSql.replace("`user_key`,", ""),
    coverSql.replace("<> '/api/media-assets?v='", "= '/api/media-assets?v='"),
    coverSql.replace("BETWEEN 200 AND 299", "BETWEEN 200 AND 399"),
    coverSql.replace(/ WHERE .+;/, ";"),
  ]) {
    assert.notEqual(bad, coverSql);
    db.exec("SAVEPOINT bad_cover_alias");
    db.exec(bad);
    db.exec(coverSql);
    await blocked(/agent_operations_cover_alias_idx/);
    db.exec("ROLLBACK TO bad_cover_alias; RELEASE bad_cover_alias");
  }
  db.exec(coverSql);
  db.exec(coverSql);
  for (const suffix of ["", "(source_hash,user_key)", "(user_key,source_hash) WHERE source_hash <> ''"]) {
    db.exec("SAVEPOINT bad_restore; DROP INDEX restored_cover_hash_lookup");
    if (suffix) db.exec("CREATE INDEX restored_cover_hash_lookup ON restored_cover_hashes " + suffix);
    await blocked(/restored_cover_hash_lookup/);
    db.exec("ROLLBACK TO bad_restore; RELEASE bad_restore");
  }
  const slotSql = migration(slots);
  await blocked(/agent_request_slots/);
  for (const bad of [slotSql.replace(" WITHOUT ROWID", ""), slotSql.replace("`created_at`, `request_id`", "`request_id`, `created_at`"), slotSql.replace("`ip`", "`wrong`")]) {
    assert.notEqual(bad, slotSql);
    db.exec("SAVEPOINT bad_slots");
    db.exec(bad);
    db.exec(slotSql);
    await blocked(/agent_request_slots/);
    db.exec("ROLLBACK TO bad_slots; RELEASE bad_slots");
  }
  db.exec(slotSql);
  db.exec(slotSql);
  const snapshotSql = migration(snapshots);
  await blocked(/agent_operations_snapshot_idx/);
  for (const bad of [snapshotSql.replace("IS NOT NULL", "IS NULL"), snapshotSql.replace("`user_key`,`id`", "`id`,`user_key`")]) {
    assert.notEqual(bad, snapshotSql);
    db.exec("SAVEPOINT bad_snapshot");
    db.exec(bad);
    db.exec(snapshotSql);
    await blocked(/agent_operations_snapshot_idx/);
    db.exec("ROLLBACK TO bad_snapshot; RELEASE bad_snapshot");
  }
  db.exec(snapshotSql);
  db.exec(snapshotSql);
  await blocked(/backup_subjects/);
  const versionSql = migration(tableVersions);
  for (const [broken, error] of [
    [versionSql.replace("ADD `backup_images` text", "ADD `backup_images` integer"), /backup_images/],
    [versionSql.replace("WHERE id = 1;", "WHERE id = 2;"), /not initialized/],
    [versionSql.replace("SET backup_links = hex(randomblob(16)),", "SET backup_links = backup_links,"), /backup cache trigger/],
    [versionSql.replace("OLD.type = 'anime' OR NEW.type = 'anime'", "NEW.type = 'anime'"), /backup cache trigger/],
  ]) {
    assert.notEqual(broken, versionSql);
    db.exec("SAVEPOINT bad_version");
    db.exec(broken);
    await blocked(error);
    db.exec("ROLLBACK TO bad_version; RELEASE bad_version");
  }
  for (const name of files) if (name >= tableVersions) db.exec(migration(name));
  await simulate();
  assert.deepEqual(trace, steps);
  for (const file of staged) {
    db.prepare("DELETE FROM d1_migrations WHERE name=?").run(file);
    await blocked(/migration not recorded/);
    db.prepare("INSERT INTO d1_migrations(name) VALUES(?)").run(file);
  }
  await verifyOAuthSchema(read);
  db.exec("ALTER TABLE mcp_oauth_clients RENAME COLUMN client_name TO gone");
  await assert.rejects(verifyOAuthSchema(read), /client_name/);
  await blocked(/client_name/);
  db.exec("ALTER TABLE mcp_oauth_clients RENAME COLUMN gone TO client_name");
  db.exec("DROP TRIGGER library_version_media_storage_links_update");
  await blocked(/cache trigger/);
});

test("production history reads ordered deployment statuses, never workflow success alone", async () => {
  const { productionHistory } = await import("../scripts/production-changes.mjs");
  const nodes = [{ commitOid: "a".repeat(40) }];
  const rows = productionHistory("fixture/demo", (command, args) => {
    assert.equal(command, "gh");
    assert.deepEqual(args.slice(0, 2), ["api", "graphql"]);
    assert.ok(args.includes("owner=fixture") && args.includes("name=demo"));
    assert.match(args[3], /environments: \["production"\]/);
    assert.match(args[3], /CREATED_AT, direction: DESC/);
    assert.match(args[3], /latestStatus \{ state \}/);
    return JSON.stringify({ data: { repository: { deployments: { nodes } } } });
  });
  assert.deepEqual(rows, nodes);
  for (const partial of [
    { data: { repository: { deployments: { nodes } } }, errors: [{}] },
    { data: { repository: { deployments: { nodes: [null] } } } },
  ]) assert.throws(() => productionHistory("fixture/demo", () => JSON.stringify(partial)), /Incomplete/);
});

test("offline inventory withholds counts on unreadable backdrops and rejects incomplete key lists privately", async t => {
  const { DatabaseSync } = await import("node:sqlite");
  const { createHash } = await import("node:crypto");
  let db;
  t.after(() => db?.close());
  const { directory, put } = sandbox(t);
  const database = join(directory, "offline.sqlite");
  const inventory = join(directory, "objects.json");
  const user = "fixture";
  const key = "media-assets/" + createHash("sha256").update(user).digest("hex") + "/gallery/000123";
  db = new DatabaseSync(database);
  db.exec(`
    CREATE TABLE user_subjects(user_key TEXT, image TEXT, thumbnail TEXT, metadata TEXT, note TEXT);
    CREATE TABLE user_subject_images(user_key TEXT, thumbnail TEXT);
    CREATE TABLE user_devices(user_key TEXT, cover_image TEXT, receipt_image TEXT, review TEXT);
    CREATE TABLE media_storage_links(user_key TEXT, url TEXT, path TEXT, note TEXT);
    INSERT INTO user_subjects VALUES('fixture','','','{}',''), ('other','','','broken','');
  `);
  put("objects.json", JSON.stringify([key, key + ".wall-v1.webp"]));
  const run = () => JSON.parse(execFileSync(process.execPath, ["scripts/asset-inventory.mjs", database, inventory, user],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
  const url = "/api/media-assets?v=000123&ref=0";
  const metadata = JSON.stringify({ backdropImage: url });
  const set = db.prepare("UPDATE user_subjects SET metadata=? WHERE user_key='fixture'");
  set.run(metadata);
  assert.deepEqual(run(), { references: 1, restored: 1, invalid: 0, objects: 2, candidates: 0, missing: 0 });
  for (const damaged of [metadata.slice(0, -1), JSON.stringify({ backdropImage: [url] }), JSON.stringify([url])]) {
    set.run(damaged);
    const { warning, ...counts } = run();
    assert.deepEqual(counts, { references: 0, restored: 0, invalid: 1, objects: 2, candidates: null, missing: 0 });
    assert.match(warning, /用户域/);
    assert.equal(db.prepare("SELECT metadata FROM user_subjects WHERE user_key='fixture'").get().metadata, damaged);
  }
  for (const malformed of [JSON.stringify([key]).slice(0, -1), JSON.stringify(key), JSON.stringify([key, null])]) {
    put("objects.json", malformed);
    assert.throws(run, error => {
      assert.equal(error.stdout, "");
      assert.doesNotMatch(error.stderr, /media-assets|000123/);
      assert.match(error.stderr, /离线对象清单/);
      return true;
    });
  }
});
