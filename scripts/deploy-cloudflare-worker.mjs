import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyOutput } from "./verified-output.mjs";
import { checkReleaseSource } from "./check-release-source.mjs";
import { deploymentKeys, verifyTotpDeployment } from "./totp-release.mjs";

checkReleaseSource(process.cwd());
verifyOutput("verify");
const { YUEXIAJI_OPENLIST_BACKUP_TOKEN: token, YUEXIAJI_TOTP_KEY_A: slotA, YUEXIAJI_TOTP_KEY_B: slotB,
  YUEXIAJI_TOTP_ACTIVE: active, ...env } = process.env;
const args = ["deploy", "--config", "wrangler.jsonc"];
const wrangler = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url));
let directory;
try {
  const bindings = {};
  if (env.GITHUB_ACTIONS === "true" || slotA || slotB || active) {
    const setting = deploymentKeys(slotA, slotB, active || "A");
    await verifyTotpDeployment(setting, wrangler, env);
    bindings.YUEXIAJI_TOTP_KEYS = setting;
  }
  if (token) {
    if (!/^[A-Za-z0-9_-]{43,128}$/.test(token)) throw new Error("Invalid OpenList backup token");
    bindings.YUEXIAJI_OPENLIST_BACKUP_TOKEN = token;
  }
  if (Object.keys(bindings).length) {
    directory = await mkdtemp(join(tmpdir(), "yuexiaji-worker-"));
    const secrets = join(directory, "secrets.json");
    await writeFile(secrets, JSON.stringify(bindings), { mode: 0o600 });
    args.push("--secrets-file", secrets);
  }
  const child = spawnSync(process.execPath, [wrangler, ...args], { env, stdio: "inherit" });
  process.exitCode = child.status ?? 1;
} finally {
  if (directory) await rm(directory, { recursive: true, force: true });
}
