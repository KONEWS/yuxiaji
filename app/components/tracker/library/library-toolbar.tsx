"use client";

import { CollectionSummary, OrganizeMedia } from "../organize-media";
import { ArchiveReview } from "../archive-review";
import { useEffect, useMemo, useState } from "react";
import { mediaMeta, primaryStatusMeta, secondaryStatusMeta } from "../../../lib/tracker-data";
import { isCollectionMediaType } from "../../../lib/constants";
import type { MediaTab, MediaType, Status } from "../../../lib/tracker-types";
import { RoundedSelect } from "../common";
import type { MediaLibraryProps } from "./library-props";
import type { useMediaSelection } from "./use-media-selection";
import { MusicFilters, type useMusicGroups } from "./music-filters";

type ToolbarProps = {
  library: MediaLibraryProps;
  selection: ReturnType<typeof useMediaSelection>;
  music: ReturnType<typeof useMusicGroups>;
  pageTotal: number;
  activeMediaLabel: string;
  selectMedia: (media: MediaType | "all") => void;
  showAllMedia: () => void;
  openTagManager: () => void;
};

export function LibraryToolbar({
  library: props,
  selection,
  music,
  pageTotal,
  activeMediaLabel,
  selectMedia,
  showAllMedia,
  openTagManager,
}: ToolbarProps) {
  const {
    selectionMode,
    selectedIds,
    selectionScope,
    selectedVisibleIds,
    allVisibleSelected,
    toggleSelectionMode,
    toggleSelectAll,
    deleteSelected,
  } = selection;
  const [canDragMedia, setCanDragMedia] = useState(true);

  const [filtersOpen, setFiltersOpen] = useState(false);
  const isGallery = props.activeMedia === "visual";

  const filterCount = props.activeTags.length + Number(props.activeCollection !== "all");

  useEffect(() => {
    const mediaQuery = window.matchMedia("(min-width: 681px)");
    const update = () => setCanDragMedia(mediaQuery.matches);
    update();
    mediaQuery.addEventListener?.("change", update);
    return () => mediaQuery.removeEventListener?.("change", update);
  }, []);
  const orderedMediaMeta = useMemo(
    () =>
      props.mediaOrder
        .map((id) => mediaMeta.find(([candidate]) => candidate === id))
        .filter((entry): entry is [MediaTab, string, string] => Boolean(entry)),
    [props.mediaOrder],
  );
  const { tagCounts } = props;
  const shownTagCounts = useMemo(() => {
    const available = tagCounts.filter((entry) => !entry.hidden);
    const pinned = available.filter((entry) => entry.pinned);
    const common = available.filter((entry) => !entry.pinned);
    return [...pinned, ...common].slice(0, 15);
  }, [tagCounts]);

  const toggleTag = (label: string) =>
    props.setActiveTags((current) =>
      current.includes(label) ? current.filter((tag) => tag !== label) : [...current, label],
    );
  const selectStatus = (status: Status | "all") => {
    const nextStatus = status !== "all" && props.activeStatus === status ? "all" : status;
    if (props.activeMedia !== "all" && !isCollectionMediaType(props.activeMedia)) props.setActiveMedia("all");
    if (nextStatus !== "all") props.setIncludeStandaloneMedia(false);
    props.setActiveStatus(nextStatus);
  };
  if (props.numberSearch) return null;
  return (
    <>
      {props.ready && <ArchiveReview items={props.anime} open={props.onDetails} />}
      {props.searching && (
        <div className="search-scope" role="status">
          <span>
            在{activeMediaLabel}当前筛选中搜索 · {props.visibleAnime.length} 项
          </span>
          <div className="search-groups" aria-label="全媒体搜索分组">
            <span>全媒体匹配</span>
            {[...props.searchGroups].map(([type, count]) => (
              <button
                key={type}
                onClick={() => {
                  showAllMedia();
                  props.setActiveMedia(type);
                  props.setVisualSubtype("all");
                  props.setVideoSubtype("all");
                  props.setMusicAlbum("all");
                  props.setMusicArtist("all");
                  props.setMusicLyricist("all");
                  props.setAnimeSongsOnly(false);
                }}
              >
                {mediaMeta.find(([id]) => id === type)?.[1]} · {count}
              </button>
            ))}
            {!props.searchGroups.size && <span>无结果</span>}
          </div>
          <button onClick={showAllMedia}>扩大到全部媒体</button>
          <button onClick={props.clearSearch}>清除搜索</button>
        </div>
      )}
      <div className={isGallery && filtersOpen ? "library-nav-row filters-open" : "library-nav-row"}>
        <nav className="status-tabs unified-library-tabs" aria-label="收藏状态与独立媒体">
          {primaryStatusMeta.map(([id, label]) => (
            <button
              key={id}
              className={
                props.activeStatus === id &&
                (props.activeMedia === "all" || isCollectionMediaType(props.activeMedia))
                  ? "active"
                  : ""
              }
              onClick={() => selectStatus(id)}
              aria-pressed={
                props.activeStatus === id &&
                (props.activeMedia === "all" || isCollectionMediaType(props.activeMedia))
              }
            >
              {label}
              <span>{props.statusCounts[id]}</span>
            </button>
          ))}
          <i className="library-mode-divider" aria-hidden="true" />
          {orderedMediaMeta
            .filter(([id]) => ["music", "visual", "video"].includes(id))
            .map(([id, label, icon]) => (
              <button
                key={id}
                className={`media-mode-button ${props.activeMedia === id ? "active" : ""}`}
                onClick={() => selectMedia(id as MediaType)}
                title={label}
              >
                <i>{icon}</i>
                {label}
              </button>
            ))}
        </nav>
        <div className="status-actions">
          <button
            className={
              props.activeMedia === "all" && props.activeStatus === "all" && props.includeStandaloneMedia
                ? "all-status active"
                : "all-status"
            }
            onClick={showAllMedia}
            title="含音乐、画廊和视频"
          >
            全媒体 <span>{props.statusCounts.all}</span>
          </button>
          <RoundedSelect
            className="status-more"
            value={
              (props.activeMedia === "all" || isCollectionMediaType(props.activeMedia)) &&
              secondaryStatusMeta.some(([id]) => id === props.activeStatus)
                ? props.activeStatus
                : "more"
            }
            onChange={(value) => {
              if (value !== "more") selectStatus(value as Status);
            }}
            options={[
              { value: "more", label: "更多" },
              ...secondaryStatusMeta.map(([id, label]) => ({
                value: id,
                label: `${label} ${props.statusCounts[id]}`,
              })),
            ]}
            ariaLabel="更多状态"
          />
        </div>
      </div>
      {isGallery && (
        <div className="gallery-toolbar">
          <RoundedSelect
            value={props.visualSubtype}
            onChange={props.setVisualSubtype}
            options={[
              { value: "all", label: "全部类型" },
              ...Object.entries(props.visualSubtypeLabels).map(([id, label]) => ({ value: id, label })),
            ]}
            ariaLabel="按画廊子类型筛选"
          />
          <button
            type="button"
            className="quiet-button"
            aria-expanded={filtersOpen}
            onClick={() => setFiltersOpen(!filtersOpen)}
          >
            {filtersOpen ? "收起" : "筛选与排序"}
            {filterCount > 0 ? ` · ${filterCount}` : ""}
          </button>
          <button
            type="button"
            className="quiet-button"
            aria-pressed={selectionMode}
            onClick={toggleSelectionMode}
          >
            {selectionMode ? "取消选择" : "批量选择"}
          </button>
        </div>
      )}
      {isGallery && selectionMode && (
        <div className="gallery-batch">
          <span>选择任一图片会选中整件作品，删除时会移除组内全部图片</span>
          <button type="button" className="batch-select-trigger" onClick={toggleSelectAll} disabled={!pageTotal}>
            {allVisibleSelected ? "取消全选" : "全选筛选结果"}
          </button>
          <button
            type="button"
            className="batch-delete-button"
            onClick={() => void deleteSelected()}
            disabled={props.batch.busy || !selectedVisibleIds.length}
          >
            删除已选作品 {selectedVisibleIds.length}
          </button>
        </div>
      )}
      {props.ready && props.activeCollection !== "all" && (
        <CollectionSummary items={props.anime} name={props.activeCollection} />
      )}
      {props.ready && selectionMode && (
        <OrganizeMedia
          key={selectionScope}
          batch={props.batch}
          selection={selectedIds}
          selected={props.visibleAnime.filter((item) => selectedIds.has(item.id))}
          collections={props.collections}
          editor={props.galleryEditor}
        />
      )}
      {(!isGallery || filtersOpen) && (
        <>
          <div className="collection-controls">
            <div className="media-tabs" aria-label="媒体分类">
              {orderedMediaMeta
                .filter(([id]) => id === "all" || isCollectionMediaType(id))
                .map(([id, label, icon], index) => (
                  <button
                    key={id}
                    draggable={canDragMedia && id !== "all"}
                    onDragStart={() => {
                      if (canDragMedia && id !== "all") props.mediaDragIndex.current = index;
                    }}
                    onDragEnd={() => {
                      props.mediaDragIndex.current = null;
                    }}
                    onDragOver={(event) => {
                      if (canDragMedia && id !== "all") event.preventDefault();
                    }}
                    onDrop={() => {
                      if (canDragMedia && id !== "all") props.moveMediaTab(index);
                    }}
                    title={id === "all" ? "全部收藏（不含音乐、画廊和视频）" : canDragMedia ? "拖动排序" : label}
                    className={
                      props.activeMedia === id && (id !== "all" || !props.includeStandaloneMedia) ? "active" : ""
                    }
                    onClick={() => selectMedia(id as MediaType | "all")}
                  >
                    <i>{icon}</i>
                    {id === "all" ? "综合收藏" : label}
                  </button>
                ))}
            </div>
            <div className="library-tools">
              <button className="new-collection" onClick={props.openCollection}>
                ＋ 新建合集
              </button>
              <button
                className="collection-menu-button"
                onClick={props.openCollectionManager}
                aria-label="管理合集"
                title="管理合集"
              >
                ☰
              </button>
            </div>
          </div>
          {props.collections.length > 0 && (
            <nav className="collection-chips collection-row" aria-label="合集">
              {props.collections.map((name) => (
                <button
                  key={name}
                  className={props.activeCollection === name ? "active" : ""}
                  onClick={() => props.selectCollection(name)}
                >
                  {name}
                </button>
              ))}
            </nav>
          )}
          <section className="tag-library" aria-label="标签">
            <div className="tag-library-title">
              <i>◇</i>
              <h3>标签</h3>
              <span>
                {tagCounts.length} 个{props.activeTags.length ? ` · 已选 ${props.activeTags.length}` : ""}
              </span>
              <button className="tag-manage-trigger" onClick={openTagManager}>
                管理
              </button>
            </div>
            <div className="tag-library-chips">
              <button
                className={props.activeTags.length === 0 ? "active" : ""}
                onClick={() => props.setActiveTags([])}
                aria-pressed={props.activeTags.length === 0}
              >
                全部
              </button>
              {shownTagCounts.map(({ label, count, pinned }) => (
                <button
                  key={label}
                  className={props.activeTags.includes(label) ? "active" : ""}
                  onClick={() => toggleTag(label)}
                  aria-pressed={props.activeTags.includes(label)}
                >
                  {pinned && <b>★</b>}#{label} <span>({count})</span>
                </button>
              ))}
            </div>
          </section>
          <div className="sort-filter-bar">
            {!isGallery && (
              <div>
                <RoundedSelect
                  value={props.ratingScope}
                  onChange={props.setRatingScope}
                  options={[
                    { value: "personal", label: "个人评分" },
                    { value: "global", label: "Bangumi 评分" },
                    { value: "all", label: "两者较高" },
                  ]}
                  ariaLabel="评分类型"
                />
                <RoundedSelect
                  value={props.scoreFloor}
                  onChange={props.setScoreFloor}
                  options={[
                    { value: 0, label: "不限分数" },
                    { value: 6, label: "6 分以上" },
                    { value: 7, label: "7 分以上" },
                    { value: 8, label: "8 分以上" },
                    { value: 9, label: "9 分以上" },
                  ]}
                  ariaLabel="最低评分"
                />
                {props.activeStatus === "all" &&
                  (props.activeMedia === "all" || isCollectionMediaType(props.activeMedia)) && (
                    <label className={props.hideDropped ? "active" : ""}>
                      <input
                        type="checkbox"
                        checked={props.hideDropped}
                        onChange={(event) => props.setHideDropped(event.target.checked)}
                      />
                      隐藏抛弃
                    </label>
                  )}
              </div>
            )}
            <div className="sort-filter-actions">
              {isGallery ? (
                <button
                  type="button"
                  className="inline-manage-button"
                  onClick={() => props.openSubtypeManager("visual")}
                >
                  管理子类型
                </button>
              ) : (
                <>
                  {selectionMode && (
                    <>
                      <button
                        type="button"
                        className="batch-select-trigger"
                        onClick={toggleSelectAll}
                        disabled={!props.visibleAnime.length}
                      >
                        {allVisibleSelected ? "取消全选" : "全选筛选结果"}
                      </button>
                      <button
                        type="button"
                        className="batch-delete-button"
                        onClick={() => void deleteSelected()}
                        disabled={props.batch.busy || !selectedVisibleIds.length}
                      >
                        删除已选{selectedVisibleIds.length ? ` ${selectedVisibleIds.length}` : ""}
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className={`batch-select-trigger ${selectionMode ? "active" : ""}`}
                    onClick={toggleSelectionMode}
                    aria-pressed={selectionMode}
                  >
                    {selectionMode ? "取消选择" : "批量选择"}
                  </button>
                </>
              )}
              <RoundedSelect
                className="sort-select"
                closeOnScroll={!isGallery}
                value={props.sortMode}
                onChange={props.setSortMode}
                options={props.sortOptions}
                ariaLabel="排序方式"
              />
            </div>
          </div>
        </>
      )}
      <MusicFilters library={props} music={music} />
      {props.activeMedia === "video" && (
        <div className="music-filter-bar">
          <RoundedSelect
            value={props.videoSubtype}
            onChange={props.setVideoSubtype}
            options={[
              { value: "all", label: "全部" },
              ...Object.entries(props.videoSubtypeLabels).map(([id, label]) => ({ value: id, label })),
            ]}
            ariaLabel="按视频子分类筛选"
          />
          <button type="button" className="inline-manage-button" onClick={() => props.openSubtypeManager("video")}>
            管理子类型
          </button>
        </div>
      )}
    </>
  );
}
