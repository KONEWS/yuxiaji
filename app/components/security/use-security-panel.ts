import { clearLibraryCache } from "../../lib/library-cache";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import type { SyncField, SyncProvider, SyncSettings } from "../../lib/constants";
import { ClientApiError } from "../../lib/client/http";
import type { SettingsNavigation, SettingsPage } from "../tracker/settings-frame";
import { requestAccount } from "../../lib/client/account";
import { useSensitiveDialog } from "./sensitive-dialog";
import { useIntegrations } from "./use-integrations";

type Security = {
  account: { username: string; twoFactorEnabled: boolean; recoveryCodesRemaining?: number; mustChangePassword: boolean; sessionDuration: number };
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

const initialSecurity: Security = {
  account: { username: "", twoFactorEnabled: false, mustChangePassword: false, sessionDuration: 2592000 },
  durations: [86400, 604800, 1296000, 2592000, 31536000],
  sessions: [],
};

function mayUseRecoveryCode(value: unknown) {
  return typeof value === "string" && !!value.trim() && !/^\d{6}$/.test(value.trim());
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
    requestAccount("/api/auth/security", { cache: "no-store" })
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

  const { prompt, requestProof: openDialog } = useSensitiveDialog();
  const refreshRemaining = useRef(false);
  const showRemaining = useCallback((recoveryCodesRemaining?: number) => {
    setData(previous => previous.account.recoveryCodesRemaining === recoveryCodesRemaining ? previous : {
      ...previous, account: { ...previous.account, recoveryCodesRemaining },
    });
  }, []);
  async function requestProof(title: string) {
    // The dialog opens in a layout effect, before the status refresh runs.
    // Clear a previous session count in the same render that opens it.
    showRemaining();
    const proof = await openDialog(title);
    if (mayUseRecoveryCode(proof?.totpCode)) refreshRemaining.current = true;
    return proof;
  }
  // A failed operation can still have used a code. Trust the authenticated
  // count after the request settles, never subtract based on a form submit.
  useEffect(() => {
    if (!ready || !data.account.twoFactorEnabled || (busy && !prompt)) return;
    let pending: AbortController | undefined;
    function refresh() {
      if (document.hidden) return;
      pending?.abort();
      const controller = new AbortController();
      pending = controller;
      // Do not advertise a previous count while a slow request is in flight.
      showRemaining();
      refreshRemaining.current = true;
      void requestAccount("/api/auth/status", { cache: "no-store", signal: controller.signal })
        .then(result => (result.account as Security["account"] | null)?.recoveryCodesRemaining)
        .catch(() => undefined)
        .then(recoveryCodesRemaining => {
          if (controller.signal.aborted) return;
          refreshRemaining.current = false;
          showRemaining(recoveryCodesRemaining);
        });
    }
    // Another session can use or replace codes. Refresh only the count,
    // without resetting drafts in the open security form.
    if (refreshRemaining.current || prompt || twoFactorAction || usernameConfirmOpen) refresh();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      pending?.abort();
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [busy, ready, data.account.twoFactorEnabled, prompt, twoFactorAction, usernameConfirmOpen, showRemaining]);
  const integrations = useIntegrations(
    tab === "integrations" && ready && !data.account.mustChangePassword,
    draft,
    setBusy,
    requestProof,
  );

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  async function action(body: Record<string, unknown>, successText = "设置已保存", destination?: "/" | "/login") {
    setBusy(true);
    setMessage("");
    try {
      const payload = await requestAccount("/api/auth/security", {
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
        receiveSecurity(await requestAccount("/api/auth/security", { cache: "no-store" }));
      } catch {
        setReady(false);
        setLoadError("账号状态刷新失败，请重新读取。");
      }
      return payload;
    } catch (error) {
      if (mayUseRecoveryCode(body.totpCode)) refreshRemaining.current = true;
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

  const mustChange = data.account.mustChangePassword;
  const canClose = !mustChange && !busy && (ready || !forcePasswordChange);
  const logout = async () => {
    setBusy(true);
    setMessage("");
    try {
      await requestAccount("/api/auth/logout", { method: "POST" });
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
    prompt,
    requestProof,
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
      busy,
      now,
      ...integrations,
    },
  };
}
