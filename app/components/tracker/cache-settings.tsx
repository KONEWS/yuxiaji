"use client";

import { useEffect, useState } from "react";
import { distantPrefetchEnabled, distantPrefetchKey } from "../../lib/gallery-previews";
import { measureGalleryCache } from "../../lib/gallery-cache";
import { cacheChanged, galleryChanged, clearLibrarySnapshots, measureLibraryCache, type ClearTarget } from "../../lib/library-cache";
import { SettingsFrame, type SettingsNavigation } from "./settings-frame";
import { ActionButton } from "./ui";

const labels = { media: "媒体收藏", devices: "藏品", preferences: "偏好设置", airing: "放送计划", previews: "画廊预览图", displays: "画廊大图" };
const targets = { ...labels, images: "全部画廊图片", data: "首页数据", all: "全部本地缓存" };
type Usage = Awaited<ReturnType<typeof measureLibraryCache>>;

function size(bytes: number) {
  if (bytes < 1024) return bytes + " B";
  return bytes < 1024 ** 2 ? (bytes / 1024).toFixed(1) + " KB" : (bytes / 1024 ** 2).toFixed(2) + " MB";
}

export default function CacheSettings(navigation: SettingsNavigation) {
  const [prefetch, setPrefetch] = useState(distantPrefetchEnabled);
  const [prefetchError, setPrefetchError] = useState(false);
  const [usage, setUsage] = useState<Usage>();
  const [images, setImages] = useState<Awaited<ReturnType<typeof measureGalleryCache>>>();
  const [target, setTarget] = useState<ClearTarget>("all");
  const [status, setStatus] = useState<"idle" | "confirm" | "clearing" | "cleared" | "failed">("idle");
  const [unavailable, setUnavailable] = useState(false);
  const [retry, setRetry] = useState(0);
  const dataSize = usage?.reduce((sum, row) => sum + row.bytes, 0) ?? 0;
  const imageSize = images?.reduce((sum, row) => sum + row.bytes, 0) ?? 0;
  const total = dataSize + imageSize;
  const busy = status === "clearing";

  useEffect(() => {
    let revision = 0;
    let timer: number | undefined;
    let readingData = false;
    const refresh = async (imagesOnly = false) => {
      const current = ++revision;
      if (!imagesOnly) readingData = true;
      try {
        const [rows, pictures] = await Promise.all([imagesOnly ? undefined : measureLibraryCache(), measureGalleryCache()]);
        if (revision !== current) return;
        if (rows) setUsage(rows);
        setImages(pictures);
        setUnavailable(false);
      } catch {
        if (revision === current) setUnavailable(true);
      } finally {
        if (current === revision) readingData = false;
      }
    };
    const update = () => {
      clearTimeout(timer);
      timer = undefined;
      void refresh();
    };
    const updateImages = () => {
      timer ??= window.setTimeout(() => {
        timer = undefined;
        if (readingData) updateImages();
        else void refresh(true);
      }, 500);
    };
    update();
    window.addEventListener(cacheChanged, update);
    window.addEventListener(galleryChanged, updateImages);
    window.addEventListener("focus", update);
    return () => {
      revision++;
      clearTimeout(timer);
      window.removeEventListener(cacheChanged, update);
      window.removeEventListener(galleryChanged, updateImages);
      window.removeEventListener("focus", update);
    };
  }, [retry]);

  function confirm(key: ClearTarget) {
    setTarget(key);
    setStatus("confirm");
  }

  async function clear() {
    setStatus("clearing");
    try {
      await clearLibrarySnapshots(target);
      setStatus("cleared");
    } catch {
      setStatus("failed");
    }
  }

  return <SettingsFrame {...navigation} page="cache" busy={busy}>
    <section className="cache-settings" aria-label="本地数据缓存">
      <label className="cache-prefetch"><input type="checkbox" aria-describedby="cache-prefetch-hint" checked={prefetch} onChange={event => {
        const enabled = event.currentTarget.checked;
        try {
          localStorage.setItem(distantPrefetchKey, enabled ? "1" : "0");
          setPrefetch(enabled);
          setPrefetchError(false);
        } catch { setPrefetchError(true); }
      }} />后台预取全部画廊预览图</label>
      <p id="cache-prefetch-hint" className="cache-prefetch-hint">默认只预取邻近页面。开启后下次进入画廊生效，省流量模式下仍会暂停。</p>
      {prefetchError && <p role="alert">无法保存预取设置，请检查浏览器存储权限。</p>}
      {unavailable ? <>
        <p role="alert">无法读取本地缓存，请检查浏览器是否允许本站存储数据。</p>
        <ActionButton onClick={() => { setUnavailable(false); setRetry(value => value + 1); }}>重试</ActionButton>
      </> : !usage || !images ? <p role="status">正在统计缓存…</p> : <>
        <div className="cache-summary">
          <span>当前浏览器 · 估算占用</span>
          <strong>{size(total)}</strong>
          <div className="cache-bar" aria-hidden="true">
            {[...usage, ...images].map(row => <i key={row.key} data-section={row.key} style={{ flexGrow: row.bytes }} />)}
          </div>
          <dl>
            {usage.map(row => <div key={row.key} data-section={row.key}>
              <dt>{labels[row.key]}</dt><dd>{size(row.bytes)}</dd>
            </div>)}
            {images.map(row => <div key={row.key} data-section={row.key}>
              <dt>{labels[row.key]}<small>{row.count} 张</small></dt>
              <dd>{size(row.bytes)}
                <ActionButton aria-label={`清理${labels[row.key]}`} disabled={!row.count || busy || status === "confirm"}
                  onClick={() => confirm(row.key)}>清理</ActionButton>
              </dd>
            </div>)}
          </dl>
        </div>
        <p>统计本站管理的缓存，不含外链图片和浏览器旧缓存。清理不会退出登录，也不会删除云端图片、收藏或个人设置。</p>
        {status === "confirm" || busy ? <div className="cache-confirm">
          <b>{target === "all" ? "清理全部本地缓存？" : `清理${targets[target]}的本地副本？`}</b>
          <p>当前页面可以继续使用，之后会按需重新下载。</p>
          <div className="cache-actions">
            <ActionButton autoFocus disabled={busy} onClick={() => setStatus("idle")}>保留缓存</ActionButton>
            <ActionButton variant="danger" disabled={busy} onClick={clear}>{busy ? "正在清理…" : "确认清理"}</ActionButton>
          </div>
        </div> : <>
          {status === "failed" && <p role="alert">清理失败，请重试。</p>}
          {status === "cleared" && <p role="status">{target === "all" ? "全部本地缓存已清理。" : `${targets[target]}的本地副本已清理。`}</p>}
          {total > 0 ? <div className="cache-actions">
            <ActionButton disabled={!dataSize} onClick={() => confirm("data")}>清理首页数据</ActionButton>
            <ActionButton variant="danger" onClick={() => confirm("all")}>全部清理</ActionButton>
          </div> : status !== "cleared" && <p role="status">暂无本地缓存。</p>}
        </>}
      </>}
    </section>
  </SettingsFrame>;
}
