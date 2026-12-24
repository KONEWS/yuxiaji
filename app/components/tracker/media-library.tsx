"use client";

import { useEffect, useMemo, useState } from "react";
import { useEventCallback } from "./use-event-callback";
import { mediaMeta } from "../../lib/tracker-data";
import { isCollectionMediaType, normalizeMediaType } from "../../lib/constants";
import type { Anime, MediaType } from "../../lib/tracker-types";
import { NumberSearchHeading } from "./common";
import { musicShelfPage } from "../../lib/music-shelves";
import { galleryCollection, galleryPageStarts } from "../../lib/gallery-layout";
import { COLLECTION_PAGE_SIZE } from "../../lib/collection-page";
import { canPrefetchGallery, prepareWall } from "../../lib/gallery-previews";
import { LazyPanel, loadPanel } from "./lazy-panel";
import { CollectionPager, useCollectionPage } from "./collection-pager";
import { TagManagerModal } from "./lazy-dialogs";
import type { MediaLibraryProps } from "./library/library-props";
import { useMediaSelection } from "./library/use-media-selection";
import { useMusicGroups } from "./library/music-filters";
import { LibraryToolbar } from "./library/library-toolbar";
import { AnimeCard } from "./library/anime-card";
import { MusicCard, MusicListRow, MusicShelves } from "./library/music-cards";
import { WeeklyCalendar } from "./library/weekly-calendar";

const GalleryGrid = loadPanel(async () => ({ default: (await import("./gallery-grid")).GalleryGrid }));

function cardSubtype(item: Anime, props: MediaLibraryProps) {
  if (item.mediaType === "visual")
    return item.visualSubtype ? props.visualSubtypeLabels[item.visualSubtype] : "视觉收藏";
  if (item.mediaType === "video")
    return item.videoSubtype ? props.videoSubtypeLabels[item.videoSubtype] : "视频收藏";
}

export function MediaLibrary(props: MediaLibraryProps) {
  const onAdjust = useEventCallback(props.onAdjust);
  const onRate = useEventCallback(props.onRate);
  const onDetails = useEventCallback(props.onDetails);
  const openCalendar = useEventCallback(props.openCalendar);
  const toggleCalendarTracking = useEventCallback(props.toggleCalendarTracking);
  const selection = useMediaSelection(props);
  const { selectionMode, selectedIds, toggleSelection } = selection;
  const music = useMusicGroups(props);
  const { musicShelf, musicGroupMode, groups, musicStats } = music;
  const [tagManagerOpen, setTagManagerOpen] = useState(false);

  const isGallery = props.activeMedia === "visual";
  useEffect(() => {
    if (isGallery || !props.anime.length || !canPrefetchGallery()) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const newest = props.anime.filter((item) => item.mediaType === "visual").sort((a, b) => b.id - a.id);
      if (!newest.length) return;
      GalleryGrid.preload();
      const { wall } = galleryCollection(newest.slice(0, COLLECTION_PAGE_SIZE * 2 + 1), props.titleMode);
      void prepareWall(wall.slice(0, galleryPageStarts(wall)[2]), controller.signal, "near");
    }, 200);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [isGallery, props.anime, props.titleMode]);
  const gallery = useMemo(
    () => (isGallery ? galleryCollection(props.visibleAnime, props.titleMode) : null),
    [isGallery, props.visibleAnime, props.titleMode],
  );

  const {
    items: pageItems,
    anchor: pageAnchor,
    range: pageRange,
    total: pageTotal,
    go: goPage,
  } = useCollectionPage(
    props.visibleAnime,
    props.pageSignature + (musicShelf ? musicGroupMode : ""),
    undefined,
    props.ready && !props.numberSearch && !isGallery && "media",
  );

  const { tagCounts } = props;

  const selectMedia = (media: MediaType | "all") => {
    const nextMedia = media !== "all" && props.activeMedia === media ? "all" : media;
    props.setActiveMedia(nextMedia);
    if (nextMedia === "visual") window.scrollTo({ top: 0, behavior: "instant" });
    if (nextMedia === "all") props.setIncludeStandaloneMedia(false);
    if (nextMedia !== "all" && !isCollectionMediaType(nextMedia)) props.setActiveStatus("all");
  };
  const showAllMedia = () => {
    props.setActiveMedia("all");
    props.setActiveStatus("all");
    props.setIncludeStandaloneMedia(true);
    props.setActiveCollection("all");
    props.setActiveTags([]);
    props.setScoreFloor(0);
    props.setHideDropped(false);
  };

  const activeMediaLabel =
    props.activeMedia === "all"
      ? "收藏库"
      : `${mediaMeta.find(([id]) => id === props.activeMedia)?.[1] || "媒体"}收藏`;
  const mediaScopeLabel =
    props.activeMedia === "all"
      ? `${props.collections.length} 个合集`
      : isCollectionMediaType(props.activeMedia)
        ? "媒体分类"
        : "独立媒体资产";
  const layout = props.activeMedia === "music" ? props.musicLayout : props.acgLayout;
  const setLayout = props.activeMedia === "music" ? props.setMusicLayout : props.setAcgLayout;
  const musicList = props.activeMedia === "music" && layout === "list";
  const emptyState =
    props.ready &&
    !props.numberSearch &&
    !pageTotal &&
    (props.searching ? (
      <div className="empty-state">
        <b>当前范围内没有匹配的收藏</b>
        <button onClick={props.clearSearch}>清除搜索</button>
        <button onClick={showAllMedia}>扩大到全部媒体</button>
      </div>
    ) : (
      <div className="empty-state">
        <b>这里暂时没有收藏</b>
        <p>可以调整筛选条件，或者添加一个新条目。</p>
        <button onClick={props.openAdd}>添加收藏</button>
      </div>
    ));
  return (
    <>
      <section
        className={`content-grid ${props.activeMedia === "music" ? "music-library" : isGallery ? "gallery-library" : ""}${props.numberSearch ? " number-results" : ""}`}
      >
        <div className="library-panel">
          <div className="section-title">
            {props.numberSearch ? (
              <NumberSearchHeading
                search={props.numberSearch}
                count={pageTotal}
                label={gallery ? "画廊" : activeMediaLabel}
              />
            ) : (
              <div>
                <h2>{gallery ? "画廊" : activeMediaLabel}</h2>
                <p>
                  {gallery
                    ? `${props.visibleAnime.length} 件作品 · ${gallery.photos.length} 张图片`
                    : musicStats
                      ? `${props.visibleAnime.length} 首音乐 · ${musicStats.albums.length} 张专辑 · ${musicStats.artists.length} 位歌手`
                      : `${props.visibleAnime.length} 个条目 · ${mediaScopeLabel}`}
                </p>
              </div>
            )}
            {!gallery && (!props.numberSearch || pageTotal > 0) && (
              <div className="section-title-actions">
                <div className="view-toggle" role="group" aria-label="收藏库显示方式">
                  <button
                    type="button"
                    className={layout === "grid" ? "active" : ""}
                    onClick={() => setLayout("grid")}
                    aria-label="网格显示"
                    aria-pressed={layout === "grid"}
                    title="网格显示"
                  >
                    ▦
                  </button>
                  <button
                    type="button"
                    className={layout === "list" ? "active" : ""}
                    onClick={() => setLayout("list")}
                    aria-label="列表显示"
                    aria-pressed={layout === "list"}
                  >
                    ☷
                  </button>
                </div>
                {!props.numberSearch && (
                  <button className="mobile-add" onClick={props.openAdd}>
                    ＋
                  </button>
                )}
              </div>
            )}
          </div>
          <LibraryToolbar
            library={props}
            selection={selection}
            music={music}
            pageTotal={pageTotal}
            activeMediaLabel={activeMediaLabel}
            selectMedia={selectMedia}
            showAllMedia={showAllMedia}
            openTagManager={() => setTagManagerOpen(true)}
          />
          {gallery ? (
            <LazyPanel
              close={props.numberSearch?.clear ?? (() => selectMedia("all"))}
              fallback={<p role="status">正在打开画廊…</p>}
              errorFallback={<p role="alert">画廊加载失败，请刷新页面重试。</p>}
            >
              {emptyState}
              <GalleryGrid
                pageSignature={props.pageSignature}
                ready={props.ready && !props.numberSearch}
                editor={props.galleryEditor}
                entries={gallery.wall}
                photos={gallery.photos}
                labels={props.visualSubtypeLabels}
                onDetails={onDetails}
                selectionMode={selectionMode}
                selectedIds={selectedIds}
                onSelect={toggleSelection}
              />
            </LazyPanel>
          ) : (
            <>
              <div ref={pageAnchor} tabIndex={-1} className="collection-page-anchor" />
              <CollectionPager range={pageRange} total={pageTotal} go={goPage} />
              {musicShelf &&
                (emptyState || (
                  <MusicShelves
                    groups={musicShelfPage(groups, pageRange)}
                    titleMode={props.titleMode}
                    onDetails={onDetails}
                    onRate={onRate}
                    selectionMode={selectionMode}
                    selectedIds={selectedIds}
                    onSelect={toggleSelection}
                  />
                ))}
              {!musicShelf && (
                <div
                  className={`anime-grid ${layout === "list" ? "anime-grid-list" : ""} ${musicList ? "music-track-list" : props.activeMedia === "music" ? "music-record-grid" : ""}`}
                >
                  {layout === "list" &&
                    (!props.numberSearch || pageTotal > 0) &&
                    (musicList ? (
                      <div className="music-list-header">
                        <span>歌曲</span>
                        <span>专辑</span>
                        <span>评分</span>
                        <span>时长</span>
                        <span>操作</span>
                      </div>
                    ) : (
                      <div className="anime-list-header">
                        <span>分类</span>
                        <span>作品名</span>
                        <span>评分</span>
                        <span>进度</span>
                        <span>操作</span>
                      </div>
                    ))}
                  {pageItems.map((item) =>
                    musicList ? (
                      <MusicListRow
                        key={item.id}
                        item={item}
                        titleMode={props.titleMode}
                        onDetails={onDetails}
                        selectionMode={selectionMode}
                        selected={selectionMode && selectedIds.has(item.id)}
                        onSelect={toggleSelection}
                      />
                    ) : normalizeMediaType(item.mediaType) === "music" && layout === "grid" ? (
                      <MusicCard
                        key={item.id}
                        item={item}
                        titleMode={props.titleMode}
                        onDetails={onDetails}
                        onRate={onRate}
                        selectionMode={selectionMode}
                        selected={selectionMode && selectedIds.has(item.id)}
                        onSelect={toggleSelection}
                      />
                    ) : (
                      <AnimeCard
                        key={item.id}
                        item={item}
                        layout={layout}
                        onAdjust={onAdjust}
                        onDetails={onDetails}
                        onRate={onRate}
                        titleMode={props.titleMode}
                        subtypeLabel={cardSubtype(item, props)}
                        airing={(item.mediaType || "anime") === "anime" && item.subjectId ? props.airingBySubjectId?.get(item.subjectId) : undefined}
                        selectionMode={selectionMode}
                        selected={selectionMode && selectedIds.has(item.id)}
                        onSelect={toggleSelection}
                      />
                    ),
                  )}
                  {emptyState}
                </div>
              )}
              <CollectionPager range={pageRange} total={pageTotal} go={goPage} />
            </>
          )}
        </div>
        {!props.numberSearch && !gallery && props.activeMedia !== "music" && (
          <WeeklyCalendar
            open={openCalendar}
            toggle={toggleCalendarTracking}
            titleMode={props.titleMode}
            airingSchedules={props.airingSchedules}
            anime={props.anime}
          />
        )}
      </section>
      {tagManagerOpen && (
        <LazyPanel close={() => setTagManagerOpen(false)}>
          <TagManagerModal
            entries={tagCounts}
            activeTags={props.activeTags}
            setActiveTags={props.setActiveTags}
            close={() => setTagManagerOpen(false)}
            setPreferences={props.setTagPreferences}
            aliases={{ ...props.aliasControls, save: props.ready ? props.aliasControls.save : undefined }}
          />
        </LazyPanel>
      )}
    </>
  );
}
