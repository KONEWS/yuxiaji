import { spawnSync } from "node:child_process";
import { totpKeys, totpPrefix } from "../app/lib/totp-vault.ts";

// A and B are independent, write-only environment secrets. Keep both while
// rotating so neither the runner nor the operator has to export an old key.
export function deploymentKeys(a, b, slot = "A") {
  if (!["A", "B"].includes(slot)) throw new Error("Invalid TOTP key slot");
  const [active, previous] = slot === "A" ? [a, b] : [b, a];
  if (!active || [active, previous].some(item => item && !/^[A-Za-z0-9_-]{43}$/.test(item))) {
    throw new Error("Configure the active TOTP key in the production environment");
  }
  return previous ? active + "," + previous : active;
}

// The runner sees only aggregate counts. Key IDs are derived locally. Raw
// seeds, recovery codes and ciphertext never leave the database in this check.
export async function verifyTotpDeployment(setting, wrangler, env, run = spawnSync) {
  const keys = await totpKeys(setting);
  const conditions = keys.map(key => {
    const prefix = totpPrefix(key);
    const size = prefix.length;
    return `(substr(totp_secret,1,${size})='${prefix}' AND length(totp_secret)=${size + 81}
      AND substr(totp_secret,${size + 1},16) NOT GLOB '*[^A-Za-z0-9_-]*'
      AND substr(totp_secret,${size + 17},1)=':'
      AND substr(totp_secret,${size + 18}) NOT GLOB '*[^A-Za-z0-9_-]*')`;
  });
  const legacy = "(length(totp_secret)=32 AND totp_secret NOT GLOB '*[^A-Z2-7]*')";
  const sql = "SELECT count(*) AS incompatible FROM admin_account WHERE NOT (" +
    "(two_factor_enabled=0 AND totp_secret='') OR " +
    "(two_factor_enabled=1 AND (" + [legacy, ...conditions].join(" OR ") + ")))";
  const result = run(process.execPath, [
    wrangler, "d1", "execute", "yuexiaji-db", "--remote", "--config", "wrangler.jsonc", "--command", sql, "--json",
  ], { encoding: "utf8", env, timeout: 60_000, windowsHide: true });
  let output;
  try { if (result.status === 0) output = JSON.parse(result.stdout); } catch { /* fail closed */ }
  const row = output?.[0];
  if (!Array.isArray(output) || output.length !== 1 || row?.success !== true || row.results?.length !== 1 ||
      row.results[0]?.incompatible !== 0) {
    throw new Error("TOTP deployment preflight failed. Check D1 and retain all keys needed by the current account.");
  }
  console.log("Verified TOTP storage compatibility before deployment");
}
