"use client";

import { ActionButton } from "../ui";
import { useEffect, useState } from "react";
import { removeMediaStorageLink, saveMediaStorageLink, type MediaStorageLink } from "../../../lib/client/media";
import { RoundedSelect } from "../common";
import type { FieldActivity } from "./media-fields";

const STORAGE_PROVIDERS = [
  ["mega", "MEGA"],
  ["google drive", "Google Drive"],
  ["onedrive", "OneDrive"],
  ["dropbox", "Dropbox"],
  ["baidu", "百度网盘"],
  ["aliyun", "阿里云盘"],
  ["quark", "夸克网盘"],
  ["115", "115"],
  ["webdav", "WebDAV"],
  ["s3", "S3 / R2"],
  ["nas", "NAS"],
  ["local", "本地文件"],
  ["other", "其他"],
] as const;

function emptyStorageLink(): MediaStorageLink {
  return { provider: "mega", label: "原图备份", url: "", path: "", isPrimary: false, state: "linked", note: "" };
}

export function StorageLinksField({
  mediaId,
  initialLinks,
  onChange,
  onActivity,
}: {
  mediaId: number;
  initialLinks?: MediaStorageLink[];
  onChange: (links: MediaStorageLink[]) => void;
  onActivity?: (activity: FieldActivity) => void;
}) {
  const [links, setLinks] = useState<MediaStorageLink[]>(() => initialLinks || []);
  // Keep an empty storage area out of the way until the user asks for it.
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<MediaStorageLink | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const changed =
    draft &&
    JSON.stringify(draft) !==
      JSON.stringify(draft.id ? links.find((link) => link.id === draft.id) : emptyStorageLink());
  const lockRows = busy || (onActivity !== undefined && draft !== null);
  useEffect(() => {
    onActivity?.(busy ? "busy" : changed ? "draft" : "idle");
  }, [busy, changed, onActivity]);
  const update = (next: MediaStorageLink[]) => {
    setLinks(next);
    onChange(next);
  };
  const submit = async () => {
    if (!draft || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await saveMediaStorageLink(mediaId, draft);
      update(result.storageLinks);
      setDraft(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "保存存储位置失败");
    } finally {
      setBusy(false);
    }
  };
  const remove = async (link: MediaStorageLink) => {
    if (!link.id || busy || !window.confirm(`删除${link.label || link.provider}存储位置吗？`)) return;
    setBusy(true);
    setError("");
    try {
      const result = await removeMediaStorageLink(mediaId, link.id);
      update(result.storageLinks);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "删除存储位置失败");
    } finally {
      setBusy(false);
    }
  };
  const displayProvider = (provider: string) => STORAGE_PROVIDERS.find(([id]) => id === provider)?.[1] || provider;
  return (
    <div className={`detail-storage-links ${open ? "open" : "collapsed"}`}>
      <button
        type="button"
        className="detail-source-links-toggle"
        onClick={() => setOpen((current) => !current)}
        aria-expanded={open}
      >
        <span>文件存储 {links.length ? `(${links.length})` : ""}</span>
        <b className={open ? "up" : "down"} aria-hidden="true" />
      </button>
      {open && (
        <div className="detail-storage-body">
          {links.map((link) => (
            <article key={link.id || `${link.provider}-${link.path}-${link.url}`}>
              <div>
                <b>{displayProvider(link.provider)}</b>
                {link.isPrimary && <em>主存储</em>}
                {link.state === "verified" && <span>已验证</span>}
                {link.state === "uncertain" && <span className="warn">待核对</span>}
                <small>{[link.label, link.path].filter(Boolean).join(" · ") || "存储位置"}</small>
              </div>
              <div>
                {link.url && (
                  <a href={link.url} target="_blank" rel="noreferrer">
                    打开
                  </a>
                )}
                <button type="button" onClick={() => setDraft({ ...link })} disabled={lockRows}>
                  编辑
                </button>
                <button
                  type="button"
                  className="danger-text"
                  onClick={() => void remove(link)}
                  disabled={lockRows}
                >
                  删除
                </button>
              </div>
            </article>
          ))}
          {!links.length && !draft && <p>还没有关联网盘地址。</p>}
          {draft && (
            <section className="detail-storage-editor">
              <label>
                存储服务
                <RoundedSelect
                  value={draft.provider}
                  onChange={(provider) => setDraft({ ...draft, provider })}
                  options={STORAGE_PROVIDERS.map(([value, label]) => ({ value, label }))}
                  ariaLabel="存储服务"
                />
              </label>
              <label>
                用途
                <input
                  value={draft.label || ""}
                  onChange={(event) => setDraft({ ...draft, label: event.target.value })}
                  placeholder="例如：原图备份"
                />
              </label>
              <label className="wide">
                网盘链接
                <input
                  type="url"
                  value={draft.url || ""}
                  onChange={(event) => setDraft({ ...draft, url: event.target.value })}
                  placeholder="https://..."
                />
              </label>
              <label className="wide">
                网盘路径
                <input
                  value={draft.path || ""}
                  onChange={(event) => setDraft({ ...draft, path: event.target.value })}
                  placeholder="例如：Yuexiaji/originals/pixiv/123456"
                />
              </label>
              <label className="check-field wide">
                <input
                  type="checkbox"
                  checked={Boolean(draft.isPrimary)}
                  onChange={(event) => setDraft({ ...draft, isPrimary: event.target.checked })}
                />
                设为主存储
              </label>
              <div className="detail-storage-editor-actions">
                <button type="button" onClick={() => setDraft(null)} disabled={busy}>
                  取消
                </button>
                <ActionButton
                  type="button"
                  variant="primary"
                  onClick={() => void submit()}
                  disabled={busy || (!draft.url?.trim() && !draft.path?.trim())}
                >
                  {busy ? "保存中…" : "保存"}
                </ActionButton>
              </div>
            </section>
          )}
          {!draft && (
            <button type="button" className="detail-storage-add" onClick={() => setDraft(emptyStorageLink())}>
              ＋ 添加存储位置
            </button>
          )}
          {error && (
            <p className="detail-save-error" role="alert">
              {error}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
