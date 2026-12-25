import { ActionButton } from "../tracker/ui";
import type { useSecurityPanel } from "./use-security-panel";

export function CredentialForms({
  passwords,
  setPasswords,
  data,
  ready,
  busy,
  username,
  setUsername,
  usernameConfirmOpen,
  setUsernameConfirmOpen,
  usernameAuth,
  setUsernameAuth,
  submitUsername,
  passwordSubmit,
}: ReturnType<typeof useSecurityPanel>["credentials"]) {
  return (
    <section className="security-card account-security-card">
      <div className="security-card-title">
        <div>
          <h2>账号与密码</h2>
          <p>管理管理员登录凭据</p>
        </div>
        <span>管理员</span>
      </div>
      <div className="security-subblock">
        <label>
          管理员用户名
          <input
            name="admin-username"
            autoComplete="off"
            value={username}
            disabled={!ready || busy}
            onChange={(event) => setUsername(event.target.value)}
          />
        </label>
        {!usernameConfirmOpen ? (
          <ActionButton
            variant="primary"
            disabled={!ready || busy || !username.trim() || username.trim() === data.account.username}
            onClick={() => setUsernameConfirmOpen(true)}
          >
            保存用户名
          </ActionButton>
        ) : (
          <form className="security-inline-confirm" onSubmit={submitUsername}>
            <small>修改用户名需要验证当前身份</small>
            <input name="username" autoComplete="username" value={data.account.username} readOnly hidden />
            <label>
              当前密码
              <input
                type="password"
                name="current-password"
                autoComplete="current-password"
                value={usernameAuth.currentPassword}
                disabled={busy}
                onChange={(event) => setUsernameAuth({ ...usernameAuth, currentPassword: event.target.value })}
                required
              />
            </label>
            {data.account.twoFactorEnabled && (
              <label>
                两步验证码或恢复码
                <input
                  value={usernameAuth.totpCode}
                  disabled={busy}
                  onChange={(event) => setUsernameAuth({ ...usernameAuth, totpCode: event.target.value })}
                  type="password" autoComplete="one-time-code"
                  placeholder="6 位动态口令或一次性恢复码"
                  required
                />
              </label>
            )}
            <div className="security-inline-actions">
              <ActionButton variant="primary" type="submit" disabled={busy}>
                确认保存
              </ActionButton>
              <ActionButton
                disabled={busy}
                onClick={() => {
                  setUsernameConfirmOpen(false);
                  setUsernameAuth({ currentPassword: "", totpCode: "" });
                }}
              >
                取消
              </ActionButton>
            </div>
          </form>
        )}
      </div>
      <form onSubmit={passwordSubmit}>
        <h3>更新登录密码</h3>
        <input name="username" autoComplete="username" value={data.account.username} readOnly hidden />
        <label>
          当前密码
          <input
            type="password"
            name="current-password"
            autoComplete="current-password"
            value={passwords.currentPassword}
            disabled={!ready || busy}
            onChange={(event) => setPasswords({ ...passwords, currentPassword: event.target.value })}
            required
          />
        </label>
        <label>
          新密码（至少 12 位）
          <input
            type="password"
            name="new-password"
            autoComplete="new-password"
            value={passwords.newPassword}
            disabled={!ready || busy}
            onChange={(event) => setPasswords({ ...passwords, newPassword: event.target.value })}
            required
          />
        </label>
        {data.account.twoFactorEnabled && (
          <label>
            两步验证码或恢复码
            <input
              value={passwords.totpCode}
              disabled={!ready || busy}
              onChange={(event) => setPasswords({ ...passwords, totpCode: event.target.value })}
              type="password" autoComplete="one-time-code"
              placeholder="6 位动态口令或一次性恢复码"
              required
            />
          </label>
        )}
        <ActionButton variant="primary" type="submit" disabled={!ready || busy}>
          更新密码
        </ActionButton>
      </form>
    </section>
  );
}
