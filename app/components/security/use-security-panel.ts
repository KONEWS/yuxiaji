import { clearLibraryCache } from "../../lib/library-cache";
import { FormEvent, useCallback, useEffect, useState } from "react";
import type { SyncField, SyncProvider, SyncSettings } from "../../lib/constants";
import { ClientApiError } from "../../lib/client/http";
import type { SettingsNavigation, SettingsPage } from "../tracker/settings-frame";

type Security = {
  account: { username: string; twoFactorEnabled: boolean; mustChangePassword: boolean; sessionDuration: number };
  durations: number[];
  sessions: Array<{
    id: number;
    deviceName: string;
    userAgent: string;
    ip: string;
    createdAt: string;
    lastUsedAt: string;
    expiresAt: string;
    current: boolean;
  }>;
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

const initialSecurity: Security = {
  account: { username: "", twoFactorEnabled: false, mustChangePassword: false, sessionDuration: 2592000 },
  durations: [86400, 604800, 1296000, 2592000, 31536000],
  sessions: [],
};

async function apiRequest(path: string, init?: RequestInit) {
  const response = await fetch(path, init);
  const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    const error = typeof payload.error === "string" ? payload.error : "请求失败";
    const details = typeof payload.details === "string" ? payload.details : "";
    throw new ClientApiError([error, details].filter(Boolean).join("："), response.status);
  }
  return payload;
}

export type SecurityPanelProps = SettingsNavigation & {
  draft: ReturnType<typeof import("../tracker/settings-modal").useSecurityDraft>;
  tab: Extract<SettingsPage, "account" | "integrations" | "backup">;
  syncSettings: SyncSettings;
  toggleSyncSetting: (provider: SyncProvider, field: SyncField) => void;
};

export function useSecurityPanel({
  draft,
  tab,
  back,
  close,
  sidebar,
  syncSettings,
  toggleSyncSetting,
}: SecurityPanelProps) {
  const {
    passwords,
    setPasswords,
    setup,
    setSetup,
    setupCode,
    setSetupCode,
    setupPassword,
    setSetupPassword,
    backupCodes,
    setBackupCodes,
    bangumiToken,
    setBangumiToken,
    animeScheduleToken,
    setAnimeScheduleToken,
  } = draft;
  const [data, setData] = useState<Security>(initialSecurity);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [message, setMessage] = useState("");
  const [messageTone, setMessageTone] = useState<"success" | "error">("success");
  const [busy, setBusy] = useState(false);

  const [sessionAuth, setSessionAuth] = useState({ currentPassword: "", totpCode: "" });
  const [username, setUsername] = useState("");
  const [usernameConfirmOpen, setUsernameConfirmOpen] = useState(false);
  const [usernameAuth, setUsernameAuth] = useState({ currentPassword: "", totpCode: "" });

  const [twoFactorAction, setTwoFactorAction] = useState<null | "disable" | "regenerate">(null);
  const [twoFactorAuth, setTwoFactorAuth] = useState({ currentPassword: "", totpCode: "" });

  const [forcePasswordChange] = useState(() => new URLSearchParams(window.location.search).get("force") === "1");
  const [bangumi, setBangumi] = useState<BangumiBinding | null>(null);
  const [bangumiValidityDays, setBangumiValidityDays] = useState(7);
  const [bangumiSyncDirection, setBangumiSyncDirection] = useState<"pull" | "push">("pull");
  const [bangumiMessage, setBangumiMessage] = useState("");
  const [bangumiError, setBangumiError] = useState(false);

  const [animeSchedule, setAnimeSchedule] = useState<AnimeScheduleBinding | null>(null);
  const [animeScheduleMessage, setAnimeScheduleMessage] = useState("");
  const [animeScheduleError, setAnimeScheduleError] = useState(false);

  const [aniListStatus, setAniListStatus] = useState<AniListStatus | null>(null);
  const [sessionNameDrafts, setSessionNameDrafts] = useState<Record<number, string>>({});
  const [now, setNow] = useState(() => Date.now());

  const sessions = data.sessions.filter((session) => Date.parse(session.expiresAt) > now);
  const receiveSecurity = useCallback(
    (security: Record<string, unknown>) => {
      const next = security as unknown as Security;
      if (
        typeof next.account?.mustChangePassword !== "boolean" ||
        !Array.isArray(next.sessions) ||
        !Array.isArray(next.durations)
      ) {
        throw new Error("账号状态响应无效");
      }
      if (!next.account.twoFactorEnabled) setBackupCodes([]);
      setData(next);
      setUsername(next.account.username);
      setSessionNameDrafts(
        Object.fromEntries(next.sessions.map((session) => [session.id, session.deviceName || ""])),
      );
      setReady(true);
      setLoadError("");
    },
    [setBackupCodes],
  );

  useEffect(() => {
    let active = true;
    apiRequest("/api/auth/security", { cache: "no-store" })
      .then((security) => {
        if (!active) return;
        receiveSecurity(security);
      })
      .catch((error: unknown) => {
        if (!active) return;
        if (error instanceof ClientApiError && error.status === 401) {
          window.location.replace("/login");
          return;
        }
        setLoadError("暂时无法读取账号状态，请稍后重试。");
      });
    return () => {
      active = false;
    };
  }, [loadAttempt, receiveSecurity]);

  useEffect(() => {
    if (tab !== "integrations" || !ready || data.account.mustChangePassword) return;
    let active = true;
    async function loadIntegrations() {
      const [bangumiResult, animeScheduleResult, aniListResult] = await Promise.allSettled([
        apiRequest("/api/bangumi/account", { cache: "no-store" }),
        apiRequest("/api/integrations/animeschedule", { cache: "no-store" }),
        apiRequest("/api/health", { cache: "no-store" }),
      ]);
      if (!active) return;
      if (bangumiResult.status === "fulfilled")
        setBangumi((bangumiResult.value.account || null) as BangumiBinding | null);
      else {
        setBangumiError(true);
        setBangumiMessage(
          bangumiResult.reason instanceof Error ? bangumiResult.reason.message : "无法读取 Bangumi 绑定状态",
        );
      }
      if (animeScheduleResult.status === "fulfilled")
        setAnimeSchedule(animeScheduleResult.value as unknown as AnimeScheduleBinding);
      else {
        setAnimeScheduleError(true);
        setAnimeScheduleMessage(
          animeScheduleResult.reason instanceof Error
            ? animeScheduleResult.reason.message
            : "无法读取 AnimeSchedule 配置",
        );
      }
      if (aniListResult.status === "fulfilled") {
        const services = Array.isArray((aniListResult.value as { services?: unknown }).services)
          ? (aniListResult.value as { services: Array<AniListStatus & { id?: string }> }).services
          : [];
        const service = services.find((item) => item.id === "anilist");
        setAniListStatus(
          service
            ? {
                ok: Boolean(service.ok),
                status: service.status,
                latency: service.latency,
                checkedAt: String((aniListResult.value as { checkedAt?: unknown }).checkedAt || ""),
              }
            : null,
        );
      }
    }
    void loadIntegrations();
    return () => {
      active = false;
    };
  }, [tab, ready, data.account.mustChangePassword]);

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
      setSessionAuth({ currentPassword: "", totpCode: "" });
      if (destination) {
        window.location.replace(destination);
        return payload;
      }
      if (body.action === "2fa-disable") setBackupCodes([]);
      else if (Array.isArray(payload.backupCodes)) setBackupCodes(payload.backupCodes.map(String));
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
      {
        action: "username",
        username: username.trim(),
        currentPassword: usernameAuth.currentPassword,
        totpCode: usernameAuth.totpCode,
      },
      "用户名已更新",
    );
    if (payload) {
      setUsernameConfirmOpen(false);
      setUsernameAuth({ currentPassword: "", totpCode: "" });
    }
  }

  async function passwordSubmit(event: FormEvent) {
    event.preventDefault();
    const payload = await action(
      { action: "password", ...passwords, revokeOtherSessions: true },
      "登录密码已更新",
      "/",
    );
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
    if (
      bangumiSyncDirection === "push" &&
      !window.confirm(
        "将月下集中由 Bangumi 管理的条目状态、评分、标签和备注同步到 Bangumi；动画进度仅补记已看章节，不会取消远端记录。确认继续？",
      )
    )
      return;
    setBusy(true);
    setBangumiError(false);
    setBangumiMessage(
      bangumiSyncDirection === "pull" ? "正在从 Bangumi 导入收藏..." : "正在同步月下集收藏到 Bangumi...",
    );
    try {
      const payload = await apiRequest("/api/bangumi/account/sync", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ direction: bangumiSyncDirection }),
      });
      const refreshed = await apiRequest("/api/bangumi/account", { cache: "no-store" });
      setBangumi((refreshed.account || null) as BangumiBinding | null);
      const firstError =
        Array.isArray(payload.errors) && payload.errors[0] && typeof payload.errors[0] === "object"
          ? String((payload.errors[0] as { error?: unknown }).error || "")
          : "";
      setBangumiMessage(
        `${bangumiSyncDirection === "pull" ? "导入" : "同步"}完成：成功 ${String(payload.synced ?? 0)} 条${payload.failed ? `，失败 ${String(payload.failed)} 条${firstError ? `（${firstError}）` : ""}` : ""}`,
      );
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
      clearLibraryCache();
      window.location.replace("/login");
    } catch (error) {
      setMessageTone("error");
      setMessage(
        error instanceof TypeError
          ? "退出登录失败，请检查网络后重试。"
          : error instanceof Error
            ? error.message
            : "退出登录失败，请重试。",
      );
      setBusy(false);
    }
  };

  const page = mustChange ? "account" : tab;
  return {
    back,
    close,
    sidebar,
    ready,
    loadError,
    setLoadError,
    setLoadAttempt,
    message,
    setMessage,
    messageTone,
    busy,
    setBusy,
    mustChange,
    canClose,
    logout,
    page,
    credentials: {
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
    },
    twoFactor: {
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
    },
    activeSessions: {
      data,
      ready,
      busy,
      sessionAuth,
      setSessionAuth,
      sessionNameDrafts,
      setSessionNameDrafts,
      sessions,
      action,
    },
    integrations: {
      syncSettings,
      toggleSyncSetting,
      bangumiToken,
      setBangumiToken,
      animeScheduleToken,
      setAnimeScheduleToken,
      busy,
      bangumi,
      bangumiValidityDays,
      setBangumiValidityDays,
      bangumiSyncDirection,
      setBangumiSyncDirection,
      bangumiMessage,
      bangumiError,
      animeSchedule,
      animeScheduleMessage,
      animeScheduleError,
      aniListStatus,
      now,
      bindBangumi,
      syncBangumiAccount,
      unbindBangumi,
      bindAnimeSchedule,
      unbindAnimeSchedule,
    },
  };
}
