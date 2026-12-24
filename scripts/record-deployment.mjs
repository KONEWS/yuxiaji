import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function previousVersions(history) {
  if (!Array.isArray(history)) throw new Error("无法读取部署列表");
  if (!history.length) return "首次部署，无旧版本";
  if (!history.every(entry => Number.isFinite(Date.parse(entry.created_on)))) throw new Error("部署时间无效");
  const latest = history.toSorted((a, b) => Date.parse(b.created_on) - Date.parse(a.created_on))[0];
  if (!Array.isArray(latest.versions) || !latest.versions.length) throw new Error("部署缺少版本");
  const versions = latest.versions.map(({ version_id: id, percentage }) => {
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id) ||
        !Number.isFinite(percentage) || percentage < 0 || percentage > 100) throw new Error("部署版本格式无效");
    return id + " (" + percentage + "%)";
  });
  const total = latest.versions.reduce((sum, entry) => sum + entry.percentage, 0);
  if (Math.abs(total - 100) > 0.0001) throw new Error("版本流量总和不等于 100%");
  return versions.join(", ");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const bin = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url));
  const data = execFileSync(process.execPath, [bin, "deployments", "list", "--json", "--config", "wrangler.jsonc"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const summary = "部署前 Worker 版本及流量比例 · " + previousVersions(JSON.parse(data));
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + "\n");
}
