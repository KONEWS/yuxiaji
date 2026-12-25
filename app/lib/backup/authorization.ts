import { timingSafeEqualText, type getAdminSession } from "../admin-auth";

type Session = NonNullable<Awaited<ReturnType<typeof getAdminSession>>>;
export type BackupScope =
  | ["download" | "upload" | "upload-for-restore" | "continue" | "preview", string, string]
  | ["restore", string, string, string, string];

const encoder = new TextEncoder();

// A session cookie alone cannot mint grants. Rotation of the password,
// session or TOTP setup invalidates every outstanding grant.
async function signature({ account, session }: Session, scope: BackupScope, expiresAt: number) {
  const key = await crypto.subtle.importKey(
    "raw", encoder.encode(account.passwordHash), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const data = JSON.stringify([
    "backup-v1", session.sessionTokenHash, account.twoFactorEnabled, account.totpSecret, scope, expiresAt,
  ]);
  const mac = await crypto.subtle.sign("HMAC", key, encoder.encode(data));
  return btoa(String.fromCharCode(...new Uint8Array(mac)));
}

export async function issueBackupGrant(current: Session, scope: BackupScope) {
  const expiresAt = Date.now() + (scope[0] === "download" ? 5 : 15) * 60_000;
  return { grant: `${expiresAt}.${await signature(current, scope, expiresAt)}`, expiresAt };
}

export async function checkBackupGrant(current: Session, scope: BackupScope, grant: unknown) {
  if (typeof grant === "string" && /^\d{13}\.[A-Za-z0-9+/]{43}=$/.test(grant)) {
    const expiresAt = Number(grant.slice(0, 13));
    if (expiresAt > Date.now() && timingSafeEqualText(grant.slice(14), await signature(current, scope, expiresAt))) {
      return null;
    }
  }
  return Response.json({ error: "请重新验证身份后继续。", code: "backup_auth_required" }, {
    status: 401, headers: { "cache-control": "no-store" },
  });
}

// Preserve the scope signed at upload-start across every image. Only an
// explicit upload-for-restore can receive a preview grant upon completion.
export async function checkUploadGrant(current: Session, user: string, id: string, grant: unknown) {
  const restore = ["upload-for-restore", user, id] satisfies BackupScope;
  if (!await checkBackupGrant(current, restore, grant)) return restore;
  const upload = ["upload", user, id] satisfies BackupScope;
  return await checkBackupGrant(current, upload, grant) ?? upload;
}
