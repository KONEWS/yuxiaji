"use client";

import { useDialogBehavior } from "../use-dialog-behavior";

import { ActionButton, DialogActions, DialogHeading } from "../ui";
import { useRef, useState } from "react";
import type { SubtypeLabels, SubtypeMedia } from "../../../lib/constants";

export function SubtypeModal({
  media,
  labels,
  close,
  save,
}: {
  media: SubtypeMedia;
  labels: SubtypeLabels;
  close: () => void;
  save: (labels: SubtypeLabels) => void;
}) {
  const isGallery = media === "visual";
  const name = isGallery ? "画廊" : "视频";
  const category = isGallery ? "子类型" : "子分类";
  const titleId = media + "-subtype-title";
  const [draft, setDraft] = useState(labels);
  const [newName, setNewName] = useState("");
  const dragIndex = useRef<number | null>(null);
  const { dialogRef, requestClose } = useDialogBehavior({
    close, dirty: Boolean(newName.trim()) || JSON.stringify(labels) !== JSON.stringify(draft),
  });
  const ids = Object.keys(draft);
  const move = (targetIndex: number) => {
    const from = dragIndex.current;
    dragIndex.current = null;
    if (from === null || from === targetIndex) return;
    setDraft((current) => {
      const order = Object.keys(current);
      const [moved] = order.splice(from, 1);
      if (moved) order.splice(targetIndex, 0, moved);
      return Object.fromEntries(order.map((id) => [id, current[id]]));
    });
  };
  const add = () => {
    const label = newName.trim().slice(0, 30);
    if (!label) return;
    const id = `custom_${Date.now().toString(36)}`;
    setDraft((current) => ({ ...current, [id]: label }));
    setNewName("");
  };
  const remove = (id: string) => {
    if (id === "other" || ids.length <= 1) return;
    setDraft((current) => {
      const next = { ...current };
      delete next[id];
      return next;
    });
  };
  return (
    <div
      className="overlay"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) requestClose();
      }}
    >
      <section ref={dialogRef} tabIndex={-1} className="modal-card subcategory-modal" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <DialogHeading eyebrow={name} title={"管理" + name + category} id={titleId} onClose={requestClose} />
        <p className="manager-hint">
          拖动排序、修改名称或删除{isGallery ? "子类型" : "视频子分类"}；“其他”作为默认兜底分类保留。
        </p>
        <div className="subcategory-sort-list">
          {ids.map((id, index) => (
            <div
              key={id}
              className="visual-subtype-editor"
              draggable
              onDragStart={() => {
                dragIndex.current = index;
              }}
              onDragEnd={() => {
                dragIndex.current = null;
              }}
              onDragOver={(event) => event.preventDefault()}
              onDrop={() => move(index)}
            >
              <span aria-hidden="true">☰</span>
              <input
                value={draft[id]}
                onChange={(event) => setDraft((current) => ({ ...current, [id]: event.target.value }))}
                maxLength={30}
                aria-label={draft[id] + "名称"}
              />
              <small>拖动排序</small>
              <ActionButton
                className="manager-delete-button"
                onClick={() => remove(id)}
                disabled={id === "other"}
                aria-label={"删除" + draft[id]}
                title={id === "other" ? "默认分类不可删除" : "删除" + category}
              >
                ×
              </ActionButton>
            </div>
          ))}
        </div>
        <div className="subcategory-add">
          <input
            value={newName}
            onChange={(event) => setNewName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") add();
            }}
            placeholder={"新" + category + "名称"}
          />
          <button type="button" onClick={add}>
            ＋ 添加
          </button>
        </div>
        <DialogActions>
          <ActionButton onClick={requestClose}>取消</ActionButton>
          <ActionButton variant="primary" onClick={() => save(draft)}>
            保存修改
          </ActionButton>
        </DialogActions>
      </section>
    </div>
  );
}

export function CollectionModal({
  name,
  setName,
  close,
  submit,
}: {
  name: string;
  setName: (value: string) => void;
  close: () => void;
  submit: () => void;
}) {
  const { dialogRef, requestClose } = useDialogBehavior({ close });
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
        className="modal-card collection-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="collection-title"
      >
        <DialogHeading
          eyebrow="自由整理收藏"
          title="新建合集"
          id="collection-title"
          onClose={requestClose}
          closeLabel="关闭"
        />
        <label>
          合集名称
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") submit();
            }}
            placeholder="例如：雨天想看的作品"
          />
        </label>
        <p>合集可以混合动画、游戏、书与音乐，之后可在收藏库里单独筛选。</p>
        <DialogActions>
          <ActionButton onClick={requestClose}>取消</ActionButton>
          <ActionButton variant="primary" onClick={submit}>
            创建合集
          </ActionButton>
        </DialogActions>
      </section>
    </div>
  );
}

export function CollectionManagerModal({
  collections,
  close,
  save,
}: {
  collections: string[];
  close: () => void;
  save: (collections: string[]) => void;
}) {
  const [draft, setDraft] = useState(() => [...collections]);
  const { dialogRef, requestClose } = useDialogBehavior({ close, dirty: JSON.stringify(collections) !== JSON.stringify(draft) });
  const dragIndex = useRef<number | null>(null);
  const move = (targetIndex: number) => {
    const from = dragIndex.current;
    dragIndex.current = null;
    if (from === null || from === targetIndex) return;
    setDraft((current) => {
      const next = [...current];
      const [moved] = next.splice(from, 1);
      if (moved) next.splice(targetIndex, 0, moved);
      return next;
    });
  };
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
        className="modal-card subcategory-modal collection-manager-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="collection-manager-title"
      >
        <DialogHeading
          eyebrow="收藏库"
          title="管理合集"
          id="collection-manager-title"
          onClose={requestClose}
          closeLabel="关闭"
        />
        <p className="manager-hint">拖动调整合集顺序，使用删除按钮移除合集。合集中的作品会回到全部媒体。</p>
        <div className="subcategory-sort-list collection-sort-list">
          {draft.length ? (
            draft.map((name, index) => (
              <div
                key={name}
                draggable
                onDragStart={() => {
                  dragIndex.current = index;
                }}
                onDragEnd={() => {
                  dragIndex.current = null;
                }}
                onDragOver={(event) => event.preventDefault()}
                onDrop={() => move(index)}
              >
                <span aria-hidden="true">☰</span>
                <b>{name}</b>
                <small>拖动排序</small>
                <ActionButton
                  type="button"
                  className="manager-delete-button"
                  onClick={() => setDraft((current) => current.filter((item) => item !== name))}
                  aria-label={`删除合集${name}`}
                  title="删除合集"
                >
                  ×
                </ActionButton>
              </div>
            ))
          ) : (
            <p className="manager-empty">还没有自定义合集</p>
          )}
        </div>
        <DialogActions>
          <ActionButton onClick={requestClose}>取消</ActionButton>
          <ActionButton variant="primary" onClick={() => save(draft)}>
            保存修改
          </ActionButton>
        </DialogActions>
      </section>
    </div>
  );
}
