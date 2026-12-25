import { consumeSecondFactor, reserveAuthAttempt, throttled, totpFailure, TotpUnavailable, verifyPassword, type AdminAccount } from "./admin-auth";

/** Share the attempt budget and require fresh proof even after recovery login. */
export async function sensitiveCheck(request: Request, account: AdminAccount, body: Record<string, unknown>) {
  return checkSensitiveInput(request, account, body, async () => null);
}

/** Only read and validate here. A matching factor can still lose the atomic
 * update, so callers must wait for this function before granting access or writing. */
export async function checkSensitiveInput<T>(
  request: Request, account: AdminAccount, body: Record<string, unknown>, validate: () => Promise<T>,
): Promise<T | Response> {
  const clear = await reserveAuthAttempt(request, "sensitive", account.username);
  if (!clear) return throttled();
  const password = typeof body?.currentPassword === "string" ? body.currentPassword : "";
  if (!await verifyPassword(password, account.passwordHash)) return Response.json({ error: "当前密码错误" }, { status: 401 });
  let input!: T;
  const preflight = async () => {
    try { input = await validate(); }
    catch (error) {
      // Invalid parameters with matching credentials are not failed sign-ins.
      await clear();
      throw error;
    }
  };
  if (account.twoFactorEnabled) {
    const code = typeof body?.totpCode === "string" ? body.totpCode : typeof body?.recoveryCode === "string" ? body.recoveryCode : "";
    try {
      if (!await consumeSecondFactor(account, code, preflight)) return Response.json({ error: "请输入有效的 TOTP 验证码或未使用的恢复码" }, { status: 401 });
    } catch (error) {
      if (error instanceof TotpUnavailable) return totpFailure();
      throw error;
    }
  } else await preflight();
  await clear();
  return input;
}
