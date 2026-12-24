import { useEffect, useRef, useState } from "react";
import { backupFailure, requestBackup } from "../../lib/backup-client";
import { ActionButton } from "../tracker/ui";
import type { useBackupPanel } from "./use-backup-panel";

const kinds = { media: "收藏", device: "藏品", storage: "存储关联", tags: "移除标签", invalid: "异常" };
type Entry = {
  id: number; target: number | null; kind: keyof typeof kinds; title: string; time: number;
  expires: number; agent: string; tags?: string[]; note?: string; count?: number;
  links?: number; images?: number; score?: number; collection?: string; parentId?: number;
};

function stamp(at: number) {
  return new Date(at).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function Preview({ item }: { item: Entry }) {
  const details = [
    item.parentId && "所属收藏 #" + item.parentId,
    item.kind === "tags" && `${item.count} 条收藏`,
    item.collection, item.score != null && `评分 ${item.score}`,
    item.images ? item.images + " 张图片" : "", item.links ? item.links + " 条存储关联" : "",
    item.tags?.join(" · "),
  ].filter(Boolean);
  return (
    <span>
      <strong>{kinds[item.kind]} {item.target && "#" + item.target} · {item.title}</strong>
      <small>{stamp(item.time)} 由{item.agent === "browser" ? "网页" : item.agent}删除 · {stamp(item.expires)} 到期</small>
      {!!details.length && <small>{details.join(" · ")}</small>}
      {item.note && <span>{item.note}</span>}
    </span>
  );
}

export function RecentDeletions({ busy, restoreDeletions, message, isError }: ReturnType<typeof useBackupPanel>["recent"]) {
  const [items, setItems] = useState<Entry[]>([]);
  const [selected, setSelected] = useState<number[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  async function load(before?: number) {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setLoading(true);
    setError("");
    setSubmitted(false);
    setSelected([]);
    try {
      const data = await requestBackup("/api/deletions" + (before ? "?before=" + before : ""),
        { signal: controller.signal, cache: "no-store" });
      controller.signal.throwIfAborted();
      if (!Array.isArray(data.items)) throw new Error("无法读取删除记录，请刷新重试。");
      setItems(data.items);
      setNext(typeof data.before === "number" ? data.before : null);
    } catch (reason) {
      if (!controller.signal.aborted) setError(backupFailure(reason).message);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  const ids = items.filter(item => item.kind !== "invalid").map(item => item.id);
  return (
    <details className="backup-details recent-deletions" onToggle={e => {
      if (e.currentTarget.open && !busy) void load();
    }}>
      <summary><span>最近删除</span><small>保留 30 天</small></summary>
      <div className="backup-details-body">
        <p>核对后勾选需要恢复的记录。恢复会保留原编号和关联，出现冲突时整组取消。恢复成功后页面将刷新。</p>
        {error && <p role="alert">{error}</p>}
        {loading ? <p role="status">正在读取删除记录…</p> : !error && (items.length ? (
          <div className="deleted-list">
            {items.map(item => (
              <label key={item.id}>
                <input type="checkbox" disabled={busy || item.kind === "invalid"} checked={selected.includes(item.id)}
                  onChange={event => setSelected(event.target.checked ? [...selected, item.id] : selected.filter(id => id !== item.id))} />
                <Preview item={item} />
              </label>
            ))}
          </div>
        ) : <p>暂无可恢复的删除记录。</p>)}
        <div className="backup-actions">
          <ActionButton disabled={busy || loading} onClick={() => void load()}>刷新列表</ActionButton>
          {next && <ActionButton disabled={busy || loading} onClick={() => void load(next)}>更早记录</ActionButton>}
          {!error && ids.length > 0 && (
            <>
              <ActionButton disabled={busy || loading} onClick={() => setSelected(selected.length === ids.length ? [] : ids)}>
                {selected.length === ids.length ? "取消全选" : "全选本页"}
              </ActionButton>
              <ActionButton variant="primary" disabled={busy || loading || !selected.length}
                onClick={() => { setSubmitted(true); void restoreDeletions(selected); }}>
                恢复选中{selected.length ? `（${selected.length}）` : ""}
              </ActionButton>
            </>
          )}
        </div>
        {submitted && isError && <p role="alert">{message}</p>}
      </div>
    </details>
  );
}
