import { and, eq, ne, sql } from "drizzle-orm";
import { env } from "cloudflare:workers";
import { getDb } from "../../../../db";
import { adminAccount, adminSessions } from "../../../../db/schema";
import { newSessionCredential, createBackupCodes, csrfFailure, generateTotpSecret, getAdminSession, hashPassword, listSessions, publicAccount, requireAdminSession, sessionDurations, totpUri, matchingStep, totpFailure, writeAuthLog } from "../../../lib/admin-auth";
import { isTotpSeed, sealTotp, totpKeys } from "../../../lib/totp-vault";
import { sensitiveCheck } from "../../../lib/sensitive-check";

const allowedDurations = new Set<number>(sessionDurations());

function requestFieldNames(body: Record<string, unknown>) {
  return Object.keys(body).sort();
}

async function logSecurityWrite(request: Request, current: Awaited<ReturnType<typeof getAdminSession>> & object, event: string, metadata: Record<string, unknown>) {
  await writeAuthLog(request, event, {
    username: current.account.username,
    sessionId: current.session.id,
    metadata,
  });
}

export async function GET(request: Request) {
  const current = await requireAdminSession(request);
  if (current instanceof Response) return current;
  const sessions = await listSessions();
  return Response.json({ account: publicAccount(current.account), durations: sessionDurations(), sessions: sessions.map((session) => ({ id: session.id, deviceName: session.deviceName || "", userAgent: session.userAgent, ip: session.ip, createdAt: session.createdAt, lastUsedAt: session.lastUsedAt, expiresAt: session.expiresAt, current: session.id === current.session.id })) }, { headers: { "cache-control": "no-store" } });
}

export async function POST(request: Request) {
  const csrf = csrfFailure(request);
  if (csrf) return csrf;
  const current = await requireAdminSession(request);
  if (current instanceof Response) return current;
  let body: Record<string, unknown>;
  try { body = await request.json() as Record<string, unknown>; } catch { return Response.json({ error: "请求体必须是 JSON" }, { status: 400 }); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return Response.json({ error: "请求体必须是 JSON 对象" }, { status: 400 });
  const action = typeof body.action === "string" && body.action
    ? body.action
    : typeof body.username === "string" ? "username"
    : typeof body.newPassword === "string" ? "password"
    : "";
  const patchEvent = request.method === "PATCH" ? "security_patch_received" : "security_update_received";
  await logSecurityWrite(request, current, patchEvent, {
    fields: requestFieldNames(body),
    branch: action || "unknown",
  });
  try {
    if (["session-delete-all", "2fa-start"].includes(action)) {
      const check = await sensitiveCheck(request, current.account, body);
      if (check) return check;
    }
    if (action === "duration") {
      const duration = typeof body.sessionDuration === "string" || typeof body.sessionDuration === "number" ? Number(body.sessionDuration) : NaN;
      if (!allowedDurations.has(duration)) return Response.json({ error: "不支持的 Session 时长" }, { status: 400 });
      const check = await sensitiveCheck(request, current.account, body);
      if (check) return check;
      await getDb().update(adminAccount).set({ sessionDuration: duration, updatedAt: new Date() }).where(eq(adminAccount.id, current.account.id));
      return Response.json({ ok: true, sessionDuration: duration });
    }
    if (action === "session-delete") {
      const id = typeof body.id === "string" || typeof body.id === "number" ? Number(body.id) : NaN;
      if (!Number.isSafeInteger(id) || id <= 0) return Response.json({ error: "缺少 Session id" }, { status: 400 });
      const [target] = await getDb().select({ id: adminSessions.id }).from(adminSessions).where(eq(adminSessions.id, id)).limit(1);
      if (!target) return Response.json({ error: "Session 不存在" }, { status: 404 });
      const check = await sensitiveCheck(request, current.account, body);
      if (check) return check;
      await getDb().delete(adminSessions).where(eq(adminSessions.id, id));
      await writeAuthLog(request, "session_revoked", { username: current.account.username, sessionId: id });
      const headers = id === current.session.id ? { "set-cookie": (await import("../../../lib/admin-auth")).clearSessionCookie() } : undefined;
      return Response.json({ ok: true }, { headers });
    }
    if (action === "session-rename") {
      const id = Number(body.id);
      const deviceName = typeof body.deviceName === "string" ? body.deviceName.trim().slice(0, 60) : "";
      if (!Number.isInteger(id) || id <= 0) return Response.json({ error: "缺少 Session id" }, { status: 400 });
      if (!deviceName) return Response.json({ error: "设备名称不能为空" }, { status: 400 });
      const updatedRows = await getDb().update(adminSessions).set({ deviceName }).where(eq(adminSessions.id, id)).returning({ id: adminSessions.id, deviceName: adminSessions.deviceName });
      await logSecurityWrite(request, current, "security_update_result", { branch: "session-rename", updateRows: updatedRows.length });
      if (!updatedRows.length) return Response.json({ error: "Session 不存在" }, { status: 404 });
      await writeAuthLog(request, "session_renamed", { username: current.account.username, sessionId: id, metadata: { deviceName } });
      return Response.json({ ok: true, ...updatedRows[0] });
    }
    if (action === "session-delete-all") {
      await getDb().delete(adminSessions);
      await writeAuthLog(request, "session_revoked_all", { username: current.account.username });
      return Response.json({ ok: true }, { headers: { "set-cookie": (await import("../../../lib/admin-auth")).clearSessionCookie() } });
    }
    if (action === "2fa-start") {
      if (!await totpKeys(env.YUEXIAJI_TOTP_KEYS).catch(() => null)) return totpFailure();
      const secret = generateTotpSecret();
      return Response.json({ ok: true, secret, otpauthUri: totpUri(secret, current.account.username) }, { headers: { "cache-control": "no-store" } });
    }
    if (action === "2fa-enable") {
      if (current.account.twoFactorEnabled) return Response.json({ error: "两步验证已启用" }, { status: 409 });
      const check = await sensitiveCheck(request, current.account, { ...body, currentPassword: body.currentPassword || "" });
      if (check) return check;
      const secret = typeof body.secret === "string" ? body.secret.trim().toUpperCase() : "";
      const code = typeof body.totpCode === "string" ? body.totpCode : "";
      const step = isTotpSeed(secret) && await matchingStep(secret, code, Date.now());
      if (step === false) return Response.json({ error: "请先输入有效的 TOTP 验证码" }, { status: 400 });
      const encrypted = await totpKeys(env.YUEXIAJI_TOTP_KEYS)
        .then(([active]) => sealTotp(current.account.id, secret, active)).catch(() => null);
      if (!encrypted) return totpFailure();
      const backup = await createBackupCodes(10);
      const [changed] = await getDb().update(adminAccount).set({
        totpSecret: encrypted, twoFactorEnabled: true, lastTotpStep: step,
        backupCodes: JSON.stringify(backup.hashes), updatedAt: new Date(),
      }).where(and(eq(adminAccount.id, current.account.id), eq(adminAccount.twoFactorEnabled, false),
        eq(adminAccount.passwordHash, current.account.passwordHash))).returning({ id: adminAccount.id });
      if (!changed) return Response.json({ error: "账户状态已变化，请重新核对" }, { status: 409 });
      await writeAuthLog(request, "two_factor_enabled", { username: current.account.username });
      return Response.json({ ok: true, backupCodes: backup.plain }, { headers: { "cache-control": "no-store" } });
    }
    if (action === "2fa-disable") {
      const check = await sensitiveCheck(request, current.account, body);
      if (check) return check;
      const [disabled] = await getDb().update(adminAccount).set({ lastTotpStep: null, totpSecret: "", twoFactorEnabled: false, backupCodes: "[]", updatedAt: new Date() })
        .where(and(eq(adminAccount.id, current.account.id), eq(adminAccount.twoFactorEnabled, true),
          eq(adminAccount.totpSecret, current.account.totpSecret))).returning({ id: adminAccount.id });
      if (!disabled) return Response.json({ error: "两步验证状态已变化，请刷新后重试" }, { status: 409 });
      await writeAuthLog(request, "two_factor_disabled", { username: current.account.username });
      return Response.json({ ok: true });
    }
    if (action === "recovery-regenerate") {
      const check = await sensitiveCheck(request, current.account, body);
      if (check) return check;
      const backup = await createBackupCodes(10);
      const [updated] = await getDb().update(adminAccount).set({ backupCodes: JSON.stringify(backup.hashes), updatedAt: new Date() })
        .where(and(eq(adminAccount.id, current.account.id), eq(adminAccount.twoFactorEnabled, true),
          eq(adminAccount.totpSecret, current.account.totpSecret))).returning({ id: adminAccount.id });
      if (!updated) return Response.json({ error: "两步验证状态已变化，请刷新后重试" }, { status: 409 });
      await writeAuthLog(request, "recovery_codes_regenerated", { username: current.account.username });
      return Response.json({ ok: true, backupCodes: backup.plain }, { headers: { "cache-control": "no-store" } });
    }
    if (action === "password") {
      const nextPassword = typeof body.newPassword === "string" ? body.newPassword : "";
      if (nextPassword.length < 12 || nextPassword.length > 256) return Response.json({ error: "新密码长度需为 12-256 位" }, { status: 400 });
      const check = await sensitiveCheck(request, current.account, body);
      if (check) return check;
      const db = getDb();
      const rotated = await newSessionCredential(current.account.sessionDuration);
      const now = new Date();
      const [, updatedRows] = await db.batch([
        db.select({ guard: sql`CASE WHEN EXISTS(SELECT 1 FROM admin_sessions WHERE id=${current.session.id}
          AND session_token_hash=${current.session.sessionTokenHash}) THEN 1 ELSE json('session_changed') END` }).from(adminAccount),
        db.update(adminAccount).set({ passwordHash: await hashPassword(nextPassword), mustChangePassword: false, updatedAt: now })
          .where(eq(adminAccount.id, current.account.id)).returning({ id: adminAccount.id, mustChangePassword: adminAccount.mustChangePassword }),
        db.delete(adminSessions).where(ne(adminSessions.id, current.session.id)),
        db.update(adminSessions).set({ sessionTokenHash: rotated.hash, lastUsedAt: now,
          expiresAt: new Date(now.getTime() + current.account.sessionDuration * 1000) }).where(eq(adminSessions.id, current.session.id)),
      ]);
      const updated = updatedRows[0];
      const [freshAccount] = await getDb().select({ mustChangePassword: adminAccount.mustChangePassword }).from(adminAccount).where(eq(adminAccount.id, current.account.id)).limit(1);
      const setupCompleted = Boolean(freshAccount) && freshAccount.mustChangePassword !== true && Number(freshAccount.mustChangePassword) !== 1;
      await logSecurityWrite(request, current, "security_update_result", { branch: "password", updateRows: updatedRows.length, mustChangePassword: setupCompleted ? false : freshAccount?.mustChangePassword ?? null });
      if (!updated || !setupCompleted) throw new Error("首次密码设置状态未能保存");
      await writeAuthLog(request, "password_changed", { username: current.account.username, sessionId: current.session.id });
      return Response.json({ ok: true, setupCompleted: true, mustChangePassword: false, updateRows: updatedRows.length }, { headers: { "set-cookie": rotated.cookie, "cache-control": "no-store" } });
    }
    if (action === "username") {
      const username = typeof body.username === "string" ? body.username.trim() : "";
      if (!/^[\p{L}\p{N}_.-]{2,40}$/u.test(username)) return Response.json({ error: "用户名需为 2-40 个字母、数字或常用符号" }, { status: 400 });
      const check = await sensitiveCheck(request, current.account, body);
      if (check) return check;
      const updatedRows = await getDb().update(adminAccount).set({ username, updatedAt: new Date() }).where(eq(adminAccount.id, current.account.id)).returning({ id: adminAccount.id, username: adminAccount.username });
      await logSecurityWrite(request, current, "security_update_result", { branch: "username", updateRows: updatedRows.length });
      if (!updatedRows.length) throw new Error("用户名更新未影响管理员记录");
      await writeAuthLog(request, "username_changed", { username, sessionId: current.session.id });
      return Response.json({ ok: true, username: updatedRows[0]?.username || username, updateRows: updatedRows.length });
    }
    return Response.json({ error: "未知安全操作" }, { status: 400 });
  } catch {
    console.error("Account security update failed");
    return Response.json({ error: "安全设置操作失败" }, { status: 500 });
  }
}

// Keep the security API compatible with clients that use resource-style
// PATCH for account updates. Both methods share the same guarded write path.
export function PATCH(request: Request) {
  return POST(request);
}
