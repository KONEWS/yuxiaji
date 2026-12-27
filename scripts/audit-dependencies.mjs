import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const npm = process.env.npm_execpath;
if (!npm) throw new Error("请通过 npm run audit:deps 执行依赖审计");

// npm 10 can reuse the previous severity when an advisory's ID and range
// stay the same. Keep cached advisories out of this run and npm ci's cache.
const cache = mkdtempSync(join(tmpdir(), "yuexiaji-audit-"));
try {
  const result = spawnSync(process.execPath, [
    npm, "audit", "--audit", "--package-lock-only", "--cache", cache,
    "--include=prod", "--include=dev", "--include=optional", "--include=peer",
    "--audit-level=high", ...(process.argv.includes("--json") ? ["--json"] : []),
  ], { stdio: "inherit", windowsHide: true });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(cache, { recursive: true, force: true });
}
