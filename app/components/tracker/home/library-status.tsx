import { useEffect, useState } from "react";
import { CollectionSummary } from "../collection-summary";
import { formatBeijingTime } from "../../../lib/tracker-data";
import type { Modal } from "../../../lib/tracker-types";
import type { LibraryData } from "./use-library-data";
import type { LibraryFilters } from "./use-library-filters";
import type { MediaWrites } from "./use-media-writes";

type StatusProps = { library: LibraryData; media: MediaWrites; filters: LibraryFilters; modal: Modal };
export function LibraryNotices({ library, media, filters, modal }: StatusProps) {
  const {
    anime,
    devices,
    preferences,
    stateLoaded,
    devicesLoaded,
    mediaLoadError,
    deviceLoadError,
    cloudChanged,
    setCloudChanged,
  } = library;
  const { preferencesReady, preferencesError, preferencesSaving, retryPreferences } = preferences;
  const { mediaSaveStates, hasUnconfirmedChanges, retryMediaSave } = media;
  const {
    navigation: { activeView, setListQuery },
    numberSearch,
    searchingLibrary,
    devices: { visibleDevices },
    clearDeviceFilters,
  } = filters;
  return (
    <>
      {((activeView === "acg" && anime.length > 0 && !stateLoaded) ||
        (activeView === "devices" && devices.length > 0 && !devicesLoaded) ||
        (!preferencesReady && !preferencesError && (anime.length > 0 || devices.length > 0))) && (
        <section className="save-notices" role="status">
          正在核对云端数据，请稍后再编辑。
        </section>
      )}
      {cloudChanged && (
        <section className="save-notices">
          <div role="status">
            <span>请刷新以核对云端最新内容。</span>
            <button
              disabled={!!modal || preferencesSaving || hasUnconfirmedChanges}
              onClick={() => window.location.reload()}
            >
              刷新
            </button>
            <button onClick={() => setCloudChanged(false)}>稍后</button>
          </div>
        </section>
      )}
      {activeView === "devices" && !numberSearch && searchingLibrary && devicesLoaded && !deviceLoadError && (
        <div className="search-scope" role="status">
          <span>在当前藏品筛选中搜索 · {visibleDevices.length} 项</span>
          <button onClick={clearDeviceFilters}>扩大到全部藏品</button>
          <button onClick={() => setListQuery("")}>清除搜索</button>
        </div>
      )}
      {((!stateLoaded && !anime.length) ||
        (!devicesLoaded && !devices.length && activeView === "devices") ||
        mediaLoadError ||
        deviceLoadError) && (
        <section className="save-notices" aria-label="加载状态">
          {!stateLoaded && !anime.length && <p role="status">正在读取收藏…</p>}
          {!devicesLoaded && !devices.length && activeView === "devices" && <p role="status">正在读取藏品…</p>}
          {(mediaLoadError || deviceLoadError) && (
            <div role="alert">
              <span>{mediaLoadError || deviceLoadError}</span>
              <button onClick={() => window.location.reload()}>重新加载</button>
            </div>
          )}
        </section>
      )}
      {(preferencesError || preferencesSaving || Object.keys(mediaSaveStates).length > 0) && (
        <section className="save-notices" aria-label="保存状态">
          {preferencesError && (
            <div role="alert">
              <span>{preferencesError}</span>
              <button onClick={() => void retryPreferences()}>
                {preferencesReady ? "重试保存设置" : "重新读取设置"}
              </button>
            </div>
          )}
          {preferencesSaving && <p role="status">正在保存设置…</p>}
          {Object.entries(mediaSaveStates).map(([id, error]) => (
            <div key={id} role={error ? "alert" : "status"}>
              <span>{error || "正在保存收藏…"}</span>
              {error && <button onClick={() => retryMediaSave(Number(id))}>重试保存</button>}
            </div>
          ))}
          {Object.values(mediaSaveStates).some(Boolean) && (
            <button onClick={() => window.location.reload()}>刷新核对云端</button>
          )}
        </section>
      )}
    </>
  );
}

export function LibrarySummary({ filters }: Pick<StatusProps, "filters">) {
  const {
    navigation: { activeView, activeMedia },
    numberSearch,
    media: { statusCounts },
    activeMediaCounts,
    devices: { activeCount: activeDeviceCount, totalInvestment },
  } = filters;
  const [beijingTime, setBeijingTime] = useState("北京时间");

  useEffect(() => {
    const updateClock = () => setBeijingTime(formatBeijingTime());
    updateClock();
    const timer = window.setInterval(updateClock, 30_000);
    return () => window.clearInterval(timer);
  }, []);
  if (numberSearch || (activeView === "acg" && activeMedia === "visual")) return null;
  return (
    <CollectionSummary
      beijingTime={beijingTime}
      activeCollectionTotal={statusCounts.watching}
      activeMediaCounts={activeMediaCounts}
      activeDeviceCount={activeDeviceCount}
      totalInvestment={totalInvestment}
    />
  );
}
