import { consumeSecondFactor, reserveAuthAttempt, throttled, totpFailure, TotpUnavailable, verifyPassword, type AdminAccount } from "./admin-auth";

/** Share the attempt budget and require fresh proof even after recovery login. */
export async function sensitiveCheck(request: Request, account: AdminAccount, body: Record<string, unknown>) {
  const clear = await reserveAuthAttempt(request, "sensitive", account.username);
  if (!clear) return throttled();
  const password = typeof body?.currentPassword === "string" ? body.currentPassword : "";
  if (!await verifyPassword(password, account.passwordHash)) return Response.json({ error: "当前密码错误" }, { status: 401 });
  if (account.twoFactorEnabled) {
    const code = typeof body?.totpCode === "string" ? body.totpCode : typeof body?.recoveryCode === "string" ? body.recoveryCode : "";
    try {
      if (!await consumeSecondFactor(account, code)) return Response.json({ error: "请输入有效的 TOTP 验证码或未使用的恢复码" }, { status: 401 });
    } catch (error) {
      if (error instanceof TotpUnavailable) return totpFailure();
      throw error;
    }
  }
  await clear();
  return null;
}
