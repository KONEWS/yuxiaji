import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { planOrganization, saveOrganization, type BatchAccess, type Organization } from "../../lib/organize-media";
import { archiveReview } from "../../lib/archive-review";
import { statusLabels } from "../../lib/tracker-data";
import type { Anime } from "../../lib/tracker-types";
import type { GalleryEditor } from "./gallery-viewer";

export function CollectionStats({ items, name }: { items: Anime[]; name: string }) {
  const [now] = useState(Date.now);
  const rows = useMemo(() => archiveReview(items.filter(item => item.collection === name), now), [items, name, now]);
  return (
    <p className="collection-stats">
      <strong>{name}</strong>{" "}
      <span>共 {rows.length} 项</span>{" "}
      <span>有验证记录 {rows.filter(row => row.latest).length} 项</span>{" "}
      <span>缺来源 {rows.filter(row => row.flags.includes("缺来源")).length} 项</span>
    </p>
  );
}

export function OrganizeMedia({ selected, collections, editor, batch, selection }: {
  batch: BatchAccess; selection: Set<number>;
  selected: Anime[]; collections: string[]; editor: Pick<GalleryEditor, "save" | "pending">;
}) {
  const [change, setChange] = useState<Organization>({ field: "tags", value: "" });
  const [result, setResult] = useState("");
  const [busy, setBusy] = useState(false);
  const running = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => running.current?.abort(), [selection]);
  const { updates, skipped } = planOrganization(selected, change);
  const values = change.field === "collection" ? collections.map(name => [name, name]) : Object.entries(statusLabels);
  const run = async () => {
    if (!updates.length || batch.busy) return;
    const target = change.field === "status" ? statusLabels[change.value] : change.value;
    if (!window.confirm(`确认将“${target}”应用于 ${updates.length} 项收藏？遇到保存冲突时停止。`)) return;
    const release = batch.begin();
    if (!release) return;
    const controller = new AbortController();
    running.current = controller;
    setBusy(true);
    setResult("");
    let done = 0;
    try {
      await saveOrganization(updates, controller.signal, async (next, original) => {
        if (editor.pending(original.id)) throw new Error("请先核对未确认的保存");
        await editor.save(next, original);
      }, () => { done++; });
      setResult(`已保存 ${done} 项。` + (controller.signal.aborted ? "已停止后续整理。" : ""));
    } catch {
      setResult(`已保存 ${done} 项，第 ${done + 1} 项未确认，已停止。请核对最新记录。`);
    } finally { running.current = null; release(); setBusy(false); }
  };
  return <fieldset disabled={batch.busy} className="organize-media">
    <legend>批量整理 · 已选 {selected.length} 项</legend>
    <select aria-label="整理方式" value={change.field} onChange={event => {
      setChange({ field: event.target.value as Organization["field"], value: "" }); setResult("");
    }}>
      <option value="tags">追加标签</option><option value="collection" disabled={!collections.length}>加入合集</option>
      <option value="status">修改状态</option>
    </select>
    {change.field === "tags" ? <input aria-label="待追加标签" placeholder="多个标签用逗号分隔" value={change.value}
      onChange={event => { setChange({ ...change, value: event.target.value }); setResult(""); }} /> :
      <select aria-label="整理目标" value={change.value} onChange={event => { setChange({ ...change, value: event.target.value }); setResult(""); }}>
        <option value="">选择目标</option>{values.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>}
    <button className="quiet-button" disabled={!updates.length} onClick={run}>{busy ? "保存中…" : "应用到 " + updates.length + " 项"}</button>
    <small>{change.field === "tags" ? "保留已有标签，超出上限时跳过整项" : change.field === "collection" ? "只加入尚无合集的条目" : "独立媒体不改状态"}
      {change.value && skipped > 0 ? " · 跳过 " + skipped + " 项" : ""}</small>
    {result && <span role="status">{result}</span>}
  </fieldset>;
}
