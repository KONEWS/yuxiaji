"use client";

import { useEffect, useState } from "react";
import { ActionButton, DialogHeading } from "./tracker/ui";
import { useDialogBehavior } from "./tracker/use-dialog-behavior";

type Grant = { id: string; clientName: string; createdAt: string; scopes: string[]; status: "completed" | "pending" };
type Connections = { csrf: string; grants: Grant[] };
const path = "/connect/chatgpt/manage";
const scopeLabels: Record<string, string> = { "content:read": "读取", "content:write": "编辑", "content:delete": "删除", offline_access: "持续访问" };

export function McpManagementDialog({ close }: { close: () => void }) {
  const [list, setList] = useState<Connections | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [revoking, setRevoking] = useState(false);
  const [copyStatus, setCopyStatus] = useState("");
  const { dialogRef, requestClose } = useDialogBehavior({ close, busy: revoking });
  const endpoint = new URL("/mcp", window.location.origin).href;

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      const res = await fetch(path, { headers: { accept: "application/json" }, cache: "no-store", signal: controller.signal });
      if (res.status === 401) { window.location.replace("/login"); return; }
      if (!res.ok) throw new Error();
      const data: Connections = await res.json();
      if (!controller.signal.aborted) setList(data);
    }
    load().catch(() => { if (!controller.signal.aborted) setError("暂时无法读取授权列表。"); });
    return () => controller.abort();
  }, [attempt]);

  async function revoke(grant: Grant) {
    if (!list || !window.confirm(`撤销「${grant.clientName}」的授权？该客户端将立即失去访问权限。`)) return;
    setRevoking(true);
    try {
      const res = await fetch(path, { method: "POST", headers: { accept: "application/json" },
        body: new URLSearchParams({ csrf_token: list.csrf, grant_id: grant.id, action: "revoke" }) });
      if (res.status === 401) { window.location.replace("/login"); return; }
      if (!res.ok) throw new Error();
      setList({ ...list, grants: list.grants.filter(item => item.id !== grant.id) });
    } catch { setError("未能确认撤销结果，请重新读取授权列表。"); }
    finally { setRevoking(false); }
  }

  async function copy(value: string, label: string) {
    try { await navigator.clipboard.writeText(value); setCopyStatus(`${label}已复制`); }
    catch { setCopyStatus("请选中文字后手动复制。"); }
  }

  return <div className="overlay mcp-dialog-overlay" onPointerDown={event => { if (event.target === event.currentTarget) requestClose(); }}>
    <section ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="mcp-title" className="modal-card mcp-dialog">
      <DialogHeading title="MCP 连接器" id="mcp-title" onClose={requestClose} disabled={revoking} closeLabel="关闭 MCP 连接器" />
      <div className="mcp-dialog-body">
        <h3>客户端接入</h3>
        <p>添加远程服务器，传输方式选 Streamable HTTP，授权方式选 OAuth 自动注册。</p>
        <div className="mcp-copy-row"><code>{endpoint}</code><ActionButton onClick={() => copy(endpoint, "地址")}>复制地址</ActionButton></div>
        <details><summary>Claude Code 接入命令</summary><p>运行命令后，在 Claude Code 中输入 /mcp 完成登录。</p>
          <div className="mcp-copy-row"><code>claude mcp add --transport http yuexiaji {endpoint}</code><ActionButton onClick={() => copy(`claude mcp add --transport http yuexiaji ${endpoint}`, "命令")}>复制命令</ActionButton></div>
        </details>
        {copyStatus && <p role="status">{copyStatus}</p>}
        <h3>客户端授权</h3>
        {error ? <div role="alert">{error} <ActionButton onClick={() => { setError(""); setList(null); setAttempt(i => i + 1); }}>重新读取</ActionButton></div>
          : !list ? <p role="status">正在读取授权…</p> : !list.grants.length ? <p>暂无客户端授权。</p>
          : <ul>{list.grants.map(grant => <li key={grant.id}><div><strong>{grant.clientName}</strong><p>{grant.scopes.map(scope => scopeLabels[scope] || scope).join(" · ")}</p><small>{grant.status === "pending" ? "尚未换取令牌" : "已完成授权"} · {new Date(grant.createdAt).toLocaleString("zh-CN")}</small></div>
            <ActionButton variant="danger" disabled={revoking} onClick={() => revoke(grant)}>撤销授权</ActionButton></li>)}</ul>}
      </div>
    </section>
  </div>;
}
