"use client";

import { useEffect, useState } from "react";
import { cacheChanged, clearLibrarySnapshots, measureLibraryCache } from "../../lib/library-cache";
import { SettingsFrame, type SettingsNavigation } from "./settings-frame";
import { ActionButton } from "./ui";

const labels = { media: "媒体收藏", devices: "藏品", preferences: "偏好设置", airing: "放送计划" };
type Usage = Awaited<ReturnType<typeof measureLibraryCache>>;

function size(bytes: number) {
  if (bytes < 1024) return bytes + " B";
  return bytes < 1024 ** 2 ? (bytes / 1024).toFixed(1) + " KB" : (bytes / 1024 ** 2).toFixed(2) + " MB";
}

export default function CacheSettings(navigation: SettingsNavigation) {
  const [usage, setUsage] = useState<Usage>();
  const [status, setStatus] = useState<"idle" | "confirm" | "clearing" | "cleared" | "failed">("idle");
  const [unavailable, setUnavailable] = useState(false);
  const [retry, setRetry] = useState(0);
  const total = usage?.reduce((sum, row) => sum + row.bytes, 0) ?? 0;
  const busy = status === "clearing";

  useEffect(() => {
    let revision = 0;
    const refresh = async () => {
      const current = ++revision;
      try {
        const rows = await measureLibraryCache();
        if (revision !== current) return;
        setUsage(rows);
        setUnavailable(false);
        const empty = rows.every(row => !row.bytes);
        setStatus(previous => {
          if (empty && previous === "confirm") return "idle";
          if (!empty && previous === "cleared") return "idle";
          return previous;
        });
      } catch {
        if (revision === current) setUnavailable(true);
      }
    };
    void refresh();
    window.addEventListener(cacheChanged, refresh);
    window.addEventListener("focus", refresh);
    return () => {
      revision++;
      window.removeEventListener(cacheChanged, refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [retry]);

  async function clear() {
    setStatus("clearing");
    try {
      await clearLibrarySnapshots();
      setStatus("cleared");
    } catch {
      setStatus("failed");
    }
  }

  return <SettingsFrame {...navigation} page="cache" busy={busy}>
    <section className="cache-settings" aria-label="本地数据缓存">
      {unavailable ? <>
        <p role="alert">无法读取本地缓存，请检查浏览器是否允许本站存储数据。</p>
        <ActionButton onClick={() => { setUnavailable(false); setRetry(value => value + 1); }}>重试</ActionButton>
      </> : !usage ? <p role="status">正在统计缓存…</p> : <>
        <div className="cache-summary">
          <span>当前浏览器 · 估算占用</span>
          <strong>{size(total)}</strong>
          <div className="cache-bar" aria-hidden="true">
            {usage.map(row => <i key={row.key} data-section={row.key} style={{ flexGrow: row.bytes }} />)}
          </div>
          <dl>
            {usage.map(row => <div key={row.key} data-section={row.key}>
              <dt>{labels[row.key]}</dt><dd>{size(row.bytes)}</dd>
            </div>)}
          </dl>
        </div>
        <p>这里只统计首页数据，图片缓存由浏览器管理。清理后仍会保持登录，云端收藏和个人设置都会保留。</p>
        {status === "confirm" || busy ? <div className="cache-confirm">
          <b>清理本地缓存？</b>
          <p>当前页面可以继续使用，下次打开时会重新下载数据。</p>
          <div className="cache-actions">
            <ActionButton disabled={busy} onClick={() => setStatus("idle")}>保留缓存</ActionButton>
            <ActionButton variant="danger" disabled={busy} onClick={clear}>{busy ? "正在清理…" : "确认清理"}</ActionButton>
          </div>
        </div> : <>
          {status === "failed" && <p role="alert">清理失败，请重试。</p>}
          {total > 0 ? <ActionButton onClick={() => setStatus("confirm")}>清理缓存</ActionButton>
            : <p role="status">{status === "cleared" ? "缓存已清理，下次打开时会重新下载数据。" : "暂无本地缓存。"}</p>}
        </>}
      </>}
    </section>
  </SettingsFrame>;
}
