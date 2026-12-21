import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyOutput } from "./verified-output.mjs";
import { checkReleaseSource } from "./check-release-source.mjs";

checkReleaseSource(process.cwd());
verifyOutput("verify");
const { YUEXIAJI_OPENLIST_BACKUP_TOKEN: token, ...env } = process.env;
const args = ["deploy", "--config", "wrangler.jsonc"];
const wrangler = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url));
let directory;
try {
  if (token) {
    if (!/^[A-Za-z0-9_-]{43,128}$/.test(token)) throw new Error("Invalid OpenList backup token");
    directory = await mkdtemp(join(tmpdir(), "yuexiaji-worker-"));
    const secrets = join(directory, "secrets.json");
    await writeFile(secrets, JSON.stringify({ YUEXIAJI_OPENLIST_BACKUP_TOKEN: token }), { mode: 0o600 });
    args.push("--secrets-file", secrets);
  }
  const child = spawnSync(process.execPath, [wrangler, ...args], { env, stdio: "inherit" });
  process.exitCode = child.status ?? 1;
} finally {
  if (directory) await rm(directory, { recursive: true, force: true });
}
