"use client";

import { ActionButton } from "./tracker/ui";
import { SettingsFrame } from "./tracker/settings-frame";
import { LazyPanel, loadPanel } from "./tracker/lazy-panel";
import { useSecurityPanel, type SecurityPanelProps } from "./security/use-security-panel";
import { CredentialForms } from "./security/credentials";
import { TwoFactorCard } from "./security/two-factor-card";
import { SessionList } from "./security/session-list";
import { SensitiveDialog } from "./security/sensitive-dialog";
import { IntegrationCards } from "./security/integration-cards";

const BackupPanel = loadPanel(async () => ({ default: (await import("./backup-panel")).BackupPanel }));

export function SecurityPanel(props: SecurityPanelProps) {
  const {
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
    credentials,
    twoFactor,
    activeSessions,
    integrations,
  } = useSecurityPanel(props);
  return (
    <SettingsFrame sidebar={sidebar} page={page} back={back} close={close} busy={!canClose}>
      <section className="security-panel" aria-busy={!ready && !loadError}>
        <div className={`security-panel-progress ${ready || loadError ? "ready" : ""}`} aria-hidden="true" />
        {mustChange && (
          <div className="security-force-banner" role="alert">
            当前正在使用一次性临时密码，请先在「账号与密码」中更新密码后再关闭此窗口。
          </div>
        )}
        {message && (
          <div className="security-toast" data-tone={messageTone} role="status" aria-live="polite">
            <span>{message}</span>
            <button type="button" onClick={() => setMessage("")} aria-label="关闭提示">
              ×
            </button>
          </div>
        )}
        {loadError && (
          <div className="security-toast" data-tone="error" role="alert">
            <span>{loadError}</span>
            <ActionButton
              onClick={() => {
                setLoadError("");
                setLoadAttempt((attempt) => attempt + 1);
              }}
            >
              重新读取
            </ActionButton>
          </div>
        )}
        <div className="security-content">
          {page === "account" && (
            <div className="security-group account-group">
              <CredentialForms {...credentials} />
              <div className="account-security-options">
                <TwoFactorCard {...twoFactor} />
                <SessionList {...activeSessions} />
              </div>
            </div>
          )}
          {page === "integrations" && ready && (
            <div className="security-group sources-group">
              <IntegrationCards {...integrations} />
            </div>
          )}
          {page === "backup" && ready && (
            <div className="security-group backup-group">
              <LazyPanel
                close={back}
                fallback={<p role="status">正在加载备份功能…</p>}
                errorFallback={<p role="alert">备份功能加载失败，请刷新后重试。</p>}
              >
                <BackupPanel onBusyChange={setBusy} requestProof={requestProof} />
              </LazyPanel>
            </div>
          )}
        </div>
        {prompt && <SensitiveDialog prompt={prompt} account={credentials.data.account} />}
        {page === "account" && (
          <footer className="security-footer">
            <ActionButton onClick={logout} disabled={busy}>
              退出登录
            </ActionButton>
          </footer>
        )}
      </section>
    </SettingsFrame>
  );
}
