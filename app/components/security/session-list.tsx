import { ActionButton } from "../tracker/ui";
import type { useSecurityPanel } from "./use-security-panel";

const durationLabels: Record<number, string> = {
  86400: "1 天",
  604800: "7 天",
  1296000: "15 天",
  2592000: "30 天",
  31536000: "1 年",
};

export function SessionList({
  data,
  ready,
  busy,
  sessionAuth,
  setSessionAuth,
  sessionNameDrafts,
  setSessionNameDrafts,
  sessions,
  action,
}: ReturnType<typeof useSecurityPanel>["activeSessions"]) {
  return (
    <section className="security-card security-sessions-card">
      <div className="security-card-title">
        <div>
          <h2 id="security-session-title">登录设备与会话</h2>
          <p>修改密码会退出其他设备。连续 30 天未使用需重新登录。</p>
        </div>
        {ready && <span>{sessions.length} 台</span>}
      </div>
      <div className="session-viewport" tabIndex={0} role="region" aria-labelledby="security-session-title">
        <div className="session-details-body">
          <label>
            会话管理验证
            <input
              type="password"
              autoComplete="current-password"
              placeholder="更改前输入当前密码"
              value={sessionAuth.currentPassword}
              onChange={(event) => setSessionAuth({ ...sessionAuth, currentPassword: event.target.value })}
            />
          </label>
          {data.account.twoFactorEnabled && (
            <label>
              动态口令或恢复码
              <input
                type="password" autoComplete="one-time-code"
                placeholder="6 位动态口令或一次性恢复码"
                value={sessionAuth.totpCode}
                onChange={(event) => setSessionAuth({ ...sessionAuth, totpCode: event.target.value })}
              />
            </label>
          )}
          <div className="session-duration-row">
            <label>
              登录保持时间
              <select
                value={data.account.sessionDuration}
                disabled={!ready || busy}
                onChange={(event) =>
                  action(
                    { ...sessionAuth, action: "duration", sessionDuration: Number(event.target.value) },
                    "登录保持时间已更新",
                  )
                }
              >
                {data.durations.map((duration) => (
                  <option key={duration} value={duration}>
                    {durationLabels[duration] || `${duration} 秒`}
                  </option>
                ))}
              </select>
            </label>
            <ActionButton
              variant="danger"
              disabled={!ready || busy}
              onClick={() => {
                if (window.confirm("确认退出所有设备吗？当前设备也会退出，并返回登录页。")) {
                  action({ ...sessionAuth, action: "session-delete-all" }, "已注销所有登录设备", "/login");
                }
              }}
            >
              全部退出
            </ActionButton>
          </div>
          <div className="session-list">
            {sessions.map((session) => {
              const draft = sessionNameDrafts[session.id] ?? session.deviceName ?? "";
              return (
                <div className="session-row" key={session.id}>
                  <b>
                    {draft || (session.current ? "当前设备" : "已登录设备")}
                    {session.current ? "（当前）" : ""}
                  </b>
                  <span>{session.userAgent || "未知浏览器"}</span>
                  <small>
                    {session.ip || "未知 IP"} · 如不再使用，有效期至{" "}
                    {new Date(session.expiresAt).toLocaleString("zh-CN")}
                  </small>
                  <div className="session-row-actions">
                    <input
                      value={draft}
                      maxLength={60}
                      placeholder="备注设备名称"
                      aria-label={`${session.current ? "当前" : "已登录"}设备名称`}
                      onChange={(event) =>
                        setSessionNameDrafts((names) => ({ ...names, [session.id]: event.target.value }))
                      }
                    />
                    <ActionButton
                      disabled={!draft.trim() || busy}
                      onClick={() =>
                        action({ action: "session-rename", id: session.id, deviceName: draft }, "设备名称已保存")
                      }
                    >
                      保存名称
                    </ActionButton>
                    <ActionButton
                      variant="danger"
                      disabled={busy}
                      onClick={() =>
                        action(
                          { ...sessionAuth, action: "session-delete", id: session.id },
                          "已移除该设备会话",
                          session.current ? "/login" : undefined,
                        )
                      }
                    >
                      移除设备
                    </ActionButton>
                  </div>
                </div>
              );
            })}
            {ready && sessions.length === 0 && <p>暂无登录设备</p>}
          </div>
        </div>
      </div>
    </section>
  );
}
