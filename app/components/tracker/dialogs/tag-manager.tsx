"use client";

import { useDialogBehavior } from "../use-dialog-behavior";

import { ActionButton, DialogActions, DialogHeading } from "../ui";
import { useEffect, useRef, useState } from "react";
import { checkTagAliasChange } from "../../../lib/client/media";
import { ClientApiError } from "../../../lib/client/http";
import type { TagEntry, TagPreferences } from "../../../lib/tracker-types";

export function TagManagerModal({
  entries,
  activeTags,
  setActiveTags,
  close,
  setPreferences,
}: {
  entries: TagEntry[];
  activeTags: string[];
  setActiveTags: React.Dispatch<React.SetStateAction<string[]>>;
  close: () => void;
  setPreferences: React.Dispatch<React.SetStateAction<TagPreferences>>;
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
  async function checkChange(source: TagEntry, label: string, revision?: string) {
    if (!label || source.label === label || tagRequest.current) return;
    const controller = new AbortController();
    tagRequest.current = controller;
    setChecking(true);
    setTagError("");
    try {
      const result = await checkTagAliasChange({ rawTags: source.rawTags, label, revision }, controller.signal);
      if (controller.signal.aborted) return;
      if (!revision) {
        setPreview({ source, label, ...result });
        return;
      }
      applyAlias(source, label);
      setPreview(null);
      setEditing(null);
      setDraftName("");
      setMergeSource(null);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof ClientApiError && error.status === 409) setPreview(null);
      setTagError(error instanceof Error ? error.message : "无法核对标签，请重试");
    } finally {
      if (tagRequest.current === controller) tagRequest.current = null;
      if (!controller.signal.aborted) setChecking(false);
    }
  }
  const applyAlias = (entry: TagEntry, label: string) => {
    setPreferences((current) => {
      const aliases = { ...current.aliases };
      entry.rawTags.forEach((tag) => {
        if (tag === label) delete aliases[tag];
        else aliases[tag] = label;
      });
      return { ...current, aliases };
    });
    setActiveTags((current) => [...new Set(current.map((tag) => (tag === entry.label ? label : tag)))]);
  };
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
        <p className="manager-hint">重命名和合并会更新此浏览器的标签显示。置顶和隐藏会自动保存。</p>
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
            正在核对收藏…
          </p>
        )}
        {preview && (
          <div className="tag-alias-preview">
            <span>
              「{preview.source.label}」→「{preview.label}」，影响 {preview.count} 条收藏。
            </span>
            <ActionButton disabled={checking} onClick={() => setPreview(null)}>
              取消
            </ActionButton>
            <ActionButton
              variant="primary"
              disabled={checking}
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
                          disabled={!draftName.trim() || draftName.trim() === entry.label}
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
                          onClick={() => {
                            setEditing(entry.label);
                            setDraftName(entry.label);
                          }}
                        >
                          重命名
                        </button>
                        <button type="button" onClick={() => mergeInto(entry)}>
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
