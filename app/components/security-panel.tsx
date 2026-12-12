"use client";

import { FormEvent, lazy, useCallback, useEffect, useState } from "react";
import type { SyncField, SyncProvider, SyncSettings } from "../lib/constants";
import { ClientApiError } from "../lib/client-api";
import { ActionButton, DialogHeading, SegmentedControl } from "./tracker/ui";
import { useDialogBehavior } from "./tracker/use-dialog-behavior";
import { McpManagementDialog } from "./mcp-management-dialog";
import { LazyPanel } from "./tracker/lazy-panel";

const BackupPanel = lazy(() => import("./backup-panel").then(({ BackupPanel }) => ({ default: BackupPanel })));

type Security = {
  account: { username: string; twoFactorEnabled: boolean; mustChangePassword: boolean; sessionDuration: number };
  durations: number[];
  sessions: Array<{ id: number; deviceName: string; userAgent: string; ip: string; createdAt: string; lastUsedAt: string; expiresAt: string; current: boolean }>;
};

type BangumiBinding = {
  bangumiUserId: number;
  username: string;
  tokenExpiresAt: string | null;
  lastSyncAt: string | null;
  createdAt: string;
  updatedAt: string;
};

type AnimeScheduleBinding = {
  configured: boolean;
  source: "settings" | "environment" | null;
  lastVerifiedAt: string | null;
  updatedAt: string | null;
};

type AniListStatus = {
  ok: boolean;
  status?: "正常" | "异常" | "未配置";
  latency?: number;
  checkedAt?: string;
};

const durationLabels: Record<number, string> = { 86400: "1 天", 604800: "7 天", 1296000: "15 天", 2592000: "30 天", 31536000: "1 年" };
const tokenValidityOptions = [7, 14, 30, 90, 180, 365];
const initialSecurity: Security = {
  account: { username: "", twoFactorEnabled: false, mustChangePassword: false, sessionDuration: 2592000 },
  durations: [86400, 604800, 1296000, 2592000, 31536000],
  sessions: [],
};

function expiryCountdown(expiresAt: string | null, now: number) {
  if (!expiresAt) return "未记录有效期";
  const remaining = new Date(expiresAt).getTime() - now;
  if (!Number.isFinite(remaining) || remaining <= 0) return "令牌已过期";
  const totalSeconds = Math.floor(remaining / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `剩余 ${days}天 ${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

async function apiRequest(path: string, init?: RequestInit) {
  const response = await fetch(path, init);
  const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) {
    const error = typeof payload.error === "string" ? payload.error : "请求失败";
    const details = typeof payload.details === "string" ? payload.details : "";
    throw new ClientApiError([error, details].filter(Boolean).join("："), response.status);
  }
  return payload;
}

const syncSources: Array<[SyncProvider, string, string]> = [["bangumi", "Bangumi", "公共目录资料"], ["vndb", "VNDB", "视觉小说资料"]];
const syncFields: Array<[SyncField, string]> = [["cover", "封面"], ["title", "标题"], ["overview", "简介"], ["score", "评分"]];

export function SecurityPanel({ onClose, syncSettings, toggleSyncSetting }: {
  onClose: () => void;
  syncSettings: SyncSettings;
  toggleSyncSetting: (provider: SyncProvider, field: SyncField) => void;
}) {
  const [data, setData] = useState<Security>(initialSecurity);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [message, setMessage] = useState("");
  const [messageTone, setMessageTone] = useState<"success" | "error">("success");
  const [busy, setBusy] = useState(false);

  const [username, setUsername] = useState("");
  const [usernameConfirmOpen, setUsernameConfirmOpen] = useState(false);
  const [usernameAuth, setUsernameAuth] = useState({ currentPassword: "", totpCode: "" });

  const [passwords, setPasswords] = useState({ currentPassword: "", newPassword: "", totpCode: "" });

  const [setup, setSetup] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [setupCode, setSetupCode] = useState("");
  const [setupPassword, setSetupPassword] = useState("");
  const [twoFactorAction, setTwoFactorAction] = useState<null | "disable" | "regenerate">(null);
  const [twoFactorAuth, setTwoFactorAuth] = useState({ currentPassword: "", totpCode: "" });
  const [backupCodes, setBackupCodes] = useState<string[]>([]);

  type SettingsTab = "account" | "integrations" | "backup";
  const [tab, setTab] = useState<SettingsTab>(() => new URLSearchParams(window.location.search).has("baidu") || window.location.hash === "#backup-cloud" ? "backup" : "account");
  const [backupVisited, setBackupVisited] = useState(tab === "backup");
  const [integrationsVisited, setIntegrationsVisited] = useState(false);
  const [mcpOpen, setMcpOpen] = useState(() => new URLSearchParams(window.location.search).get("mcp") === "1");
  const [forcePasswordChange] = useState(() => new URLSearchParams(window.location.search).get("force") === "1");
  const selectTab = (next: SettingsTab) => {
    setTab(next);
    if (next === "backup") setBackupVisited(true);
    if (next === "integrations") setIntegrationsVisited(true);
  };
  const [bangumi, setBangumi] = useState<BangumiBinding | null>(null);
  const [bangumiToken, setBangumiToken] = useState("");
  const [bangumiValidityDays, setBangumiValidityDays] = useState(7);
  const [bangumiSyncDirection, setBangumiSyncDirection] = useState<"pull" | "push">("pull");
  const [bangumiMessage, setBangumiMessage] = useState("");
  const [bangumiError, setBangumiError] = useState(false);

  const [animeSchedule, setAnimeSchedule] = useState<AnimeScheduleBinding | null>(null);
  const [animeScheduleToken, setAnimeScheduleToken] = useState("");
  const [animeScheduleMessage, setAnimeScheduleMessage] = useState("");
  const [animeScheduleError, setAnimeScheduleError] = useState(false);

  const [aniListStatus, setAniListStatus] = useState<AniListStatus | null>(null);
  const [sessionNameDrafts, setSessionNameDrafts] = useState<Record<number, string>>({});
  const [now, setNow] = useState(() => Date.now());

  const receiveSecurity = useCallback((security: Record<string, unknown>) => {
    const next = security as unknown as Security;
    if (typeof next.account?.mustChangePassword !== "boolean" || !Array.isArray(next.sessions) || !Array.isArray(next.durations)) {
      throw new Error("账号状态响应无效");
    }
    setData(next);
    setUsername(next.account.username);
    setSessionNameDrafts(Object.fromEntries(next.sessions.map((session) => [session.id, session.deviceName || ""])));
    setReady(true);
    setLoadError("");
  }, []);

  useEffect(() => {
    let active = true;
    apiRequest("/api/auth/security", { cache: "no-store" }).then((security) => {
      if (!active) return;
      receiveSecurity(security);
    }).catch((error: unknown) => {
      if (!active) return;
      if (error instanceof ClientApiError && error.status === 401) {
        window.location.replace("/login");
        return;
      }
      setLoadError("暂时无法读取账号状态，请稍后重试。");
    });
    return () => { active = false; };
  }, [loadAttempt, receiveSecurity]);

  useEffect(() => {
    if (!integrationsVisited || !ready) return;
    let active = true;
    async function loadIntegrations() {
      const [bangumiResult, animeScheduleResult, aniListResult] = await Promise.allSettled([
        apiRequest("/api/bangumi/account", { cache: "no-store" }),
        apiRequest("/api/integrations/animeschedule", { cache: "no-store" }),
        apiRequest("/api/health", { cache: "no-store" }),
      ]);
      if (!active) return;
      if (bangumiResult.status === "fulfilled") setBangumi((bangumiResult.value.account || null) as BangumiBinding | null);
      else { setBangumiError(true); setBangumiMessage(bangumiResult.reason instanceof Error ? bangumiResult.reason.message : "无法读取 Bangumi 绑定状态"); }
      if (animeScheduleResult.status === "fulfilled") setAnimeSchedule(animeScheduleResult.value as unknown as AnimeScheduleBinding);
      else { setAnimeScheduleError(true); setAnimeScheduleMessage(animeScheduleResult.reason instanceof Error ? animeScheduleResult.reason.message : "无法读取 AnimeSchedule 配置"); }
      if (aniListResult.status === "fulfilled") {
        const services = Array.isArray((aniListResult.value as { services?: unknown }).services) ? (aniListResult.value as { services: Array<AniListStatus & { id?: string }> }).services : [];
        const service = services.find((item) => item.id === "anilist");
        setAniListStatus(service ? { ok: Boolean(service.ok), status: service.status, latency: service.latency, checkedAt: String((aniListResult.value as { checkedAt?: unknown }).checkedAt || "") } : null);
      }
    }
    void loadIntegrations();
    return () => { active = false; };
  }, [integrationsVisited, ready]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  async function action(body: Record<string, unknown>, successText = "设置已保存", destination?: "/" | "/login") {
    setBusy(true);
    setMessage("");
    try {
      const payload = await apiRequest("/api/auth/security", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (destination) {
        window.location.replace(destination);
        return payload;
      }
      if (Array.isArray(payload.backupCodes)) setBackupCodes(payload.backupCodes.map(String));
      setMessageTone("success");
      setMessage(successText);
      try {
        receiveSecurity(await apiRequest("/api/auth/security", { cache: "no-store" }));
      } catch {
        setReady(false);
        setLoadError("账号状态刷新失败，请重新读取。");
      }
      return payload;
    } catch (error) {
      setMessageTone("error");
      setMessage(error instanceof Error ? error.message : "操作失败，请重试");
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function submitUsername(event: FormEvent) {
    event.preventDefault();
    const payload = await action(
      { action: "username", username: username.trim(), currentPassword: usernameAuth.currentPassword, totpCode: usernameAuth.totpCode },
      "用户名已更新",
    );
    if (payload) {
      setUsernameConfirmOpen(false);
      setUsernameAuth({ currentPassword: "", totpCode: "" });
    }
  }

  async function passwordSubmit(event: FormEvent) {
    event.preventDefault();
    const payload = await action({ action: "password", ...passwords, revokeOtherSessions: false }, "登录密码已更新", data.account.mustChangePassword ? "/" : undefined);
    if (payload) {
      setPasswords({ currentPassword: "", newPassword: "", totpCode: "" });
    }
  }

  async function enableTwoFactor(event: FormEvent) {
    event.preventDefault();
    if (!setup) return;
    const payload = await action(
      { action: "2fa-enable", secret: setup.secret, totpCode: setupCode, currentPassword: setupPassword },
      "两步验证已开启，请妥善保存下方恢复码",
    );
    if (payload) {
      setSetup(null);
      setSetupCode("");
      setSetupPassword("");
    }
  }

  async function submitTwoFactorAction(event: FormEvent) {
    event.preventDefault();
    if (!twoFactorAction) return;
    const isDisable = twoFactorAction === "disable";
    const payload = await action(
      {
        action: isDisable ? "2fa-disable" : "recovery-regenerate",
        currentPassword: twoFactorAuth.currentPassword,
        totpCode: twoFactorAuth.totpCode,
      },
      isDisable ? "两步验证已关闭" : "已重新生成备用恢复码",
    );
    if (payload) {
      setTwoFactorAction(null);
      setTwoFactorAuth({ currentPassword: "", totpCode: "" });
    }
  }

  async function bindBangumi() {
    setBusy(true);
    setBangumiError(false);
    setBangumiMessage("正在验证 Access Token...");
    try {
      await apiRequest("/api/bangumi/account", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ accessToken: bangumiToken, tokenValidityDays: bangumiValidityDays }),
      });
      const refreshed = await apiRequest("/api/bangumi/account", { cache: "no-store" });
      const account = (refreshed.account || null) as BangumiBinding | null;
      if (!account) throw new Error("令牌已验证，但未读取到保存后的账号状态");
      setBangumi(account);
      setBangumiToken("");
      setBangumiMessage(`已绑定账号：${account.username}`);
    } catch (error) {
      setBangumiError(true);
      setBangumiMessage(error instanceof Error ? error.message : "绑定失败");
    } finally {
      setBusy(false);
    }
  }

  async function syncBangumiAccount() {
    if (bangumiSyncDirection === "push" && !window.confirm("将月下集中由 Bangumi 管理的条目状态、评分、标签和备注同步到 Bangumi；动画进度仅补记已看章节，不会取消远端记录。确认继续？")) return;
    setBusy(true);
    setBangumiError(false);
    setBangumiMessage(bangumiSyncDirection === "pull" ? "正在从 Bangumi 导入收藏..." : "正在同步月下集收藏到 Bangumi...");
    try {
      const payload = await apiRequest("/api/bangumi/account/sync", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ direction: bangumiSyncDirection }),
      });
      const refreshed = await apiRequest("/api/bangumi/account", { cache: "no-store" });
      setBangumi((refreshed.account || null) as BangumiBinding | null);
      const firstError = Array.isArray(payload.errors) && payload.errors[0] && typeof payload.errors[0] === "object" ? String((payload.errors[0] as { error?: unknown }).error || "") : "";
      setBangumiMessage(`${bangumiSyncDirection === "pull" ? "导入" : "同步"}完成：成功 ${String(payload.synced ?? 0)} 条${payload.failed ? `，失败 ${String(payload.failed)} 条${firstError ? `（${firstError}）` : ""}` : ""}`);
    } catch (error) {
      setBangumiError(true);
      setBangumiMessage(error instanceof Error ? error.message : "同步失败");
    } finally {
      setBusy(false);
    }
  }

  async function unbindBangumi() {
    if (!window.confirm("解除绑定后不会删除已有媒体记录，确认继续？")) return;
    setBusy(true);
    setBangumiError(false);
    setBangumiMessage("正在解除绑定...");
    try {
      await apiRequest("/api/bangumi/account", { method: "DELETE" });
      setBangumi(null);
      setBangumiMessage("已解除 Bangumi 绑定，原有媒体记录已保留");
    } catch (error) {
      setBangumiError(true);
      setBangumiMessage(error instanceof Error ? error.message : "解绑失败");
    } finally {
      setBusy(false);
    }
  }

  async function bindAnimeSchedule() {
    setBusy(true);
    setAnimeScheduleError(false);
    setAnimeScheduleMessage("正在验证 Application Token...");
    try {
      const payload = await apiRequest("/api/integrations/animeschedule", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: animeScheduleToken }),
      });
      setAnimeSchedule(payload as unknown as AnimeScheduleBinding);
      setAnimeScheduleToken("");
      setAnimeScheduleMessage("AnimeSchedule 放送源已连接");
    } catch (error) {
      setAnimeScheduleError(true);
      setAnimeScheduleMessage(error instanceof Error ? error.message : "连接失败");
    } finally {
      setBusy(false);
    }
  }

  async function unbindAnimeSchedule() {
    if (!window.confirm("确认移除当前保存的 AnimeSchedule 令牌吗？")) return;
    setBusy(true);
    setAnimeScheduleError(false);
    try {
      const payload = await apiRequest("/api/integrations/animeschedule", { method: "DELETE" });
      setAnimeSchedule(payload as unknown as AnimeScheduleBinding);
      setAnimeScheduleMessage(payload.configured ? "已切回服务端环境变量令牌" : "已解除 AnimeSchedule 连接");
    } catch (error) {
      setAnimeScheduleError(true);
      setAnimeScheduleMessage(error instanceof Error ? error.message : "移除失败");
    } finally {
      setBusy(false);
    }
  }

  const mustChange = data.account.mustChangePassword;
  const canClose = !mustChange && !busy && (ready || !forcePasswordChange);
  const logout = async () => {
    setBusy(true);
    setMessage("");
    try {
      await apiRequest("/api/auth/logout", { method: "POST" });
      window.location.replace("/login");
    } catch (error) {
      setMessageTone("error");
      setMessage(error instanceof TypeError ? "退出登录失败，请检查网络后重试。" : error instanceof Error ? error.message : "退出登录失败，请重试。");
      setBusy(false);
    }
  };

  const { dialogRef, requestClose } = useDialogBehavior<HTMLDivElement>({ close: onClose, busy: !canClose });
  function closeMcp() {
    setMcpOpen(false);
    const url = new URL(window.location.href);
    if (!url.searchParams.has("mcp")) return;
    url.searchParams.delete("mcp");
    window.history.replaceState(window.history.state, "", url);
  }

  return <><div className="overlay security-overlay" inert={mcpOpen} onPointerDown={(event) => {
    if (event.target === event.currentTarget) requestClose();
  }}><div ref={dialogRef} tabIndex={-1} className="security-modal" role="dialog" aria-modal="true" aria-labelledby="account-dialog-title">
    <section className="security-panel embedded" aria-busy={!ready && !loadError}>
    <DialogHeading title="账号与数据" id="account-dialog-title" className="security-heading" onClose={requestClose} disabled={!canClose} closeLabel="关闭账号与数据" />
    <div className="security-navigation">
      <SegmentedControl<SettingsTab> label="设置分组" value={mustChange ? "account" : tab} onChange={selectTab} disabled={busy || mustChange}
        options={[{ value: "account", label: "账号安全" }, { value: "integrations", label: "数据源" }, { value: "backup", label: "备份" }]} />
      <ActionButton className="mcp-entry" disabled={busy || mustChange} onClick={() => setMcpOpen(true)}>MCP 连接器 ›</ActionButton>
    </div>
    <div className={`security-panel-progress ${ready || loadError ? "ready" : ""}`} aria-hidden="true" />
    {mustChange && <div className="security-force-banner" role="alert">当前正在使用一次性临时密码，请先在「账号与密码」中更新密码后再关闭此窗口。</div>}
    {message && <div className="security-toast" data-tone={messageTone} role="status" aria-live="polite"><span>{message}</span><button type="button" onClick={() => setMessage("")} aria-label="关闭提示">×</button></div>}

    {loadError && <div className="security-toast" data-tone="error" role="alert">
      <span>{loadError}</span>
      <ActionButton onClick={() => { setLoadError(""); setLoadAttempt((attempt) => attempt + 1); }}>重新读取</ActionButton>
    </div>}
    <div className="security-content">
    <div className="security-group account-group" hidden={!mustChange && tab !== "account"}>
      <section className="security-card account-security-card">
        <div className="security-card-title"><div><h2>账号与密码</h2><p>管理管理员登录凭据</p></div><span>管理员</span></div>
        <div className="security-subblock">
          <label>管理员用户名<input name="admin-username" autoComplete="off" value={username} disabled={!ready || busy} onChange={(event) => setUsername(event.target.value)} /></label>
          {!usernameConfirmOpen ? (
            <ActionButton
              variant="primary"
              disabled={!ready || busy || !username.trim() || username.trim() === data.account.username}
              onClick={() => setUsernameConfirmOpen(true)}
            >保存用户名</ActionButton>
          ) : (
            <form className="security-inline-confirm" onSubmit={submitUsername}>
              <small>修改用户名需要验证当前身份</small>
              <input name="username" autoComplete="username" value={data.account.username} readOnly hidden />
              <label>当前密码<input type="password" name="current-password" autoComplete="current-password" value={usernameAuth.currentPassword} disabled={busy} onChange={(event) => setUsernameAuth({ ...usernameAuth, currentPassword: event.target.value })} required /></label>
              {data.account.twoFactorEnabled && <label>两步验证码<input value={usernameAuth.totpCode} disabled={busy} onChange={(event) => setUsernameAuth({ ...usernameAuth, totpCode: event.target.value })} inputMode="numeric" placeholder="6 位动态口令" required /></label>}
              <div className="security-inline-actions">
                <ActionButton variant="primary" type="submit" disabled={busy}>确认保存</ActionButton>
                <ActionButton disabled={busy} onClick={() => { setUsernameConfirmOpen(false); setUsernameAuth({ currentPassword: "", totpCode: "" }); }}>取消</ActionButton>
              </div>
            </form>
          )}
        </div>
        <form onSubmit={passwordSubmit}>
          <h3>更新登录密码</h3>
          <input name="username" autoComplete="username" value={data.account.username} readOnly hidden />
          <label>当前密码<input type="password" name="current-password" autoComplete="current-password" value={passwords.currentPassword} disabled={!ready || busy} onChange={(event) => setPasswords({ ...passwords, currentPassword: event.target.value })} required /></label>
          <label>新密码（至少 12 位）<input type="password" name="new-password" autoComplete="new-password" value={passwords.newPassword} disabled={!ready || busy} onChange={(event) => setPasswords({ ...passwords, newPassword: event.target.value })} required /></label>
          {data.account.twoFactorEnabled && <label>两步验证码<input value={passwords.totpCode} disabled={!ready || busy} onChange={(event) => setPasswords({ ...passwords, totpCode: event.target.value })} inputMode="numeric" placeholder="6 位动态口令" required /></label>}
          <ActionButton variant="primary" type="submit" disabled={!ready || busy}>更新密码</ActionButton>
        </form>
      </section>

      <div className="account-security-options">
      <section className="security-card twofa-card compact-security-card">
        <div className="security-card-title"><div><h2>两步验证（2FA）</h2><p>验证器动态口令与备用恢复码</p></div><span className={data.account.twoFactorEnabled ? "enabled" : ""}>{data.account.twoFactorEnabled ? "已开启" : "未开启"}</span></div>
        {!data.account.twoFactorEnabled ? (
          !setup ? (
            <>
              <p>开启后，每次新设备登录除密码外还需输入验证器 6 位动态口令，系统同时生成一次性备用恢复码。</p>
              <ActionButton variant="primary" disabled={!ready || busy} onClick={async () => { const payload = await action({ action: "2fa-start" }, "已生成验证器密钥，请完成绑定"); if (payload) setSetup({ secret: String(payload.secret), otpauthUri: String(payload.otpauthUri) }); }}>开启两步验证</ActionButton>
            </>
          ) : (
            <form className="totp-setup" onSubmit={enableTwoFactor}>
              <p>请在验证器应用中添加以下密钥，并输入当前生成的 6 位验证码与登录密码完成启用：</p>
              <code>{setup.secret}</code>
              <label>6 位验证码<input inputMode="numeric" placeholder="输入验证器 6 位数字" value={setupCode} onChange={(event) => setSetupCode(event.target.value)} required /></label>
              <label>当前密码<input type="password" placeholder="验证管理员身份" value={setupPassword} onChange={(event) => setSetupPassword(event.target.value)} required /></label>
              <div className="security-inline-actions">
                <ActionButton variant="primary" type="submit" disabled={busy}>确认开启</ActionButton>
                <ActionButton disabled={busy} onClick={() => { setSetup(null); setSetupCode(""); setSetupPassword(""); }}>取消</ActionButton>
              </div>
            </form>
          )
        ) : (
          <>
            <p>两步验证保护中。更换设备或丢失恢复码时，可在此重新生成备用恢复码或关闭验证。</p>
            {!twoFactorAction ? (
              <div className="security-inline-actions">
                <ActionButton disabled={busy} onClick={() => setTwoFactorAction("regenerate")}>重新生成恢复码</ActionButton>
                <ActionButton variant="danger" disabled={busy} onClick={() => setTwoFactorAction("disable")}>关闭两步验证</ActionButton>
              </div>
            ) : (
              <form className="security-inline-confirm" onSubmit={submitTwoFactorAction}>
                <small>{twoFactorAction === "disable" ? "关闭两步验证需要核验当前密码与动态口令" : "重新生成后，旧的备用恢复码将立即失效"}</small>
                <label>当前密码<input type="password" value={twoFactorAuth.currentPassword} disabled={busy} onChange={(event) => setTwoFactorAuth({ ...twoFactorAuth, currentPassword: event.target.value })} required /></label>
                <label>两步验证码<input inputMode="numeric" placeholder="6 位动态口令" value={twoFactorAuth.totpCode} disabled={busy} onChange={(event) => setTwoFactorAuth({ ...twoFactorAuth, totpCode: event.target.value })} required /></label>
                <div className="security-inline-actions">
                  <ActionButton variant="primary" type="submit" disabled={busy}>{twoFactorAction === "disable" ? "确认关闭" : "确认生成"}</ActionButton>
                  <ActionButton disabled={busy} onClick={() => { setTwoFactorAction(null); setTwoFactorAuth({ currentPassword: "", totpCode: "" }); }}>取消</ActionButton>
                </div>
              </form>
            )}
          </>
        )}
        {backupCodes.length > 0 && <div className="backup-codes"><b>备用恢复码（仅显示本次，请立即妥善保存）</b><code>{backupCodes.join("\n")}</code></div>}
      </section>

      <section className="security-card security-sessions-card">
        <div className="security-card-title">
          <div><h2 id="security-session-title">登录设备与会话</h2><p>管理登录有效期与已登录终端</p></div>
          {ready && <span>{data.sessions.length} 台</span>}
        </div>
        <div className="session-viewport" tabIndex={0} role="region" aria-labelledby="security-session-title">
          <div className="session-details-body">
            <div className="session-duration-row">
              <label>登录保持时间
                <select value={data.account.sessionDuration} disabled={!ready || busy} onChange={(event) => action({ action: "duration", sessionDuration: Number(event.target.value) }, "登录保持时间已更新")}>
                  {data.durations.map((duration) => <option key={duration} value={duration}>{durationLabels[duration] || `${duration} 秒`}</option>)}
                </select>
              </label>
              <ActionButton variant="danger" disabled={!ready || busy} onClick={() => {
                if (window.confirm("确认退出所有设备吗？当前设备也会退出，并返回登录页。")) {
                  action({ action: "session-delete-all" }, "已注销所有登录设备", "/login");
                }
              }}>全部退出</ActionButton>
            </div>
            <div className="session-list">
              {data.sessions.map((session) => {
                const draft = sessionNameDrafts[session.id] ?? session.deviceName ?? "";
                return <div className="session-row" key={session.id}>
                  <b>{draft || (session.current ? "当前设备" : "已登录设备")}{session.current ? "（当前）" : ""}</b>
                  <span>{session.userAgent || "未知浏览器"}</span>
                  <small>{session.ip || "未知 IP"} · 有效期至 {new Date(session.expiresAt).toLocaleString("zh-CN")}</small>
                  <div className="session-row-actions">
                    <input value={draft} maxLength={60} placeholder="备注设备名称" aria-label={`${session.current ? "当前" : "已登录"}设备名称`} onChange={(event) => setSessionNameDrafts((names) => ({ ...names, [session.id]: event.target.value }))} />
                    <ActionButton disabled={!draft.trim() || busy} onClick={() => action({ action: "session-rename", id: session.id, deviceName: draft }, "设备名称已保存")}>保存名称</ActionButton>
                    <ActionButton variant="danger" disabled={busy} onClick={() => action({ action: "session-delete", id: session.id }, "已移除该设备会话", session.current ? "/login" : undefined)}>移除设备</ActionButton>
                  </div>
                </div>;
              })}
              {ready && data.sessions.length === 0 && <p>暂无登录设备</p>}
            </div>
          </div>
        </div>
      </section>
      </div>
    </div>
    <div className="security-group sources-group" hidden={mustChange || tab !== "integrations"}>
      <section className="security-card sync-settings" aria-labelledby="source-sync-title">
        <h2 id="source-sync-title">来源同步设置</h2>
        <p>修改来源 ID 或刷新资料时，只更新勾选的字段。进度、收藏状态和标签保持不变。</p>
        <div className="source-sync-grid">
          {syncSources.map(([provider, label, description]) => (
            <div className="source-sync-card" role="group" aria-label={label} key={provider}>
              <div className="source-sync-heading"><b>{label}</b><small>{description}</small></div>
              <div className="source-sync-options">
                {syncFields.map(([field, fieldLabel]) => (
                  <label key={field} className="source-sync-toggle">
                    <input type="checkbox" checked={syncSettings[provider][field]} onChange={() => toggleSyncSetting(provider, field)} />
                    <span>{fieldLabel}</span>
                  </label>
                ))}
              </div>
            </div>
          ))}
        </div>
      </section>
      <section className="security-card integration-card bangumi-card">
        <div className="security-card-title"><div><h2>Bangumi 同步</h2><p>双向同步收藏状态、评分与进度</p></div><span className={bangumi ? "enabled" : ""}>{bangumi ? "已绑定" : "未绑定"}</span></div>
        <p>Access Token 仅在服务端加密存储。<a href="https://next.bgm.tv/demo/access-token" target="_blank" rel="noreferrer">前往创建令牌 ↗</a></p>
        <div className="security-form-row">
          <label>Access Token<input type="password" value={bangumiToken} onChange={(event) => setBangumiToken(event.target.value)} placeholder="粘贴 Bangumi Access Token" autoComplete="off" /></label>
          <label>令牌有效期<select value={bangumiValidityDays} onChange={(event) => setBangumiValidityDays(Number(event.target.value))}>{tokenValidityOptions.map((days) => <option key={days} value={days}>{days} 天</option>)}</select></label>
        </div>
        <small className="security-hint">有效期请与在 Bangumi 创建令牌时选择的时长一致</small>
        <ActionButton variant="primary" disabled={busy || !bangumiToken.trim()} onClick={bindBangumi}>{busy ? "处理中…" : bangumi ? "更新令牌" : "保存并绑定"}</ActionButton>
        {bangumiMessage && <p className={`bangumi-binding-message ${bangumiError ? "error" : "success"}`} role="status" aria-live="polite">{bangumiMessage}</p>}
        {bangumi ? <div className="bangumi-binding-status"><b>{bangumi.username}</b><span>用户 ID：{bangumi.bangumiUserId}</span><strong className={bangumi.tokenExpiresAt && new Date(bangumi.tokenExpiresAt).getTime() <= now ? "expired" : ""}>{expiryCountdown(bangumi.tokenExpiresAt, now)}</strong><span>上次同步：{bangumi.lastSyncAt ? new Date(bangumi.lastSyncAt).toLocaleString("zh-CN") : "尚未同步"}</span><div className="bangumi-sync-direction" role="group" aria-label="Bangumi 同步方向"><button type="button" className={bangumiSyncDirection === "pull" ? "active" : ""} onClick={() => setBangumiSyncDirection("pull")}>↓ 从 Bangumi 导入</button><button type="button" className={bangumiSyncDirection === "push" ? "active" : ""} onClick={() => setBangumiSyncDirection("push")}>↑ 同步到 Bangumi</button></div><ActionButton variant="primary" disabled={busy} onClick={syncBangumiAccount}>{busy ? "同步中…" : bangumiSyncDirection === "pull" ? "立即导入收藏" : "立即同步到 Bangumi"}</ActionButton><ActionButton variant="danger" disabled={busy} onClick={unbindBangumi}>解除绑定（保留本地媒体）</ActionButton></div> : null}
      </section>

      <section className="security-card integration-card anime-schedule-card">
        <div className="security-card-title"><div><h2>AnimeSchedule</h2><p>补充精确放送时间</p></div><span className={animeSchedule?.configured ? "enabled" : ""}>{animeSchedule?.configured ? "已连接" : "未配置"}</span></div>
        <p>通过官方 v3 接口获取更准确的剧集放送时间。<a href="https://animeschedule.net/" target="_blank" rel="noreferrer">前往获取令牌 ↗</a></p>
        <label>Application Token<input type="password" value={animeScheduleToken} onChange={(event) => setAnimeScheduleToken(event.target.value)} placeholder="粘贴 AnimeSchedule Application Token" autoComplete="off" /></label>
        <ActionButton variant="primary" disabled={busy || !animeScheduleToken.trim()} onClick={bindAnimeSchedule}>{busy ? "处理中…" : animeSchedule?.configured ? "更新令牌" : "保存并连接"}</ActionButton>
        {animeScheduleMessage && <p className={`bangumi-binding-message ${animeScheduleError ? "error" : "success"}`} role="status" aria-live="polite">{animeScheduleMessage}</p>}
        {animeSchedule?.configured && <div className="bangumi-binding-status"><span>凭据来源：{animeSchedule.source === "settings" ? "账号与数据设置" : "服务端环境变量"}</span><span>最近验证：{animeSchedule.lastVerifiedAt ? new Date(animeSchedule.lastVerifiedAt).toLocaleString("zh-CN") : "环境变量模式"}</span>{animeSchedule.source === "settings" && <ActionButton variant="danger" disabled={busy} onClick={unbindAnimeSchedule}>移除当前令牌</ActionButton>}</div>}
      </section>

      <section className="security-card integration-card anilist-card">
        <div className="security-card-title"><div><h2>AniList 状态</h2><p>公共接口补充放送时间与封面</p></div><span className={aniListStatus?.ok ? "enabled" : ""}>{aniListStatus ? (aniListStatus.ok ? "正常" : aniListStatus.status || "异常") : "检测中"}</span></div>
        <p>使用 AniList 公共 GraphQL 接口，无需额外配置令牌；仅用于补充下一集时间、集数与封面，不会修改你的收藏。</p>
        <div className="bangumi-binding-status anilist-status"><span>接口状态：{aniListStatus ? (aniListStatus.ok ? "连接正常" : aniListStatus.status || "异常") : "检测中"}</span><span>最近检查：{aniListStatus?.checkedAt ? new Date(aniListStatus.checkedAt).toLocaleString("zh-CN") : "-"}</span>{typeof aniListStatus?.latency === "number" && <span>响应延迟：{aniListStatus.latency} ms</span>}</div>
        <div className="anilist-card-actions"><a className="auth-link" href="https://docs.anilist.co/" target="_blank" rel="noreferrer">查看接口文档 ↗</a></div>
      </section>

    </div>
    <div className="security-group backup-group" hidden={mustChange || tab !== "backup"}>
      {backupVisited && <LazyPanel close={requestClose}
        fallback={<p role="status">正在加载备份功能…</p>}
        errorFallback={<p role="alert">备份功能加载失败，请刷新后重试。</p>}>
        <BackupPanel />
      </LazyPanel>}
    </div>
    </div>
    <footer className="security-footer"><ActionButton onClick={logout} disabled={busy}>退出登录</ActionButton></footer>
  </section></div></div>{mcpOpen && <McpManagementDialog close={closeMcp} />}</>;
}
