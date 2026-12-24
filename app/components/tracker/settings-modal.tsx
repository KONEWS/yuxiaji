"use client";

import { useRef, useState, type ReactNode } from "react";
import { DEFAULT_AVATAR_INITIAL, type SyncField, type SyncProvider, type SyncSettings } from "../../lib/constants";
import type { BackgroundTransform } from "../../lib/cover-framing";
import { useMediaQuery } from "./use-media-query";
import { ThemeSelector } from "./theme";
import { LazyPanel, loadPanel } from "./lazy-panel";
import { SettingsFrame, settingsTitles, type SettingsPage } from "./settings-frame";
import { SegmentedControl } from "./ui";

const SecurityPanel = loadPanel(async () => ({ default: (await import("../security-panel")).SecurityPanel }));
const McpManagementDialog = loadPanel(async () => ({ default: (await import("../mcp-management-dialog")).McpManagementDialog }));
const CacheSettings = loadPanel(() => import("./cache-settings"));
const UploadUsageSettings = loadPanel(() => import("./upload-usage-settings"));
const BackgroundSettings = loadPanel(() => import("./background-settings"), <p role="status">正在加载…</p>);

function ThemeColorControl({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const commit = (input: HTMLInputElement) => { if (/^#[0-9a-f]{6}$/i.test(input.value)) onChange(input.value.toUpperCase()); else input.value = value; };
  return <div className="color-option"><input className="color-picker" type="color" value={value} onChange={(event) => onChange(event.target.value.toUpperCase())} aria-label={`${label}取色器`} /><label><b>{label}</b><input defaultValue={value} onBlur={(event) => commit(event.currentTarget)} onKeyDown={(event) => { if (event.key === "Enter") commit(event.currentTarget); }} aria-label={`${label} HEX 色值`} /></label></div>;
}

const icons = {
  colors: "M12 3a9 9 0 0 0 0 18c2 0 2.6-1.6 1.5-3-1.1-1.6 0-3 1.7-3H17c6 0 5-12-5-12ZM7.5 11h.2M10 7.5h.2M15 8h.2M17 11h.2",
  font: "M3 19 9 5l6 14M5.5 14h7M16 11h6m-3 0v8",
  title: "M4 6h16M4 12h11M4 18h14",
  background: "M6 4h12q2 0 2 2v12q0 2-2 2H6q-2 0-2-2V6q0-2 2-2ZM4 16l5-5 5 5 3-3 3 3M15.5 8.5h.3",
  account: "M12 3 4 6v5c0 5 4 8 8 10 4-2 8-5 8-10V6ZM9 12l2 2 4-4",
  integrations: "M4 11a8 8 0 0 1 14-4l2 2m0-5v5h-5M20 13a8 8 0 0 1-14 4l-2-2m0 5v-5h5",
  cache: "M4 6a8 3 0 1 0 16 0a8 3 0 1 0-16 0v12a8 3 0 0 0 16 0V6M4 12a8 3 0 0 0 16 0",
  uploads: "M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4M12 15V4m-5 5 5-5 5 5",
  backup: "M7 18H6a4 4 0 0 1-1-8 7 7 0 0 1 14-1 5 5 0 0 1-1 9h-1M12 21V11m-3 3 3-3 3 3",
  mcp: "M9 4v5m6-5v5M5 9h14M7 9v3a5 5 0 0 0 10 0V9m-5 8v4",
};
const fonts = [
  { value: "modern", label: "现代黑体" }, { value: "round", label: "清爽圆体" }, { value: "serif", label: "书卷宋体" },
];
const titles = [{ value: "cn", label: "中文优先" }, { value: "jp", label: "日文优先" }];
type InlineOption = "colors" | "font" | "title";

function SettingRow({ name, label, value, expanded, onClick }: {
  name: keyof typeof icons; label: string; value?: ReactNode; expanded?: boolean; onClick: () => void;
}) {
  return <button type="button" className="setting-row" data-route={name} aria-expanded={expanded} onClick={onClick}>
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d={icons[name]} /></svg>
    <span>{label}</span><span className="setting-value">{value}</span>
    <svg className="setting-arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7" /></svg>
  </button>;
}

function initialPage(): SettingsPage {
  const params = new URLSearchParams(window.location.search);
  if (params.get("force") === "1") return "account";
  if (params.get("mcp") === "1") return "mcp";
  if (params.has("baidu") || window.location.hash === "#backup-cloud") return "backup";
  return "account";
}

// Sensitive drafts belong to this dialog only. Never put them in preferences or browser storage.
export function useSecurityDraft() {
  const [passwords, setPasswords] = useState({ currentPassword: "", newPassword: "", totpCode: "" });
  const [setup, setSetup] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [setupCode, setSetupCode] = useState("");
  const [setupPassword, setSetupPassword] = useState("");
  const [backupCodes, setBackupCodes] = useState<string[]>([]);
  const [bangumiToken, setBangumiToken] = useState("");
  const [animeScheduleToken, setAnimeScheduleToken] = useState("");
  return { passwords, setPasswords, setup, setSetup, setupCode, setSetupCode, setupPassword, setSetupPassword, backupCodes, setBackupCodes, bangumiToken, setBangumiToken, animeScheduleToken, setAnimeScheduleToken };
}

export function SettingsModal(props: {
  font: string; setFont: (value: string) => void;
  primaryColor: string; setPrimaryColor: (value: string) => void;
  accentColor: string; setAccentColor: (value: string) => void;
  softness: number; setSoftness: (value: number) => void;
  titleMode: string; setTitleMode: (value: string) => void;
  avatarUrl: string; chooseAvatar: (file?: File) => void; resetAvatar: () => void;
  backgroundUrl: string;
  backgroundTransform: BackgroundTransform;
  setBackgroundTransform: (transform: BackgroundTransform) => void;
  backgroundReady: boolean;
  backgroundUploading: boolean;
  uploadBackground: (file?: File) => void;
  syncSettings: SyncSettings; toggleSyncSetting: (provider: SyncProvider, field: SyncField) => void;
  close: () => void;
  initialSecurityOpen?: boolean;
  onSecurityClosed?: () => void;
}) {
  const desktop = useMediaQuery("(min-width: 900px)");
  const avatarInput = useRef<HTMLInputElement>(null);
  const draft = useSecurityDraft();
  const [page, setPage] = useState<SettingsPage | undefined>(() => props.initialSecurityOpen ? initialPage() : undefined);
  const [restore, setRestore] = useState<SettingsPage>();
  const [open, setOpen] = useState<InlineOption>();
  function back() {
    setRestore(page);
    setPage(undefined);
    if (props.initialSecurityOpen) props.onSecurityClosed?.();
  }
  function close() {
    if (props.initialSecurityOpen) props.onSecurityClosed?.();
    props.close();
  }
  function inline(name: InlineOption) {
    return { name, expanded: open === name, onClick: () => setOpen(open === name ? undefined : name) };
  }
  function route(name: SettingsPage, value?: string) {
    return <SettingRow name={name} label={settingsTitles[name]} value={value} onClick={() => { setOpen(undefined); setPage(name); }} />;
  }

  const profile = <div className="preferences-profile">
      <input hidden ref={avatarInput} type="file" accept="image/jpeg,image/png,image/webp,image/gif"
        onChange={event => { props.chooseAvatar(event.target.files?.[0]); event.currentTarget.value = ""; }} />
      <button type="button" onClick={() => avatarInput.current?.click()}>
        <span className="avatar-preview">{props.avatarUrl ? <img src={props.avatarUrl} alt="" /> : DEFAULT_AVATAR_INITIAL}</span>
        更换头像
      </button>
      {props.avatarUrl && <button type="button" onClick={props.resetAvatar}>恢复默认</button>}
    </div>;
  function navItem(target?: SettingsPage) {
    return <button type="button" data-route={target ?? "appearance"} aria-current={page === target ? "page" : undefined}
      onClick={() => {
        if (target === page) return;
        if (props.initialSecurityOpen) props.onSecurityClosed?.();
        setOpen(undefined);
        if (!target) setRestore(page);
        setPage(target);
      }}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d={icons[target ?? "colors"]} /></svg>
      {target ? settingsTitles[target] : "外观与显示"}
    </button>;
  }
  const sidebar = desktop && <>
    <h2>设置</h2>
    <nav aria-label="设置分类">
      <h3>个性化</h3>
      {navItem()}
      {navItem("background")}
      <h3>账号与数据</h3>
      {navItem("account")}
      {navItem("integrations")}
      {navItem("backup")}
      {navItem("cache")}
      {navItem("uploads")}
      {navItem("mcp")}
    </nav>
    {profile}
  </>;
  const navigation = { back, close, sidebar };
  if (page) return <LazyPanel key={page} close={close}
    fallback={<SettingsFrame page={page} {...navigation}><p role="status">正在加载…</p></SettingsFrame>}>
    {page === "mcp" ? <McpManagementDialog {...navigation} />
      : page === "cache" ? <CacheSettings {...navigation} />
      : page === "uploads" ? <UploadUsageSettings {...navigation} />
      : page === "background" ? <SettingsFrame page={page} {...navigation}>
        <BackgroundSettings src={props.backgroundUrl} transform={props.backgroundTransform} setTransform={props.setBackgroundTransform}
          softness={props.softness} setSoftness={props.setSoftness} upload={props.uploadBackground}
          ready={props.backgroundReady} uploading={props.backgroundUploading} />
      </SettingsFrame>
      : <SecurityPanel draft={draft} tab={page} {...navigation} syncSettings={props.syncSettings} toggleSyncSetting={props.toggleSyncSetting} />}
  </LazyPanel>;

  return <SettingsFrame sidebar={sidebar} close={close} restore={restore}>
    {!desktop && profile}
    <section className="preferences-section">
      {!desktop && <h3>外观与显示</h3>}
      <div className="preferences-group">
        <div className="preferences-theme"><span>界面主题</span><ThemeSelector desktop={desktop} /></div>
        {desktop ? <h3>主题颜色</h3> : <SettingRow {...inline("colors")} label="主题颜色" value={<span className="color-dots" aria-label={`主色 ${props.primaryColor}，辅色 ${props.accentColor}`} />} />}
        {(desktop || open === "colors") && <div className="preferences-details">
          <div className="color-options">
            <ThemeColorControl key={props.primaryColor + "primary"} label="主色" value={props.primaryColor} onChange={props.setPrimaryColor} />
            <ThemeColorControl key={props.accentColor + "accent"} label="辅色" value={props.accentColor} onChange={props.setAccentColor} />
          </div>
          <button className="reset-colors" onClick={() => { props.setPrimaryColor("#66CCFF"); props.setAccentColor("#8B8CD8"); }}>恢复默认配色</button>
        </div>}
        {desktop ? <h3>界面字体</h3> : <SettingRow {...inline("font")} label="界面字体" value={fonts.find(item => item.value === props.font)?.label} />}
        {(desktop || open === "font") && <SegmentedControl className="font-options" label="界面字体" value={props.font} onChange={props.setFont}
          options={fonts.map(({ value, label }) => ({ value, label: <b className={`font-${value}`}>{label}</b> }))} />}
        {desktop ? <h3>标题显示</h3> : <SettingRow {...inline("title")} label="标题显示" value={titles.find(item => item.value === props.titleMode)?.label} />}
        {(desktop || open === "title") && <SegmentedControl className="title-options" label="标题显示" value={props.titleMode} onChange={props.setTitleMode}
          options={titles.map(({ value, label }) => ({ value, label: <><b>{label}</b><small>{value === "cn" ? "葬送的芙莉莲" : "葬送のフリーレン"}</small></> }))} />}
        {!desktop && route("background", props.backgroundUrl ? "自定义" : "默认")}
      </div>
    </section>

    {!desktop && <section className="preferences-section">
      <h3>账号与数据</h3>
      <div className="preferences-group">
        {route("account")}
        {route("integrations")}
        {route("backup")}
        {route("cache")}
        {route("uploads")}
        {route("mcp")}
      </div>
    </section>}
  </SettingsFrame>;
}
