import { ActionButton } from "../tracker/ui";
import type { useSecurityPanel } from "./use-security-panel";

export function TwoFactorCard({
  setup,
  setSetup,
  setupCode,
  setSetupCode,
  setupPassword,
  setSetupPassword,
  backupCodes,
  data,
  ready,
  busy,
  twoFactorAction,
  setTwoFactorAction,
  twoFactorAuth,
  setTwoFactorAuth,
  action,
  enableTwoFactor,
  submitTwoFactorAction,
}: ReturnType<typeof useSecurityPanel>["twoFactor"]) {
  return (
    <section className="security-card twofa-card compact-security-card">
      <div className="security-card-title">
        <div>
          <h2>两步验证（2FA）</h2>
          <p>验证器动态口令与备用恢复码</p>
        </div>
        <span className={data.account.twoFactorEnabled ? "enabled" : ""}>
          {data.account.twoFactorEnabled ? "已开启" : "未开启"}
        </span>
      </div>
      {!data.account.twoFactorEnabled ? (
        !setup ? (
          <>
            <p>开启后，每次新设备登录除密码外还需输入验证器 6 位动态口令，系统同时生成一次性备用恢复码。</p>
            <label>
              当前密码
              <input
                type="password"
                autoComplete="current-password"
                value={setupPassword}
                onChange={(event) => setSetupPassword(event.target.value)}
              />
            </label>
            <ActionButton
              variant="primary"
              disabled={!ready || busy || !setupPassword}
              onClick={async () => {
                const payload = await action(
                  { action: "2fa-start", currentPassword: setupPassword },
                  "已生成验证器密钥，请完成绑定",
                );
                if (payload) setSetup({ secret: String(payload.secret), otpauthUri: String(payload.otpauthUri) });
              }}
            >
              开启两步验证
            </ActionButton>
          </>
        ) : (
          <form className="totp-setup" onSubmit={enableTwoFactor}>
            <p>请在验证器应用中添加以下密钥，并输入当前生成的 6 位验证码与登录密码完成启用：</p>
            <code>{setup.secret}</code>
            <label>
              6 位验证码
              <input
                inputMode="numeric"
                placeholder="输入验证器 6 位数字"
                value={setupCode}
                onChange={(event) => setSetupCode(event.target.value)}
                required
              />
            </label>
            <label>
              当前密码
              <input
                type="password"
                placeholder="验证管理员身份"
                value={setupPassword}
                onChange={(event) => setSetupPassword(event.target.value)}
                required
              />
            </label>
            <div className="security-inline-actions">
              <ActionButton variant="primary" type="submit" disabled={busy}>
                确认开启
              </ActionButton>
              <ActionButton
                disabled={busy}
                onClick={() => {
                  setSetup(null);
                  setSetupCode("");
                  setSetupPassword("");
                }}
              >
                取消
              </ActionButton>
            </div>
          </form>
        )
      ) : (
        <>
          <p>两步验证保护中。更换设备或丢失恢复码时，可在此重新生成备用恢复码或关闭验证。</p>
          {!twoFactorAction ? (
            <div className="security-inline-actions">
              <ActionButton disabled={busy} onClick={() => setTwoFactorAction("regenerate")}>
                重新生成恢复码
              </ActionButton>
              <ActionButton variant="danger" disabled={busy} onClick={() => setTwoFactorAction("disable")}>
                关闭两步验证
              </ActionButton>
            </div>
          ) : (
            <form className="security-inline-confirm" onSubmit={submitTwoFactorAction}>
              <small>
                {twoFactorAction === "disable"
                  ? "请输入当前密码，并提供动态口令或未使用的恢复码"
                  : "重新生成后，旧的备用恢复码将立即失效"}
              </small>
              <label>
                当前密码
                <input
                  type="password"
                  value={twoFactorAuth.currentPassword}
                  disabled={busy}
                  onChange={(event) => setTwoFactorAuth({ ...twoFactorAuth, currentPassword: event.target.value })}
                  required
                />
              </label>
              <label>
                两步验证码或恢复码
                <input
                  type="password" autoComplete="one-time-code"
                  placeholder="6 位动态口令或一次性恢复码"
                  value={twoFactorAuth.totpCode}
                  disabled={busy}
                  onChange={(event) => setTwoFactorAuth({ ...twoFactorAuth, totpCode: event.target.value })}
                  required
                />
              </label>
              <div className="security-inline-actions">
                <ActionButton variant="primary" type="submit" disabled={busy}>
                  {twoFactorAction === "disable" ? "确认关闭" : "确认生成"}
                </ActionButton>
                <ActionButton
                  disabled={busy}
                  onClick={() => {
                    setTwoFactorAction(null);
                    setTwoFactorAuth({ currentPassword: "", totpCode: "" });
                  }}
                >
                  取消
                </ActionButton>
              </div>
            </form>
          )}
        </>
      )}
      {ready && data.account.twoFactorEnabled && backupCodes.length > 0 && (
        <div className="backup-codes">
          <b>备用恢复码（仅显示本次，请立即妥善保存）</b>
          <code>{backupCodes.join("\n")}</code>
        </div>
      )}
    </section>
  );
}
