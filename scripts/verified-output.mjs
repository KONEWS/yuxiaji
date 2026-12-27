import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const inputs = [
  "app", "db", "drizzle", "worker", "public", "scripts", "tests",
  ".nvmrc", ".npmrc", "package.json", "package-lock.json", "tsconfig.json", "vite.config.ts", "next.config.ts",
  "postcss.config.mjs", "drizzle.config.ts", "eslint.config.mjs", "wrangler.jsonc",
];

export function fingerprint(directory, names) {
  const hash = createHash("sha256");
  function include(relative) {
    const path = join(directory, relative);
    const entry = lstatSync(path);
    if (entry.isDirectory()) {
      for (const child of readdirSync(path).sort()) include(relative + "/" + child);
      return;
    }
    if (!entry.isFile()) throw new Error("发布输入必须是普通文件 " + relative);
    hash.update(JSON.stringify([relative, entry.size]) + "\n");
    hash.update(readFileSync(path));
  }
  names.forEach(include);
  return hash.digest("hex");
}

function checkRedirect(dir) {
  const redirect = join(dir, ".wrangler/deploy/config.json");
  if (!existsSync(redirect)) return;
  const { configPath, auxiliaryWorkers } = JSON.parse(readFileSync(redirect, "utf8"));
  if (resolve(dirname(redirect), configPath) !== join(dir, "dist/server/wrangler.json") || auxiliaryWorkers?.length) {
    throw new Error("Wrangler 发布路径与本次测试的 Worker 不一致");
  }
}

function checkDeploymentTarget(dir, account) {
  const source = join(dir, "wrangler.jsonc");
  const built = join(dir, "dist/server/wrangler.json");
  const { config, error } = ts.parseConfigFileTextToJson(source, readFileSync(source, "utf8"));
  const worker = JSON.parse(readFileSync(built, "utf8"));
  if (error || !config?.account_id || (account && account !== config.account_id)) {
    throw new Error("Cloudflare 账户与项目配置不一致");
  }
  const target = (file, settings) => {
    const [db] = settings.d1_databases ?? [];
    const [bucket] = settings.r2_buckets ?? [];
    if (!settings.name || !db?.database_id || !db.database_name || !bucket?.bucket_name ||
        settings.d1_databases.length !== 1 || settings.r2_buckets.length !== 1 ||
        db.binding !== "DB" || bucket.binding !== "BUCKET" || settings.images?.binding !== "IMAGES" ||
        settings.assets?.binding !== "ASSETS" ||
        resolve(dirname(file), settings.main) !== join(dir, "dist/server/index.js") ||
        resolve(dirname(file), settings.assets.directory) !== join(dir, "dist/client")) {
      throw new Error("Worker 入口、静态资源或存储绑定与项目要求不一致");
    }
    return [settings.account_id, settings.name, db.database_id, db.database_name, bucket.bucket_name];
  };
  const expected = target(source, config);
  if (target(built, worker).some((value, i) => value !== expected[i])) {
    throw new Error("构建产物的 Worker、账户、D1 或 R2 发布目标与项目配置不一致");
  }
}

export function verifyOutput(stage, dir = root, account = process.env.CLOUDFLARE_ACCOUNT_ID) {
  const pending = join(dir, ".sites-runtime/release-test.json");
  const proof = join(dir, "dist/verified-release.json");
  const read = path => JSON.parse(readFileSync(path, "utf8"));
  if (stage === "start") {
    mkdirSync(dirname(pending), { recursive: true });
    rmSync(proof, { force: true });
    writeFileSync(pending, JSON.stringify({ source: fingerprint(dir, inputs) }));
    return;
  }
  if (!["built", "pass", "verify"].includes(stage)) throw new Error("未知的发布校验步骤");
  const path = stage === "verify" ? proof : pending;
  if (!existsSync(path)) throw new Error("未找到当前构建的完整测试记录，请运行 npm test");
  const record = read(path);
  if (fingerprint(dir, inputs) !== record.source) throw new Error("源码、配置、迁移或测试有变动，请重新运行 npm test");
  checkRedirect(dir);
  checkDeploymentTarget(dir, stage === "verify" ? account : undefined);
  const output = fingerprint(dir, ["dist/client", "dist/server"]);
  if (stage === "built") {
    writeFileSync(pending, JSON.stringify({ ...record, output }));
    return;
  }
  if (output !== record.output) throw new Error("发布产物与测试产物不一致，请重新运行 npm test");
  if (stage === "pass") {
    writeFileSync(proof, JSON.stringify(record) + "\n");
    rmSync(pending);
  }
  console.log("Verified release files " + output.slice(0, 12));
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) verifyOutput(process.argv[2]);
