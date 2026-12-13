"use client";

import { useRef, useState } from "react";
import { DEFAULT_AVATAR_INITIAL, type SyncField, type SyncProvider, type SyncSettings } from "../../lib/constants";
import { SecurityPanel } from "../security-panel";
import { ThemeSelector } from "./theme";
import { DialogHeading, SegmentedControl } from "./ui";

function ThemeColorControl({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const commit = (input: HTMLInputElement) => { if (/^#[0-9a-f]{6}$/i.test(input.value)) onChange(input.value.toUpperCase()); else input.value = value; };
  return <div className="color-option"><input className="color-picker" type="color" value={value} onChange={(event) => onChange(event.target.value.toUpperCase())} aria-label={`${label}取色器`} /><label><b>{label}</b><input defaultValue={value} onBlur={(event) => commit(event.currentTarget)} onKeyDown={(event) => { if (event.key === "Enter") commit(event.currentTarget); }} aria-label={`${label} HEX 色值`} /></label></div>;
}

export function SettingsModal(props: {
  font: string; setFont: (value: string) => void;
  primaryColor: string; setPrimaryColor: (value: string) => void;
  accentColor: string; setAccentColor: (value: string) => void;
  softness: number; setSoftness: (value: number) => void;
  titleMode: string; setTitleMode: (value: string) => void;
  avatarUrl: string; chooseAvatar: (file?: File) => void; resetAvatar: () => void;
  uploadBackground: (file?: File) => void;
  syncSettings: SyncSettings; toggleSyncSetting: (provider: SyncProvider, field: SyncField) => void;
  close: () => void;
  initialSecurityOpen?: boolean;
  onSecurityClosed?: () => void;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const avatarInput = useRef<HTMLInputElement>(null);
  const [securityOpen, setSecurityOpen] = useState(Boolean(props.initialSecurityOpen));
  const closeSecurity = () => { setSecurityOpen(false); props.onSecurityClosed?.(); };
  return <><div className="overlay sheet-overlay" inert={securityOpen} onPointerDown={(event) => { if (event.target === event.currentTarget) props.close(); }}><section className="settings-sheet" role="dialog" aria-modal="true" aria-labelledby="settings-title">
    <DialogHeading eyebrow="偏好设置" title="外观设置" id="settings-title" onClose={props.close} />
    <ThemeSelector />
    <section className="settings-section avatar-settings"><div className="settings-label"><b>头像</b><span>支持 JPG、PNG、WebP 或 GIF</span></div><div className="avatar-control"><div className="avatar-preview">{props.avatarUrl ? <img src={props.avatarUrl} alt="自定义头像预览" /> : <span>{DEFAULT_AVATAR_INITIAL}</span>}</div><div><input ref={avatarInput} type="file" accept="image/jpeg,image/png,image/webp,image/gif" onChange={(event) => { props.chooseAvatar(event.target.files?.[0]); event.currentTarget.value = ""; }} /><button type="button" onClick={() => avatarInput.current?.click()}>选择头像</button>{props.avatarUrl && <button type="button" onClick={props.resetAvatar}>恢复默认</button>}</div></div></section>
    <section className="settings-section"><div className="settings-label"><b>主题颜色</b><button className="reset-colors" onClick={() => { props.setPrimaryColor("#66CCFF"); props.setAccentColor("#8B8CD8"); }}>恢复默认</button></div><div className="color-options"><ThemeColorControl key={`primary-${props.primaryColor}`} label="主色" value={props.primaryColor} onChange={props.setPrimaryColor} /><ThemeColorControl key={`accent-${props.accentColor}`} label="辅色" value={props.accentColor} onChange={props.setAccentColor} /></div></section>
    <section className="settings-section"><div className="settings-label"><b>界面字体</b></div><SegmentedControl className="font-options" label="界面字体" value={props.font} onChange={props.setFont} options={[
      { value: "modern", label: <><b>现代黑体</b><span>月下集</span></> },
      { value: "round", label: <><b>清爽圆体</b><span>轻快一点</span></> },
      { value: "serif", label: <><b>书卷宋体</b><span>安静耐看</span></> },
    ]} /></section>
    <section className="settings-section"><div className="settings-label"><b>标题显示</b><span>仅显示所选标题</span></div><SegmentedControl className="title-options" label="标题显示" value={props.titleMode} onChange={props.setTitleMode} options={[
      { value: "cn", label: <><b>中文优先</b><small>葬送的芙莉莲</small></> },
      { value: "jp", label: <><b>日文优先</b><small>葬送のフリーレン</small></> },
    ]} /></section>
    <section className="settings-section"><div className="settings-label"><b>背景图片</b></div><div className="background-control"><div><span>自定义背景会自动淡化</span></div><input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp,image/gif" onChange={(event) => props.uploadBackground(event.target.files?.[0])} /><button onClick={() => fileInput.current?.click()}>选择图片</button><label>淡化 {props.softness}%<input type="range" min="35" max="94" value={props.softness} onChange={(event) => props.setSoftness(Number(event.target.value))} /></label></div></section>
    <section className="settings-section">
      <button type="button" className="account-row" onClick={() => setSecurityOpen(true)}>
        <i>锁</i><span><b>账号与数据</b><small>账号安全、数据源同步、备份与 MCP 连接器</small></span><em>→</em>
      </button>
    </section>
      </section></div>{securityOpen && <SecurityPanel onClose={closeSecurity} syncSettings={props.syncSettings} toggleSyncSetting={props.toggleSyncSetting} />}</>;
}
