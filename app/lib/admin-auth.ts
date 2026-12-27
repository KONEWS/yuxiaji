import { and, desc, eq, gt, sql } from "drizzle-orm";
import { env } from "cloudflare:workers";
import { isTotpSeed, openTotp, totpKeys } from "./totp-vault";
import { getDb } from "../../db";
import { adminAccount, adminAuthLogs, adminSessions } from "../../db/schema";

const SESSION_COOKIE = "__Host-yuexiaji_session";
const CHALLENGE_COOKIE = "__Host-yuexiaji_2fa";
const PASSWORD_ITERATIONS = 100_000;
const SESSION_IDLE_MS = 30 * 86400000;

function sessionDeadline(session: typeof adminSessions.$inferSelect) {
  return Math.min(session.expiresAt.getTime(), session.lastUsedAt.getTime() + SESSION_IDLE_MS);
}

const SESSION_DURATIONS = [86400, 604800, 1296000, 2592000, 31536000] as const;

export type AdminAccount = typeof adminAccount.$inferSelect;

function bytesToBase64Url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(value: string) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.length % 4)) % 4);
  const binary = atob(normalized);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function randomToken(bytes = 32) {
  const value = new Uint8Array(bytes);
  crypto.getRandomValues(value);
  return bytesToBase64Url(value);
}

async function sha256(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

// Only this domain-separated identifier is exposed to the page, never a credential.
export function libraryCacheScope(owner: string, sessionHash: string) {
  return sha256(JSON.stringify(["library-v1", owner, sessionHash]));
}

async function derivePassword(password: string, salt: Uint8Array, iterations = PASSWORD_ITERATIONS) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const saltBuffer = salt.buffer.slice(salt.byteOffset, salt.byteOffset + salt.byteLength) as ArrayBuffer;
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt: saltBuffer, iterations, hash: "SHA-256" }, key, 256);
  return bytesToBase64Url(new Uint8Array(bits));
}

export async function hashPassword(password: string) {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const hash = await derivePassword(password, salt);
  return `pbkdf2-sha256$${PASSWORD_ITERATIONS}$${bytesToBase64Url(salt)}$${hash}`;
}

/** Constant-time text comparison; length difference is folded into the result. */
export function timingSafeEqualText(a: string, b: string) {
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  let diff = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    diff |= (left[index] ?? 0) ^ (right[index] ?? 0);
  }
  return diff === 0;
}

export async function verifyPassword(password: string, encoded: string) {
  const [algorithm, iterationText, saltText, expected] = encoded.split("$");
  if (algorithm !== "pbkdf2-sha256" || !iterationText || !saltText || !expected) return false;
  const iterations = Number(iterationText);
  if (!Number.isSafeInteger(iterations) || iterations < 100_000 || iterations > 1_000_000) return false;
  try {
    const actual = await derivePassword(password, base64UrlToBytes(saltText), iterations);
    return timingSafeEqualText(actual, expected);
  } catch {
    return false;
  }
}

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function base32Encode(bytes: Uint8Array) {
  let output = "";
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32[(buffer >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits) output += BASE32[(buffer << (5 - bits)) & 31];
  return output;
}

function base32Decode(input: string) {
  const clean = input.toUpperCase().replace(/[^A-Z2-7]/g, "");
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const char of clean) {
    const value = BASE32.indexOf(char);
    if (value < 0) continue;
    buffer = (buffer << 5) | value;
    bits += 5;
    if (bits >= 8) {
      bytes.push((buffer >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return new Uint8Array(bytes);
}

export function generateTotpSecret() {
  const bytes = new Uint8Array(20);
  crypto.getRandomValues(bytes);
  return base32Encode(bytes);
}

export function totpUri(secret: string, username: string) {
  return `otpauth://totp/${encodeURIComponent("月下集:" + username)}?secret=${secret}&issuer=${encodeURIComponent("月下集")}&algorithm=SHA1&digits=6&period=30`;
}

async function hotp(secret: string, counter: number) {
  const key = await crypto.subtle.importKey("raw", base32Decode(secret), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const message = new ArrayBuffer(8);
  const view = new DataView(message);
  view.setUint32(0, Math.floor(counter / 0x100000000));
  view.setUint32(4, counter >>> 0);
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, message));
  const offset = digest[digest.length - 1] & 15;
  const value = ((digest[offset] & 127) << 24) | (digest[offset + 1] << 16) | (digest[offset + 2] << 8) | digest[offset + 3];
  return String(value % 1_000_000).padStart(6, "0");
}

export class TotpUnavailable extends Error {}

export function totpFailure() {
  return Response.json({ error: "两步验证配置暂不可用，请联系管理员核对密钥。登录或验证身份时仍可使用一次性恢复码。" }, {
    status: 503, headers: { "cache-control": "no-store" },
  });
}

/** Login and reauthentication share the same single-use factors. */
export async function consumeSecondFactor(account: AdminAccount, code: string, beforeConsume?: () => Promise<void>) {
  if (await consumeTotp(account, code, beforeConsume)) return "totp";
  return await consumeBackupCode(account, code, beforeConsume) ? "recovery" : null;
}

export async function consumeTotp(account: AdminAccount, code: string, beforeConsume?: () => Promise<void>) {
  // Recovery codes do not depend on the availability of the encryption key.
  if (!account.twoFactorEnabled || !/^\d{6}$/.test(code.trim())) return false;
  let secret: string;
  try {
    secret = isTotpSeed(account.totpSecret) ? account.totpSecret
      : await openTotp(account.id, account.totpSecret, await totpKeys(env.YUEXIAJI_TOTP_KEYS));
  } catch {
    throw new TotpUnavailable();
  }
  const step = await matchingStep(secret, code, Date.now());
  if (step === false || step <= (account.lastTotpStep ?? -1)) return false;
  await beforeConsume?.();
  const [updated] = await getDb().update(adminAccount).set({ lastTotpStep: step }).where(and(
    eq(adminAccount.id, account.id), eq(adminAccount.twoFactorEnabled, true), eq(adminAccount.totpSecret, account.totpSecret),
    sql`coalesce(${adminAccount.lastTotpStep}, -1) < ${step}`,
  )).returning({ id: adminAccount.id }).catch(() => { throw new TotpUnavailable(); });
  return Boolean(updated);
}

export async function matchingStep(secret: string, code: string, now: number) {
  if (!/^\d{6}$/.test(code.trim()) || !secret) return false;
  const counter = Math.floor(now / 30_000);
  for (const offset of [-1, 0, 1]) {
    if (timingSafeEqualText(await hotp(secret, counter + offset), code.trim())) return counter + offset;
  }
  return false;
}

async function hashBackupCode(code: string) {
  return sha256(code.trim().toUpperCase());
}

export async function createBackupCodes(count = 10) {
  const plain: string[] = [];
  const hashes: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const code = randomToken(8).slice(0, 10).toUpperCase();
    plain.push(code);
    hashes.push(await hashBackupCode(code));
  }
  return { plain, hashes };
}

function backupCodeHashes(encoded: string): string[] | undefined {
  try {
    const parsed = JSON.parse(encoded);
    if (Array.isArray(parsed) && parsed.every((item) => typeof item === "string")) return parsed;
  } catch { /* An unreadable list is neither usable nor a known zero. */ }
}

export async function consumeBackupCode(account: AdminAccount, code: string, beforeConsume?: () => Promise<void>) {
  if (!code.trim()) return false;
  const hash = await hashBackupCode(code);
  let encoded = account.backupCodes;
  // Compare the old JSON value in the UPDATE predicate. This prevents two
  // concurrent 2FA requests from consuming the same recovery code; on a
  // conflict, reload once so a different valid code can still succeed.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const hashes = backupCodeHashes(encoded);
    if (!hashes) return false;
    const index = hashes.indexOf(hash);
    if (index < 0) return false;
    if (attempt === 0) await beforeConsume?.();
    hashes.splice(index, 1);
    const [updated] = await getDb().update(adminAccount).set({ backupCodes: JSON.stringify(hashes), updatedAt: new Date() }).where(and(
      eq(adminAccount.id, account.id),
      eq(adminAccount.backupCodes, encoded),
    )).returning({ id: adminAccount.id });
    if (updated) return true;
    const [fresh] = await getDb().select({ backupCodes: adminAccount.backupCodes }).from(adminAccount).where(eq(adminAccount.id, account.id)).limit(1);
    if (!fresh) return false;
    encoded = fresh.backupCodes;
  }
  return false;
}

function requestIp(request: Request) {
  return request.headers.get("cf-connecting-ip") || request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "";
}

function requestAgent(request: Request) {
  return (request.headers.get("user-agent") || "").slice(0, 500);
}

export async function writeAuthLog(request: Request, event: string, details: { username?: string; sessionId?: number; metadata?: Record<string, unknown> } = {}) {
  try {
    await getDb().insert(adminAuthLogs).values({
      event,
      username: details.username || "",
      sessionId: details.sessionId,
      ip: requestIp(request),
      userAgent: requestAgent(request),
      metadata: JSON.stringify(details.metadata || {}),
      createdAt: new Date(),
    });
  } catch {
    // Authentication should not fail just because an audit write is unavailable.
  }
}

/**
 * Load the one and only administrator by its stable primary key. Keeping this
 * query explicit avoids returning an accidentally stale/extra row and makes it
 * clear that account state is never copied into a browser Session.
 */
export async function loadAdminAccount(accountId = 1) {
  const [account] = await getDb().select().from(adminAccount).where(eq(adminAccount.id, accountId)).limit(1);
  return account || null;
}

function cookieValue(request: Request, name: string) {
  const header = request.headers.get("cookie") || "";
  return header.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${name}=`))?.slice(name.length + 1) || "";
}

function cookieHeader(name: string, value: string, maxAge: number) {
  return `${name}=${value}; Max-Age=${Math.max(0, Math.floor(maxAge))}; Path=/; HttpOnly; Secure; SameSite=Lax`;
}

export function clearSessionCookie() { return cookieHeader(SESSION_COOKIE, "", 0); }

export async function createSession(request: Request, accountId: number, durationSeconds: number, pending = false) {
  // Validate the singleton account at creation time, but do not copy any
  // account flags into the Session row. Those flags are read by
  // getAdminSession on every request.
  if (!await loadAdminAccount(accountId)) throw new Error("管理员账户不存在");
  const token = randomToken(32);
  const now = new Date();
  const expires = new Date(now.getTime() + durationSeconds * 1000);
  const [session] = await getDb().insert(adminSessions).values({
    sessionTokenHash: await sha256(token), createdAt: now, expiresAt: expires, lastUsedAt: now,
    userAgent: requestAgent(request), ip: requestIp(request), pending,
  }).returning();
  if (!session) throw new Error("创建 Session 失败");
  return { token, session, cookie: cookieHeader(pending ? CHALLENGE_COOKIE : SESSION_COOKIE, token, durationSeconds) };
}

async function removeExpiredSession(session: typeof adminSessions.$inferSelect) {
  await getDb().delete(adminSessions).where(eq(adminSessions.id, session.id));
  return null;
}

// Always check the live account and session together. Only the activity
// timestamp is coalesced, never the expiry, revocation or password flags.
export async function getAdminSession(request: Request) {
  const raw = cookieValue(request, SESSION_COOKIE);
  if (!raw) return null;
  const db = getDb();
  const activeToken = and(eq(adminSessions.sessionTokenHash, await sha256(raw)), eq(adminSessions.pending, false));
  const admin = eq(adminAccount.id, 1);
  const [current] = await db.select({ session: adminSessions, account: adminAccount })
    .from(adminSessions).innerJoin(adminAccount, admin).where(activeToken).limit(1);
  if (!current) return null;
  const { session } = current;
  const now = new Date();
  if (sessionDeadline(session) <= now.getTime()) return removeExpiredSession(session);
  if (now.getTime() - session.lastUsedAt.getTime() < 60_000) return current;

  // D1 batch rows are keyed by column name. A join would collapse the two
  // id and created_at columns and shift Drizzle's positional result mapping.
  // Read both rows separately in the same batch as the conditional touch.
  const sameSession = and(eq(adminSessions.id, session.id), activeToken);
  const [, [fresh], [account]] = await db.batch([
    db.update(adminSessions).set({ lastUsedAt: now }).where(and(
      sameSession, eq(adminSessions.lastUsedAt, session.lastUsedAt),
    )),
    db.select().from(adminSessions).where(sameSession).limit(1),
    db.select().from(adminAccount).where(admin).limit(1),
  ]);
  if (!fresh || !account) return null;
  if (sessionDeadline(fresh) <= Date.now()) return removeExpiredSession(fresh);
  return { session: fresh, account };
}

export async function getPendingChallenge(request: Request) {
  const raw = cookieValue(request, CHALLENGE_COOKIE);
  if (!raw) return null;
  const [session] = await getDb().select().from(adminSessions)
    .where(and(eq(adminSessions.sessionTokenHash, await sha256(raw)), eq(adminSessions.pending, true))).limit(1);
  if (!session) return null;
  return session.expiresAt <= new Date() ? removeExpiredSession(session) : session;
}

export async function reserveTwoFactorAttempt(sessionId: number, maxAttempts = 5) {
  // Pending challenges are never shown in the device list, so deviceName can
  // hold an atomic counter without adding a deployment-blocking migration.
  const [updated] = await getDb().update(adminSessions).set({
    deviceName: sql<string>`CAST(COALESCE(NULLIF(${adminSessions.deviceName}, ''), '0') AS INTEGER) + 1`,
  }).where(and(eq(adminSessions.id, sessionId), eq(adminSessions.pending, true))).returning({ attempts: adminSessions.deviceName });
  const attempts = Number(updated?.attempts);
  if (!updated || !Number.isInteger(attempts) || attempts > maxAttempts) {
    await getDb().delete(adminSessions).where(and(eq(adminSessions.id, sessionId), eq(adminSessions.pending, true)));
    return { allowed: false as const, attempts: Number.isInteger(attempts) ? attempts : maxAttempts };
  }
  return { allowed: true as const, attempts };
}

export async function requireAdminSession(request: Request) {
  try {
    const result = await getAdminSession(request);
    return result || Response.json({ error: "需要管理员登录" }, { status: 401, headers: { "cache-control": "no-store" } });
  } catch {
    // Never expose internal error details to unauthenticated callers.
    return Response.json({ error: "认证服务不可用" }, { status: 503, headers: { "cache-control": "no-store" } });
  }
}

/**
 * Second line of defence for browser API routes. The Worker entry already
 * enforces the same Session + CSRF checks globally; repeating them in the
 * route means a future Worker exemption change cannot silently expose these
 * handlers. Returns a failure Response, or null when the request may proceed.
 * Agent and MCP routes must not use this: they authenticate separately.
 */
export async function guardBrowserApi(request: Request) {
  if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) {
    const csrf = csrfFailure(request);
    if (csrf) return csrf;
  }
  const current = await requireAdminSession(request);
  return current instanceof Response ? current : null;
}

export function csrfFailure(request: Request) {
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) return Response.json({ error: "CSRF 校验失败" }, { status: 403 });
  if (request.headers.get("sec-fetch-site") === "cross-site") return Response.json({ error: "CSRF 校验失败" }, { status: 403 });
  return null;
}

export function publicAccount(account: AdminAccount | null) {
  if (!account) return null;
  return {
    id: account.id, username: account.username, twoFactorEnabled: account.twoFactorEnabled,
    mustChangePassword: account.mustChangePassword, sessionDuration: account.sessionDuration,
    ...(account.twoFactorEnabled ? { recoveryCodesRemaining: backupCodeHashes(account.backupCodes)?.length } : {}),
  };
}

export function sessionDurations() { return [...SESSION_DURATIONS]; }
export { SESSION_COOKIE, CHALLENGE_COOKIE };

// Reserve before validation in one SQLite statement. Only the edge-provided
// address participates in throttling. Do not trust client forwarding chains.
export async function reserveAuthAttempt(request: Request, kind: "password" | "two_factor" | "sensitive" | "agent", name: string) {
  const ip = request.headers.get("cf-connecting-ip")?.slice(0, 64) || "local";
  const event = "attempt_" + kind;
  const username = name.slice(0, 80);
  const now = Date.now();
  const since = now - 900000;
  const result = await getDb().get<{ id: number }>(sql`INSERT INTO admin_auth_logs(event, username, ip, created_at)
    SELECT ${event}, ${username}, ${ip}, ${now}
    WHERE (SELECT count(*) FROM admin_auth_logs WHERE event=${event} AND ip=${ip} AND created_at>=${since}) < 40
      AND (SELECT count(*) FROM admin_auth_logs WHERE event=${event} AND username=${username} AND ip=${ip} AND created_at>=${since}) < 10
      AND (SELECT count(*) FROM admin_auth_logs WHERE event=${event} AND username=${username} AND created_at>=${since}) < 100
    RETURNING id`);
  if (!result) return null;
  return async () => {
    if (kind === "agent") {
      await getDb().delete(adminAuthLogs).where(and(eq(adminAuthLogs.id, result.id), eq(adminAuthLogs.event, event)));
      return;
    }
    await getDb().update(adminAuthLogs).set({ event: "attempt_cleared" }).where(and(
      eq(adminAuthLogs.event, event), eq(adminAuthLogs.username, username), eq(adminAuthLogs.ip, ip),
      sql`${adminAuthLogs.id} <= ${result.id}`,
    ));
  };
}

export function throttled() {
  return Response.json({ error: "验证次数过多，请稍后重试" }, { status: 429, headers: { "retry-after": "900", "cache-control": "no-store" } });
}

export async function newSessionCredential(duration: number) {
  const token = randomToken();
  return { hash: await sha256(token), cookie: cookieHeader(SESSION_COOKIE, token, duration) };
}

export async function listSessions() {
  const now = Date.now();
  const active = await getDb().select().from(adminSessions).where(and(
    eq(adminSessions.pending, false),
    gt(adminSessions.expiresAt, new Date(now)),
    gt(adminSessions.lastUsedAt, new Date(now - SESSION_IDLE_MS)),
  )).orderBy(desc(adminSessions.lastUsedAt));
  return active.map(session => ({ ...session, expiresAt: new Date(sessionDeadline(session)) }));
}
