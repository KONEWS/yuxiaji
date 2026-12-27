import { useMemo, useState } from "react";
import { archiveReview, issues, type Issue } from "../../lib/archive-review";
import type { Anime } from "../../lib/tracker-types";

function ReviewList({ items, open }: { items: Anime[]; open: (id: number) => void }) {
  const [issue, setIssue] = useState<Issue | null>(null);
  const [limit, setLimit] = useState(40);
  const [now] = useState(Date.now);
  const rows = useMemo(() => archiveReview(items, now).filter(row => row.flags.length), [items, now]);
  const selected = issue ? rows.filter(row => row.flags.includes(issue)) : rows;
  const download = () => {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([JSON.stringify(selected, null, 2)], { type: "application/json" }));
    link.download = "archive-review.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };
  return <>
    <p>按全部媒体已保存的归档记录统计，未连接网盘实测。各项可重叠，疑似重复仅供核对。</p>
    {issue === "疑似重复" && <p>音乐只提示文件校验值相同，或曲名、专辑相同且音轨一致的条目。共用来源页或封面不会触发提示。缺少音频校验值时跳过比对。</p>}
    <div className="review-filters">{issues.map(name => <button key={name} aria-pressed={issue === name}
      onClick={() => { setIssue(issue === name ? null : name); setLimit(40); }}>
      {name} · {rows.filter(row => row.flags.includes(name)).length}
    </button>)}</div>
    <div className="review-count"><b>{issue || "全部待整理"} · {selected.length}</b>
      <button disabled={!selected.length} onClick={download}>导出清单</button></div>
    <div className="review-rows">{selected.slice(0, limit).map(row =>
      <button key={row.id} onClick={() => open(row.id)}>
        <b>#{row.id}　{row.title}</b>
        <span>{row.flags.join(" · ")}{row.latest ? " · 最近验证 " + new Date(row.latest).toLocaleDateString("zh-CN") : ""}
          {row.count !== null && row.objects.length > 0 && " · 画廊 " + row.count + " 张 / 归档 " + row.objects.map(n => n ?? "未知").join("、")}
          {row.related.length > 0 && " · 关联 #" + row.related.join("、#")}</span>
      </button>)}</div>
    {selected.length > limit && <button onClick={() => setLimit(limit + 40)}>继续显示</button>}
  </>;
}

export function ArchiveReview(props: { items: Anime[]; open: (id: number) => void }) {
  const [expanded, setExpanded] = useState(false);
  return <details className="archive-review" onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>归档健康与待整理</summary>
    {expanded && <ReviewList {...props} />}
  </details>;
}
