"use client";

import { useDialogBehavior } from "./use-dialog-behavior";
import { DialogHeading } from "./ui";

import { useEffect, useState } from "react";
import type { HealthReport, ConnectionItem, MediaType, SyncTarget } from "../../lib/tracker-types";

function SyncMenu({ close, syncing, open }: { close: () => void; syncing: SyncTarget | null; open: (target: SyncTarget) => void }) {
  return <div className="sync-menu"><div className="popover-head"><b>同步收藏</b><button onClick={close}>×</button></div>
    <button disabled={Boolean(syncing)} onClick={() => open("bangumi_pull")}><i className="cyan">↓</i><span><b>从 Bangumi 导入</b><small>导入新收藏，更新已有条目的状态与进度</small></span><em>→</em></button>
    <button disabled={Boolean(syncing)} onClick={() => open("bangumi_push")}><i className="purple">↑</i><span><b>同步到 Bangumi</b><small>选择范围后写回来源条目的状态与进度</small></span><em>→</em></button>
    <button disabled={Boolean(syncing)} onClick={() => open("bangumi")}><i className="dual">番</i><span><b>刷新条目资料</b><small>选择范围后更新标题、评分与封面</small></span><em>→</em></button>
  </div>;
}

function SyncModal({ target, close, run, syncing, bangumiSyncTypes, toggleBangumiType }: { target: SyncTarget; close: () => void; run: (target: SyncTarget) => void; syncing: SyncTarget | null; bangumiSyncTypes: MediaType[]; toggleBangumiType: (type: MediaType) => void }) {
  const { dialogRef, requestClose } = useDialogBehavior({ close, busy: Boolean(syncing) });
  const syncOptions: Array<[MediaType, string]> = [["anime", "动画"], ["game", "游戏"], ["light_novel", "书籍"], ["manga", "漫画"], ["music", "音乐"]];
  const labels: Record<SyncTarget, { eyebrow: string; description: string; action: string; busy: string; hint: string }> = {
    bangumi_pull: { eyebrow: "从 Bangumi 导入", description: "选择要导入的收藏类型。已有条目只同步状态和进度，保留本地评分、备注、标签和系列。", action: "开始导入收藏", busy: "正在导入收藏", hint: "拉取新收藏及已有条目的状态与进度" },
    bangumi_push: { eyebrow: "同步到 Bangumi", description: "选择需要写回 Bangumi 的来源类型。只处理来源为 Bangumi 的条目，不会删除月下集数据。", action: "开始写入 Bangumi", busy: "正在写入 Bangumi", hint: "写回状态、评分、标签、备注与进度" },
    bangumi: { eyebrow: "刷新条目资料", description: "选择需要从 Bangumi 公共目录刷新的媒体类型；字段更新遵循来源同步设置。", action: "立即刷新已选目录", busy: "正在刷新已选目录", hint: "按来源同步设置更新标题、评分与封面" },
  };
  const copy = labels[target];
  const active = syncing === target;
  const selectedCount = syncOptions.filter(([type]) => bangumiSyncTypes.includes(type)).length;
  return <div className="overlay settings-secondary-overlay" onPointerDown={(event) => { if (event.target === event.currentTarget) requestClose(); }}><section ref={dialogRef} tabIndex={-1} className="modal-card settings-secondary-modal sync-dialog-modal" role="dialog" aria-modal="true" aria-labelledby="sync-dialog-title"><DialogHeading eyebrow={copy.eyebrow} title="Bangumi 同步范围" id="sync-dialog-title" onClose={requestClose} disabled={Boolean(syncing)} closeLabel="关闭同步窗口" /><p className="settings-secondary-description">{copy.description}</p><div className="sync-scope-heading"><b>同步范围</b><span>已选择 {selectedCount} 类</span></div><div className="sync-type-options">{syncOptions.map(([type, label]) => <button key={type} disabled={Boolean(syncing)} className={bangumiSyncTypes.includes(type) ? "active" : ""} onClick={() => toggleBangumiType(type)} aria-pressed={bangumiSyncTypes.includes(type)}><i>{bangumiSyncTypes.includes(type) ? "✓" : ""}</i>{label}</button>)}</div><button className="account-row sync-dialog-action" disabled={Boolean(syncing) || selectedCount === 0} onClick={() => run(target)}><i>{target === "bangumi_pull" ? "↓" : target === "bangumi_push" ? "↑" : "番"}</i><span><b>{active ? copy.busy : copy.action}</b><small>{copy.hint}</small></span><em>{active ? "同步中" : `${selectedCount} 类 →`}</em></button></section></div>;
}

function ConnectivityModal({ close }: { close: () => void }) {
  const { dialogRef, requestClose } = useDialogBehavior({ close });
  const [report, setReport] = useState<HealthReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [requestVersion, setRequestVersion] = useState(0);
  useEffect(() => {
    let active = true;
    fetch("/api/health", { cache: "no-store" })
      .then(async (response) => { if (!response.ok) throw new Error("health check failed"); return await response.json() as HealthReport; })
      .then((payload) => { if (active) setReport(payload); })
      .catch(() => { if (active) setReport({ checkedAt: new Date().toISOString(), services: [] }); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [requestVersion]);

  const icons: Record<string, string> = {
    database: "库",
    bangumi: "番",
    vndb: "VN",
    anilist: "播",
    mangadex: "漫",
    google_books: "书",
    open_library: "书",
    ndl: "本",
    animeschedule: "时",
  };
  const rows: ConnectionItem[] = (report?.services || []).map((service) => ({
    icon: icons[service.id] || "源", name: service.name, description: service.description,
    status: service.status || (service.ok ? "正常" : "异常"), latency: service.latency ? `${service.latency} ms` : "—", tone: service.status === "未配置" ? "gray" : service.ok ? "cyan" : "purple",
  }));
  const healthy = report?.services.filter((service) => service.ok).length || 0;
  const total = report?.services.length || 5;
  const lastChecked = report ? new Date(report.checkedAt).toLocaleTimeString("zh-CN", { hour12: false }) : "—";
  const retry = () => { setLoading(true); setRequestVersion((version) => version + 1); };

  return <div className="overlay" onPointerDown={(event) => { if (event.target === event.currentTarget) requestClose(); }}><section ref={dialogRef} tabIndex={-1} className="modal-card connectivity-modal" role="dialog" aria-modal="true" aria-labelledby="connectivity-title"><DialogHeading eyebrow="真实检测" title="连通性检查" id="connectivity-title" onClose={requestClose} /><div className="connect-summary"><div><b>{loading ? "检测中" : `${healthy} / ${total}`}</b><span>{loading ? "正在连接服务" : healthy === total ? "核心服务正常" : "部分来源异常或未配置"}</span></div><small>最近检测 · {lastChecked}</small><button disabled={loading} onClick={retry}>{loading ? "检测中…" : "重新检测"}</button></div><div className="connection-group"><h3>应用与放送数据源</h3>{loading && !rows.length ? <div className="connection-loading">正在检查数据库、Bangumi、VNDB、AniList 与 AnimeSchedule…</div> : rows.length ? rows.map((item) => <ConnectionRow key={item.name} item={item} />) : <div className="connection-loading error">检测请求失败，请稍后重试。</div>}</div></section></div>;
}

function ConnectionRow({ item }: { item: ConnectionItem }) { return <div className={`connection-row ${item.tone}`}><i>{item.icon}</i><span><b>{item.name}</b><small>{item.description}</small></span><em><b>{item.status}</b><small>{item.latency}</small></em></div>; }

export { SyncMenu, SyncModal, ConnectivityModal };
