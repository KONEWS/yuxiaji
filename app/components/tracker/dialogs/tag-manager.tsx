"use client";

import { useDialogBehavior } from "../use-dialog-behavior";

import { ActionButton, DialogActions, DialogHeading } from "../ui";
import { useEffect, useRef, useState } from "react";
import { checkTagAliasChange } from "../../../lib/client/media";
import { ClientApiError } from "../../../lib/client/http";
import { changeTagAliases, MAX_TAG_ALIASES } from "../../../lib/tag-aliases";
import type { TagEntry, TagPreferences } from "../../../lib/tracker-types";
import type { MediaLibraryProps } from "../library/library-props";

export function TagManagerModal({
  entries,
  activeTags,
  setActiveTags,
  close,
  setPreferences,
  aliases,
}: {
  entries: TagEntry[];
  activeTags: string[];
  setActiveTags: React.Dispatch<React.SetStateAction<string[]>>;
  close: () => void;
  setPreferences: React.Dispatch<React.SetStateAction<TagPreferences>>;
  aliases: MediaLibraryProps["aliasControls"];
}) {
  const [query, setQuery] = useState("");
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [editing, setEditing] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [mergeSource, setMergeSource] = useState<string | null>(null);
  const [preview, setPreview] = useState<{
    source: TagEntry;
    label: string;
    count: number;
    revision: string;
  } | null>(null);
  const [tagError, setTagError] = useState("");
  const [checking, setChecking] = useState(false);
  const { dialogRef, requestClose } = useDialogBehavior({ close, busy: checking });
  const tagRequest = useRef<AbortController | null>(null);
  useEffect(() => () => tagRequest.current?.abort(), []);
  const visibleEntries = entries.filter(
    (entry) =>
      !query.trim() ||
      `${entry.label} ${entry.rawTags.join(" ")}`.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const toggleList = (key: "pinned" | "hidden", entry: TagEntry) =>
    setPreferences((current) => {
      const currentValues = new Set(current[key]);
      const enabled = entry.rawTags.some((tag) => currentValues.has(tag));
      entry.rawTags.forEach((tag) => (enabled ? currentValues.delete(tag) : currentValues.add(tag)));
      const next = { ...current, [key]: Array.from(currentValues) };
      if (key === "hidden" && !enabled) next.pinned = next.pinned.filter((tag) => !entry.rawTags.includes(tag));
      return next;
    });
  async function runAliasRequest(run: (signal: AbortSignal, save: NonNullable<typeof aliases.save>) => Promise<void>) {
    if (!aliases.save || tagRequest.current) return;
    const controller = new AbortController();
    tagRequest.current = controller;
    setChecking(true);
    setTagError("");
    try {
      await run(controller.signal, aliases.save);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof ClientApiError && error.status === 409) setPreview(null);
      setTagError(error instanceof Error ? error.message : "无法核对标签，请重试");
    } finally {
      if (tagRequest.current === controller) tagRequest.current = null;
      if (!controller.signal.aborted) setChecking(false);
    }
  }
  function checkChange(source: TagEntry, label: string, revision?: string) {
    if (!label || source.label === label) return;
    return runAliasRequest(async (signal, save) => {
      const next = changeTagAliases(aliases.values, source.rawTags, label);
      if (Object.keys(next).length > MAX_TAG_ALIASES) throw new Error(`最多保存 ${MAX_TAG_ALIASES} 个标签别名，请先移除部分别名。`);
      const result = await checkTagAliasChange({ rawTags: source.rawTags, label, revision }, signal);
      if (signal.aborted) return;
      if (!revision) {
        setPreview({ source, label, ...result });
        return;
      }
      await save(next, signal);
      if (signal.aborted) return;
      setActiveTags((current) => [...new Set(current.map((tag) => (tag === source.label ? label : tag)))]);
      setPreview(null);
      setEditing(null);
      setDraftName("");
      setMergeSource(null);
    });
  }
  const mergeInto = (entry: TagEntry) => {
    if (!mergeSource || mergeSource === entry.label) {
      setMergeSource(mergeSource === entry.label ? null : entry.label);
      return;
    }
    const source = entries.find((candidate) => candidate.label === mergeSource);
    if (source) void checkChange(source, entry.label);
  };
  const toggleTag = (label: string) =>
    setActiveTags((current) =>
      current.includes(label) ? current.filter((tag) => tag !== label) : [...current, label],
    );
  return (
    <div
      className="overlay"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) requestClose();
      }}
    >
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="modal-card tag-manager-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="tag-manager-title"
      >
        <DialogHeading
          eyebrow="收藏库"
          title="全部标签"
          id="tag-manager-title"
          onClose={requestClose}
          closeLabel="关闭"
        />
        <div className="tag-manager-toolbar">
          <div className="tag-manager-search">
            <span>⌕</span>
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索标签或来源名称"
              aria-label="搜索标签"
            />
          </div>
          <div className="view-toggle" role="group" aria-label="标签显示方式">
            <button
              type="button"
              className={viewMode === "grid" ? "active" : ""}
              onClick={() => setViewMode("grid")}
              aria-label="标签墙显示"
              aria-pressed={viewMode === "grid"}
              title="标签墙显示"
            >
              ▦
            </button>
            <button
              type="button"
              className={viewMode === "list" ? "active" : ""}
              onClick={() => setViewMode("list")}
              aria-label="管理列表显示"
              aria-pressed={viewMode === "list"}
              title="管理列表显示"
            >
              ☷
            </button>
          </div>
        </div>
        <p className="manager-hint">重命名和合并只改显示名称，别名随账号同步和备份。置顶和隐藏仅保存在本机。</p>
        {aliases.invalidLocal ? (
          <p className="manager-hint" role="alert">本机别名格式有误或超过 {MAX_TAG_ALIASES} 个，原记录已保留，暂不能同步。</p>
        ) : !aliases.save ? (
          <p className="manager-hint">收藏和偏好核对完成后才能保存别名。</p>
        ) : aliases.localOnly && (
          <div className="tag-alias-preview">
            <span>本机有 {Object.keys(aliases.values).length} 个旧别名。保存后，其他设备也会显示这些名称。</span>
            <ActionButton disabled={checking || Boolean(preview)} onClick={() => void runAliasRequest((signal, save) => save(aliases.values, signal))}>
              保存到账号
            </ActionButton>
          </div>
        )}
        {mergeSource && !preview && (
          <div className="tag-merge-banner">
            已选择「{mergeSource}」作为合并来源，请选择目标标签。
            <button disabled={checking} onClick={() => setMergeSource(null)}>
              取消
            </button>
          </div>
        )}
        {tagError && (
          <p className="manager-hint" role="alert">
            {tagError}
          </p>
        )}
        {checking && (
          <p className="manager-hint" role="status">
            正在核对标签…
          </p>
        )}
        {preview && (
          <div className="tag-alias-preview">
            <span>
              「{preview.source.label}」→「{preview.label}」，影响 {preview.count} 条收藏。
              {aliases.localOnly && "确认时会一并保存本机的其他旧别名。"}
            </span>
            <ActionButton disabled={checking} onClick={() => setPreview(null)}>
              取消
            </ActionButton>
            <ActionButton
              variant="primary"
              disabled={checking || !aliases.save}
              onClick={() => void checkChange(preview.source, preview.label, preview.revision)}
            >
              确认更新
            </ActionButton>
          </div>
        )}
        {viewMode === "grid" ? (
          <div className="tag-manager-cloud">
            {visibleEntries.length ? (
              visibleEntries.map((entry) => (
                <button
                  type="button"
                  className={`tag-manager-cloud-item ${activeTags.includes(entry.label) ? "active" : ""} ${entry.pinned ? "pinned" : ""} ${entry.hidden ? "hidden" : ""}`}
                  key={entry.label}
                  title={`${entry.label} · ${entry.count} 个条目`}
                  onClick={() => toggleTag(entry.label)}
                  aria-pressed={activeTags.includes(entry.label)}
                >
                  <b>
                    {entry.pinned && <i aria-hidden="true">★</i>}#{entry.label}
                  </b>
                  <small>{entry.count}</small>
                  {entry.hidden && <em>隐藏</em>}
                </button>
              ))
            ) : (
              <p className="manager-empty">没有匹配的标签</p>
            )}
          </div>
        ) : (
          <div className="tag-manager-list">
            {visibleEntries.length ? (
              visibleEntries.map((entry) => (
                <div className={`tag-manager-row ${entry.hidden ? "hidden" : ""}`} key={entry.label}>
                  <div className="tag-manager-main">
                    <b>{entry.label}</b>
                    {entry.rawTags.length > 1 && <small>合并 {entry.rawTags.length} 个来源标签</small>}
                    <span>
                      {entry.count} 个条目{entry.hidden ? " · 已隐藏" : ""}
                    </span>
                  </div>
                  <fieldset className="tag-manager-actions" disabled={checking || Boolean(preview)}>
                    {editing === entry.label ? (
                      <>
                        <input
                          value={draftName}
                          maxLength={80}
                          onChange={(event) => setDraftName(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === "Enter") void checkChange(entry, draftName.trim());
                            if (event.key === "Escape") {
                              event.preventDefault();
                              setEditing(null);
                              dialogRef.current?.focus({ preventScroll: true });
                            }
                          }}
                          autoFocus
                          aria-label={`重命名${entry.label}`}
                        />
                        <button
                          type="button"
                          disabled={!aliases.save || !draftName.trim() || draftName.trim() === entry.label}
                          onClick={() => void checkChange(entry, draftName.trim())}
                        >
                          预览
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          className={entry.pinned ? "active" : ""}
                          onClick={() => toggleList("pinned", entry)}
                        >
                          {entry.pinned ? "已置顶" : "置顶"}
                        </button>
                        <button type="button" onClick={() => toggleList("hidden", entry)}>
                          {entry.hidden ? "显示" : "隐藏"}
                        </button>
                        <button
                          type="button"
                          disabled={!aliases.save}
                          onClick={() => {
                            setEditing(entry.label);
                            setDraftName(entry.label);
                          }}
                        >
                          重命名
                        </button>
                        <button type="button" disabled={!aliases.save} onClick={() => mergeInto(entry)}>
                          {mergeSource && mergeSource !== entry.label ? "合并到此处" : "合并"}
                        </button>
                      </>
                    )}
                  </fieldset>
                </div>
              ))
            ) : (
              <p className="manager-empty">没有匹配的标签</p>
            )}
          </div>
        )}
        <DialogActions>
          <ActionButton onClick={requestClose}>完成</ActionButton>
        </DialogActions>
      </section>
    </div>
  );
}
