import { openTotp, sealTotp, totpKeys, totpPrefix } from "./totp-vault.ts";

// This runs inside the existing Worker cron only. Neither the deploy runner nor
// an HTTP client needs to read the seed. Never propagate a D1 error with binds.
export async function migrateTotp(db: D1Database, setting?: string) {
  try {
    const row = await db.prepare(
      "SELECT id, totp_secret FROM admin_account WHERE id=1 AND two_factor_enabled=1",
    ).first<{ id: number; totp_secret: string }>();
    if (!row) return "inactive";
    const keys = await totpKeys(setting);
    const seed = await openTotp(row.id, row.totp_secret, keys);
    if (row.totp_secret.startsWith(totpPrefix(keys[0]))) return "current";

    const sealed = await sealTotp(row.id, seed, keys[0]);
    if (await openTotp(row.id, sealed, [keys[0]]) !== seed) throw new Error();
    // Do not reset the last-used time step, change recovery codes or restore
    // an enrollment that was replaced/disabled while crypto was running.
    const updated = await db.prepare(
      "UPDATE admin_account SET totp_secret=? WHERE id=? AND two_factor_enabled=1 AND totp_secret=? RETURNING id",
    ).bind(sealed, row.id, row.totp_secret).first<{ id: number }>();
    return updated ? "migrated" : "changed";
  } catch {
    throw new Error("无法验证或迁移两步验证密钥");
  }
}
