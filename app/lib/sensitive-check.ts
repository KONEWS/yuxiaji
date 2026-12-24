import { consumeTotp, reserveAuthAttempt, throttled, totpFailure, TotpUnavailable, verifyPassword, type AdminAccount } from "./admin-auth";

/** Share the attempt budget and consume each enabled TOTP step only once. */
export async function sensitiveCheck(request: Request, account: AdminAccount, body: Record<string, unknown>) {
  const clear = await reserveAuthAttempt(request, "sensitive", account.username);
  if (!clear) return throttled();
  const password = typeof body?.currentPassword === "string" ? body.currentPassword : "";
  if (!await verifyPassword(password, account.passwordHash)) return Response.json({ error: "当前密码错误" }, { status: 401 });
  if (account.twoFactorEnabled) {
    const code = typeof body?.totpCode === "string" ? body.totpCode : "";
    try {
      if (!await consumeTotp(account, code)) return Response.json({ error: "TOTP 验证码错误" }, { status: 401 });
    } catch (error) {
      if (error instanceof TotpUnavailable) return totpFailure();
      throw error;
    }
  }
  await clear();
  return null;
}
