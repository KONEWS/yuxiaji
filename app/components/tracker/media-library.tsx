"use client";

import type { BatchAccess } from "../../lib/organize-media";
import { CollectionSummary, OrganizeMedia } from "./organize-media";
import { ArchiveReview } from "./archive-review";
import { lazy, useCallback, useEffect, useMemo, useState } from "react";
import { highResCoverUrl } from "../../lib/client-api";
import { mediaMeta, mediaSettings, statusLabels, primaryStatusMeta, secondaryStatusMeta } from "../../lib/tracker-data";
import { isCollectionMediaType, normalizeMediaType, type TagPreferences, type SubtypeLabels, type SubtypeMedia } from "../../lib/constants";
import { formatAiringCountdown, formatWeekday, week } from "../../lib/anime-airing-time";
import { calendarEntries } from "../../lib/calendar-tracking";
import { mediaImageUrl, normalizeMediaImages, type AiringSchedule, type Anime, type CalendarDay, type CalendarEntry, type LayoutMode, type MediaTab, type MediaType, type SortMode, type Status, type TagEntry, type WeekDay } from "../../lib/tracker-types";
import { CalendarPoster, CollectionNumber, CoverImage, NumberSearchHeading, Rating, RoundedSelect, type NumberSearch } from "./common";
import { groupMusicBy, musicShelfPage, type MusicGroupMode } from "../../lib/music-shelves";
import { galleryCollection, galleryPageStarts } from "../../lib/gallery-layout";
import { COLLECTION_PAGE_SIZE } from "../../lib/collection-page";
import { canPrefetchGallery, prepareWall } from "../../lib/gallery-previews";
import type { GalleryEditor } from "./gallery-viewer";
import { LazyPanel } from "./lazy-panel";
import { CollectionPager, useCollectionPage } from "./collection-pager";
import { TagManagerModal } from "./lazy-dialogs";

const LazyGalleryGrid = lazy(() => import("./gallery-grid").then(module => ({ default: module.GalleryGrid })));

function MusicCard({ item, titleMode, onDetails, onRate, selectionMode, selected, onSelect }: { item: Anime; titleMode: string; onDetails: (id: number) => void; onRate: (id: number, score: number) => void; selectionMode: boolean; selected: boolean; onSelect: (id: number) => void }) {
  const title = titleMode === "jp" && item.jp ? item.jp : item.title;
  const cover = item.image || item.thumbnail || "";
  return <article className={`music-record ${selected ? "batch-selected" : ""}`}>
    <div className="music-record-art">
      <button type="button" className="music-record-cover" onClick={() => onDetails(item.id)} aria-label={`查看${title}详情`}>
        <CoverImage key={cover} className="music-record-image" src={cover} alt={`${title}封面`} placeholder="♫" framing={item.metadata || {}} />
        <span className="music-record-open" aria-hidden="true">查看唱片 ↗</span>
      </button>
      <CollectionNumber id={item.id} onCover />
      {selectionMode && <label className="batch-checkbox poster-checkbox" aria-label={`选择${item.title}`}><input type="checkbox" checked={selected} onChange={() => onSelect(item.id)} /></label>}
      {item.animeSong && <span className="music-record-badge">动漫歌曲</span>}
    </div>
    <div className="music-record-info">
      <h3><button type="button" onClick={() => onDetails(item.id)} title={title}>{title}</button></h3>
      <p className="music-record-artist" title={item.musicArtist || "歌手未记录"}>{item.musicArtist || "歌手未记录"}</p>
      <p className="music-record-album" title={item.musicAlbum || "单曲"}>{item.musicAlbum || "单曲"}{item.metadata?.duration && <span> · {item.metadata.duration}</span>}</p>
      {item.note && <p className="music-record-note" title={item.note}>{item.note}</p>}
      <Rating score={item.score} onRate={(score) => onRate(item.id, score)} />
    </div>
  </article>;
}

function MusicListRow({ item, titleMode, onDetails, selectionMode, selected, onSelect }: { item: Anime; titleMode: string; onDetails: (id: number) => void; selectionMode: boolean; selected: boolean; onSelect: (id: number) => void }) {
  const displayTitle = titleMode === "jp" && item.jp ? item.jp : item.title;
  const cover = item.image || item.thumbnail || "";
  const artist = item.musicArtist || "歌手未记录";
  const album = item.musicAlbum || "单曲";
  const credits = [item.lyricist ? `作词 ${item.lyricist}` : "", item.composer ? `作曲 ${item.composer}` : ""].filter(Boolean).join(" · ");
  return <article className={`music-list-row ${selected ? "batch-selected" : ""}`}>
    <div className="music-list-song">
      {selectionMode && <label className="batch-checkbox" aria-label={`选择${item.title}`}><input type="checkbox" checked={selected} onChange={() => onSelect(item.id)} /></label>}
      <button type="button" className="music-list-cover" onClick={() => onDetails(item.id)} aria-label={`查看${displayTitle}详情`}>
        <CoverImage key={cover} className="music-list-cover-image" src={cover} alt={`${item.title}封面`} placeholder={item.title.slice(0, 2)} framing={item.metadata || {}} />
      </button>
      <div className="music-list-info">
        <CollectionNumber id={item.id} />
        <button type="button" className="music-list-title" onClick={() => onDetails(item.id)} title={displayTitle}>{displayTitle}</button>
        <div className="music-list-artist"><span title={artist}>{artist}</span>{item.animeSong && <em>动漫歌曲</em>}</div>
        {credits && <div className="music-list-credits" title={credits}>{credits}</div>}
        <span className="music-list-mobile-album" title={album}>{album}</span>
      </div>
    </div>
    <span className="music-list-album" title={album}>{album}</span>
    <span className="music-list-score" aria-label={`个人评分${item.score ? `${item.score.toFixed(1)}分` : "未评"}`}>{item.score ? item.score.toFixed(1) : "—"}</span>
    <span className="music-list-duration" title={item.metadata?.duration || "时长未记录"}>{item.metadata?.duration || "—"}</span>
    <button type="button" className="music-list-detail" onClick={() => onDetails(item.id)} aria-label={`查看${displayTitle}详情`}>详情</button>
  </article>;
}

const MUSIC_GROUP_MODES: [MusicGroupMode, string][] = [["artist", "按歌手"], ["album", "按专辑"], ["year", "按年份"]];

function MusicShelves({ groups, titleMode, onDetails, onRate, selectionMode, selectedIds, onSelect }: { groups: ReturnType<typeof musicShelfPage>; titleMode: string; onDetails: (id: number) => void; onRate: (id: number, score: number) => void; selectionMode: boolean; selectedIds: Set<number>; onSelect: (id: number) => void }) {
  return <div className="music-shelves">
    {groups.map((group) => <section key={group.label} className="music-shelf" aria-label={`${group.label} 陈列架`}>
      <div className="music-shelf-head"><h3>{group.label}</h3><span>{group.total} 首</span></div>
      <div className="music-shelf-board">
        <div className="anime-grid music-record-grid">
          {group.items.map((item) => <MusicCard key={item.id} item={item} titleMode={titleMode} onDetails={onDetails} onRate={onRate} selectionMode={selectionMode} selected={selectionMode && selectedIds.has(item.id)} onSelect={onSelect} />)}
        </div>
      </div>
    </section>)}
  </div>;
}

function AnimeCard({ item, onAdjust, onDetails, onRate, titleMode, layout, visualSubtypeLabels, videoSubtypeLabels, airingBySubjectId, selectionMode, selected, onSelect }: { item: Anime; onAdjust: (id: number, delta: number) => void; onDetails: (id: number) => void; onRate: (id: number, score: number) => void; titleMode: string; layout: LayoutMode; visualSubtypeLabels: SubtypeLabels; videoSubtypeLabels: SubtypeLabels; airingBySubjectId?: Map<number, AiringSchedule>; selectionMode: boolean; selected: boolean; onSelect: (id: number) => void }) {
  const [now, setNow] = useState(() => Date.now());
  const percentage = Math.min(100, Math.max(0, Math.round((item.progress / Math.max(item.total, 1)) * 100)));
  const displayTitle = titleMode === "jp" && item.jp ? item.jp : item.title;
  const mediaType = item.mediaType || "anime";
  const airing = mediaType === "anime" && item.subjectId ? airingBySubjectId?.get(item.subjectId) : undefined;
  const isVisual = mediaType === "visual";
  const isVideo = mediaType === "video";
  const galleryImages = isVisual ? normalizeMediaImages(item.images, item.thumbnail || "") : [];
  const cover = isVisual ? mediaImageUrl(galleryImages.find((image) => image.isCover) || galleryImages[0]) : item.image || (isVideo ? item.thumbnail || "" : mediaType === "anime" && item.subjectId && item.source === "bangumi" ? highResCoverUrl(item.jp || item.title) : "");
  const galleryCount = galleryImages.length;
  const setting = mediaSettings[mediaType];
  const isMusic = mediaType === "music";
  const unit = item.unit || setting.unit;
  const rawSourceLabel = isVideo ? item.metadata?.videoSource || item.source || setting.sources : item.metadata?.provider === "tmdb" ? "TMDB" : item.source || setting.sources;
  const normalizedSourceLabel = rawSourceLabel.trim().toLowerCase();
  const sourceLabel = normalizedSourceLabel === "manual" ? "Custom" : normalizedSourceLabel === "bangumi" ? "Bangumi" : normalizedSourceLabel === "vndb" ? "VNDB" : rawSourceLabel;
  const tracksProgress = isCollectionMediaType(mediaType);
  const statusLabel = !tracksProgress ? "" : statusLabels[item.status];
  const progressText = mediaType === "game" ? `${item.progress}%` : `${item.progress} / ${item.total} ${unit}`;
  const mediaLabel = mediaMeta.find(([id]) => id === mediaType)?.[1] || "动画";
  useEffect(() => {
    if (!airing) return;
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, [airing]);
  const airingInfo = airing && <div className="airing-card-meta"><span>下一集 {airing.nextEpisode ?? "待定"} · {airing.airTime ? `${formatWeekday(airing.weekday)} ${airing.airTime}` : airing.weekdayLabel}</span><small>{formatAiringCountdown(airing.nextAirAt, now)}</small></div>;
  const actions = <>{tracksProgress && <><button className="square" onClick={() => onAdjust(item.id, -setting.step)} aria-label="撤销上次进度">−</button><button className="record" onClick={() => onAdjust(item.id, setting.step)}>{setting.action}</button></>}<button className="text-button" onClick={() => onDetails(item.id)}>详情 <span>↗</span></button></>;
  if (layout === "list") return <article className={`anime-list-row ${selected ? "batch-selected" : ""}`}>
    <div className="anime-list-category">{selectionMode && <label className="batch-checkbox" aria-label={`选择${item.title}`}><input type="checkbox" checked={selected} onChange={() => onSelect(item.id)} /></label>}<span className={`media-badge media-${mediaType}`}>{mediaLabel}</span>{statusLabel && <small>{statusLabel}</small>}</div>
    <div className={isVisual ? "anime-list-main gallery-list-main" : "anime-list-main"}><CollectionNumber id={item.id} /><div className="anime-list-title-line"><h3>{displayTitle}</h3><span className="anime-list-subtitle">{item.jp || item.source || "未记录来源"}</span>{item.tags.length > 0 && <span className="anime-list-tags">{item.tags.slice(0, 3).map((tag) => <span key={tag}>#{tag}</span>)}</span>}</div>{airingInfo}</div>
    {!isVisual && <div className="anime-list-score"><b>{item.score ? item.score.toFixed(1) : "—"}</b><small>个人评分</small></div>}
    <div className="anime-list-progress">{isMusic ? <small>{item.musicArtist || "单曲"}</small> : isVisual ? <small>{item.visualSubtype ? visualSubtypeLabels[item.visualSubtype] : "视觉收藏"}</small> : isVideo ? <small>{item.videoSubtype ? videoSubtypeLabels[item.videoSubtype] : "视频收藏"}</small> : <><b>{progressText}</b><small>{percentage}%</small></>}</div>
    <div className="anime-list-actions">{actions}</div>
  </article>;
  return <article className={`anime-card ${selected ? "batch-selected" : ""}`}>
    <div className={`anime-poster poster-${item.kind} ${isVisual ? "gallery-poster" : ""}`}>{selectionMode && <label className="batch-checkbox poster-checkbox" aria-label={`选择${item.title}`}><input type="checkbox" checked={selected} onChange={() => onSelect(item.id)} /></label>}<CoverImage key={cover} className="anime-cover-image" src={cover} alt={`${item.title}封面`} placeholder={item.title.slice(0, 2)} framing={isVisual ? {} : item.metadata || {}} fit={isVisual ? "contain" : "cover"} /><CollectionNumber id={item.id} onCover />{statusLabel && <span className="poster-status">{statusLabel}</span>}{isVisual && galleryCount > 1 && <em className="gallery-count" aria-label={`共 ${galleryCount} 张图片`}>＋{galleryCount - 1}</em>}</div>
    <div className="anime-info">
      <div className="anime-title"><div><h3>{displayTitle}</h3><p><span className={`media-badge media-${mediaType}`}>{mediaLabel}</span>{sourceLabel}{!isVisual && <> · 个人评分 {item.score ? item.score.toFixed(1) : "未评"}</>}</p></div><button type="button" className="mobile-detail-trigger" onClick={() => onDetails(item.id)}>详情</button></div>
      {item.next && <div className="next-episode">{item.next}</div>}
      {airingInfo}
      {isVisual && <div className="music-card-meta"><b>{item.visualSubtype ? visualSubtypeLabels[item.visualSubtype] : "视觉收藏"}</b><span>{item.author || "作者未记录"}{item.pixivPid ? ` · Pixiv ${item.pixivPid}` : ""}</span>{item.tags.length ? <em>{item.tags.slice(0, 2).join(" · ")}</em> : null}</div>}
      {isVideo && <div className="music-card-meta"><b>{item.metadata?.platform || "平台未记录"}</b><span>{item.metadata?.creator || "创作者未记录"}{item.metadata?.duration ? ` · ${item.metadata.duration}` : ""}</span><em>{item.videoSubtype ? videoSubtypeLabels[item.videoSubtype] : "视频收藏"}</em></div>}
      <p className="anime-note">{item.note}</p>
      {!isVisual && <Rating score={item.score} onRate={(score) => onRate(item.id, score)} />}
      {item.tags.length > 0 && <div className="anime-personal-tags">{item.tags.slice(0, 4).map((tag) => <span key={tag}>{tag}</span>)}</div>}
      {tracksProgress && <><div className="episode-line"><span><b>{progressText}</b></span><small>{percentage}%</small></div><div className="progress-track"><i style={{ width: `${percentage}%` }} /></div></>}
      <div className={`card-actions ${tracksProgress ? "" : "music-actions"}`}>{actions}</div>
    </div>
  </article>;
}

function WeeklyCalendar({ open, toggle, titleMode, airingSchedules, anime }: { open: (day: CalendarDay) => void; toggle: (item: CalendarEntry) => void; titleMode: string; airingSchedules: AiringSchedule[]; anime: Anime[] }) {
  const [activeDay, setActiveDay] = useState<WeekDay>(() => week[(new Date(Date.now() + 8 * 3600_000).getUTCDay() + 6) % 7]);
  const mini = useMemo(() => calendarEntries(airingSchedules, anime, activeDay, 5), [activeDay, airingSchedules, anime]);
  return <aside className="schedule-panel"><div className="schedule-title"><div><p>星期{activeDay}</p><h2>放送更新</h2></div><button onClick={() => open("all")}>查看全部 <span>→</span></button></div><div className="week-strip">{week.map((day) => <button key={day} className={day === activeDay ? "active" : ""} onClick={() => setActiveDay(day)} aria-pressed={day === activeDay}><b>{day}</b></button>)}</div><div className="schedule-list">{mini.map((item) => <div key={`${item.source}:${item.subjectId ?? item.title}:${item.day}`} className={`schedule-row ${item.followed ? "current" : ""}`}><button className="schedule-open" onClick={() => open(activeDay)}><CalendarPoster item={item} /><span><b>{titleMode === "jp" && item.jp ? item.jp : item.title}</b><small>{item.meta}</small></span></button><button className="schedule-add" onClick={() => toggle(item)} aria-label={item.followed ? `取消追更${item.title}` : `追番${item.title}`} title={item.followed ? "再次点击取消追更" : "加入追更"}>{item.followed ? "✓" : "＋"}</button></div>)}</div></aside>;
}

type MediaLibraryProps = {
  batch: BatchAccess;
  searchQuery: string;
  searchGroups: Map<MediaType, number>;
  ready: boolean; searching: boolean; clearSearch: () => void;
  numberSearch?: NumberSearch;
  anime: Anime[]; visibleAnime: Anime[]; collections: string[]; activeStatus: Status | "all"; setActiveStatus: (value: Status | "all") => void; statusCounts: Record<Status | "all", number>;
  activeMedia: MediaType | "all"; setActiveMedia: (value: MediaType | "all") => void; includeStandaloneMedia: boolean; setIncludeStandaloneMedia: (value: boolean) => void; mediaOrder: MediaTab[]; mediaDragIndex: { current: number | null }; moveMediaTab: (index: number) => void;
  activeCollection: string; setActiveCollection: (value: string) => void; selectCollection: (value: string) => void;
  openCollectionManager: () => void;
  openAdd: () => void; openCollection: () => void; openSubtypeManager: (media: SubtypeMedia) => void; acgLayout: LayoutMode; setAcgLayout: (value: LayoutMode) => void; musicLayout: LayoutMode; setMusicLayout: (value: LayoutMode) => void;
  ratingScope: "all" | "personal" | "global"; setRatingScope: (value: "all" | "personal" | "global") => void; scoreFloor: number; setScoreFloor: (value: number) => void; activeTags: string[]; setActiveTags: React.Dispatch<React.SetStateAction<string[]>>; tagCounts: TagEntry[]; setTagPreferences: React.Dispatch<React.SetStateAction<TagPreferences>>; hideDropped: boolean; setHideDropped: (value: boolean) => void; sortOptions: { value: SortMode; label: string }[]; sortMode: SortMode; setSortMode: (value: SortMode) => void;
  musicAlbum: string; setMusicAlbum: (value: string) => void; musicArtist: string; setMusicArtist: (value: string) => void; musicLyricist: string; setMusicLyricist: (value: string) => void; animeSongsOnly: boolean; setAnimeSongsOnly: (value: boolean) => void; visualSubtype: string; setVisualSubtype: (value: string) => void; visualSubtypeLabels: SubtypeLabels; videoSubtype: string; setVideoSubtype: (value: string) => void; videoSubtypeLabels: SubtypeLabels;
  galleryEditor: GalleryEditor;
  onAdjust: (id: number, delta: number) => void; onDetails: (id: number) => void; onRate: (id: number, score: number) => void; onBatchDelete: (ids: number[]) => Promise<boolean>; titleMode: string; openCalendar: (day: CalendarDay) => void; toggleCalendarTracking: (item: CalendarEntry) => void; airingSchedules: AiringSchedule[]; airingBySubjectId?: Map<number, AiringSchedule>;
};

export function MediaLibrary(props: MediaLibraryProps) {
  const [canDragMedia, setCanDragMedia] = useState(true);
  const [selecting, setSelectionMode] = useState(false);
  const selectionMode = selecting && !props.numberSearch;
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());
  const [tagManagerOpen, setTagManagerOpen] = useState(false);
  const [musicGroupMode, setMusicGroupMode] = useState<MusicGroupMode>(() => {
    try {
      const stored = typeof window !== "undefined" ? window.localStorage.getItem("yuexiaji:music-group:v1") : null;
      return stored === "album" || stored === "year" ? stored : "artist";
    } catch {
      return "artist";
    }
  });
  useEffect(() => {
    try { window.localStorage.setItem("yuexiaji:music-group:v1", musicGroupMode); } catch { /* storage unavailable */ }
  }, [musicGroupMode]);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const isGallery = props.activeMedia === "visual";
  const [galleryModule, setGalleryModule] = useState<typeof import("./gallery-grid") | null>(null);
  const GalleryGrid = galleryModule?.GalleryGrid ?? LazyGalleryGrid;
  useEffect(() => {
    if (isGallery || !props.anime.length || !canPrefetchGallery()) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const newest = props.anime.filter(item => item.mediaType === "visual").sort((a, b) => b.id - a.id);
      if (!newest.length) return;
      void import("./gallery-grid").then(module => {
        if (!controller.signal.aborted) setGalleryModule(module);
      }).catch(() => { /* A direct visit can still use the lazy loader. */ });
      const { wall } = galleryCollection(newest.slice(0, COLLECTION_PAGE_SIZE * 2 + 1), props.titleMode);
      void prepareWall(wall.slice(0, galleryPageStarts(wall)[2]), controller.signal, "near");
    }, 200);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [isGallery, props.anime, props.titleMode]);
  const gallery = useMemo(() => isGallery ? galleryCollection(props.visibleAnime, props.titleMode) : null,
    [isGallery, props.visibleAnime, props.titleMode]);
  const filterCount = props.activeTags.length + Number(props.activeCollection !== "all");
  const musicShelf = !props.numberSearch && props.activeMedia === "music" && props.musicLayout === "grid";
  const groups = useMemo(() => musicShelf ? groupMusicBy(props.visibleAnime, musicGroupMode) : [], [musicShelf, props.visibleAnime, musicGroupMode]);
  const { items: pageItems, anchor: pageAnchor, range: pageRange, total: pageTotal, go: goPage } = useCollectionPage(props.visibleAnime, musicShelf ? musicGroupMode : "", undefined, props.ready && !props.numberSearch && !isGallery && "media");
  const musicStats = useMemo(() => {
    if (props.activeMedia !== "music" || props.numberSearch) return null;
    const albums = new Set<string>();
    const artists = new Set<string>();
    const lyricists = new Set<string>();
    let total = 0, animeSongs = 0, scored = 0, sum = 0;
    for (const item of props.anime) {
      if (item.mediaType !== "music") continue;
      total++;
      if (item.musicAlbum) albums.add(item.musicAlbum);
      if (item.musicArtist) artists.add(item.musicArtist);
      if (item.lyricist) lyricists.add(item.lyricist);
      if (item.animeSong) animeSongs++;
      if (item.score && item.score > 0) { scored++; sum += item.score; }
    }
    const sorted = (values: Set<string>) => [...values].sort((a, b) => a.localeCompare(b, "zh-CN"));
    return { total, animeSongs, average: scored ? sum / scored : null, albums: sorted(albums), artists: sorted(artists), lyricists: sorted(lyricists) };
  }, [props.activeMedia, props.anime, props.numberSearch]);
  useEffect(() => {
    const mediaQuery = window.matchMedia("(min-width: 681px)");
    const update = () => setCanDragMedia(mediaQuery.matches);
    update();
    mediaQuery.addEventListener?.("change", update);
    return () => mediaQuery.removeEventListener?.("change", update);
  }, []);
  const orderedMediaMeta = useMemo(() => props.mediaOrder.map((id) => mediaMeta.find(([candidate]) => candidate === id)).filter((entry): entry is [MediaTab, string, string] => Boolean(entry)), [props.mediaOrder]);
  const { tagCounts } = props;
  const shownTagCounts = useMemo(() => {
    const available = tagCounts.filter((entry) => !entry.hidden);
    const pinned = available.filter((entry) => entry.pinned);
    const common = available.filter((entry) => !entry.pinned);
    return [...pinned, ...common].slice(0, 15);
  }, [tagCounts]);
  const selectionScope = selectionMode ? JSON.stringify([props.searchQuery, props.activeMedia, props.includeStandaloneMedia,
    props.activeStatus, props.activeCollection, props.activeTags, props.ratingScope, props.scoreFloor, props.hideDropped,
    props.musicAlbum, props.musicArtist, props.musicLyricist, props.animeSongsOnly, props.visualSubtype, props.videoSubtype]) : "";
  const selectedVisibleIds = useMemo(() => selectedIds.size ? props.visibleAnime.filter((item) => selectedIds.has(item.id)).map((item) => item.id) : [], [props.visibleAnime, selectedIds]);
  const allVisibleSelected = props.visibleAnime.length > 0 && selectedVisibleIds.length === props.visibleAnime.length;
  const toggleSelection = useCallback((id: number) => setSelectedIds((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; }), []);
  const toggleSelectAll = () => setSelectedIds((current) => {
    const next = new Set(current);
    if (allVisibleSelected) props.visibleAnime.forEach((item) => next.delete(item.id));
    else props.visibleAnime.forEach((item) => next.add(item.id));
    return next;
  });
  const toggleSelectionMode = () => { setSelectionMode((current) => !current); setSelectedIds(new Set()); };
  const toggleTag = (label: string) => props.setActiveTags((current) => current.includes(label) ? current.filter((tag) => tag !== label) : [...current, label]);
  const selectStatus = (status: Status | "all") => {
    const nextStatus = status !== "all" && props.activeStatus === status ? "all" : status;
    if (props.activeMedia !== "all" && !isCollectionMediaType(props.activeMedia)) props.setActiveMedia("all");
    if (nextStatus !== "all") props.setIncludeStandaloneMedia(false);
    props.setActiveStatus(nextStatus);
  };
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
  const deleteSelected = async () => {
    if (!selectedVisibleIds.length) return;
    const deleted = await props.onBatchDelete(selectedVisibleIds);
    if (deleted) { setSelectedIds(new Set()); setSelectionMode(false); }
  };
  const activeMediaLabel = props.activeMedia === "all" ? "收藏库" : `${mediaMeta.find(([id]) => id === props.activeMedia)?.[1] || "媒体"}收藏`;
  const mediaScopeLabel = props.activeMedia === "all" ? `${props.collections.length} 个合集` : isCollectionMediaType(props.activeMedia) ? "媒体分类" : "独立媒体资产";
  const layout = props.activeMedia === "music" ? props.musicLayout : props.acgLayout;
  const setLayout = props.activeMedia === "music" ? props.setMusicLayout : props.setAcgLayout;
  const musicList = props.activeMedia === "music" && layout === "list";
  const emptyState = props.ready && !props.numberSearch && !pageTotal && (props.searching ? <div className="empty-state"><b>当前范围内没有匹配的收藏</b><button onClick={props.clearSearch}>清除搜索</button><button onClick={showAllMedia}>扩大到全部媒体</button></div> : <div className="empty-state"><b>这里暂时没有收藏</b><p>可以调整筛选条件，或者添加一个新条目。</p><button onClick={props.openAdd}>添加收藏</button></div>);
  return <><section className={`content-grid ${props.activeMedia === "music" ? "music-library" : isGallery ? "gallery-library" : ""}${props.numberSearch ? " number-results" : ""}`}><div className="library-panel">
    <div className="section-title">
      {props.numberSearch
        ? <NumberSearchHeading search={props.numberSearch} count={pageTotal} label={gallery ? "画廊" : activeMediaLabel} />
        : <div><h2>{gallery ? "画廊" : activeMediaLabel}</h2><p>{gallery ? `${props.visibleAnime.length} 件作品 · ${gallery.photos.length} 张图片` : musicStats ? `${props.visibleAnime.length} 首音乐 · ${musicStats.albums.length} 张专辑 · ${musicStats.artists.length} 位歌手` : `${props.visibleAnime.length} 个条目 · ${mediaScopeLabel}`}</p></div>}
      {!gallery && (!props.numberSearch || pageTotal > 0) && <div className="section-title-actions"><div className="view-toggle" role="group" aria-label="收藏库显示方式"><button type="button" className={layout === "grid" ? "active" : ""} onClick={() => setLayout("grid")} aria-label="网格显示" aria-pressed={layout === "grid"} title="网格显示">▦</button><button type="button" className={layout === "list" ? "active" : ""} onClick={() => setLayout("list")} aria-label="列表显示" aria-pressed={layout === "list"}>☷</button></div>{!props.numberSearch && <button className="mobile-add" onClick={props.openAdd}>＋</button>}</div>}
    </div>
    {!props.numberSearch && <>
    {props.ready && <ArchiveReview items={props.anime} open={props.onDetails} />}
    {props.searching && <div className="search-scope" role="status">
      <span>在{activeMediaLabel}当前筛选中搜索 · {props.visibleAnime.length} 项</span>
      <div className="search-groups" aria-label="全媒体搜索分组">
        <span>全媒体匹配</span>
        {[...props.searchGroups].map(([type, count]) => <button key={type} onClick={() => {
          showAllMedia();
          props.setActiveMedia(type);
          props.setVisualSubtype("all"); props.setVideoSubtype("all");
          props.setMusicAlbum("all"); props.setMusicArtist("all"); props.setMusicLyricist("all"); props.setAnimeSongsOnly(false);
        }}>{mediaMeta.find(([id]) => id === type)?.[1]} · {count}</button>)}
        {!props.searchGroups.size && <span>无结果</span>}
      </div>
      <button onClick={showAllMedia}>扩大到全部媒体</button><button onClick={props.clearSearch}>清除搜索</button>
    </div>}
    <div className={gallery && filtersOpen ? "library-nav-row filters-open" : "library-nav-row"}>
      <nav className="status-tabs unified-library-tabs" aria-label="收藏状态与独立媒体">{primaryStatusMeta.map(([id, label]) => <button key={id} className={props.activeStatus === id && (props.activeMedia === "all" || isCollectionMediaType(props.activeMedia)) ? "active" : ""} onClick={() => selectStatus(id)} aria-pressed={props.activeStatus === id && (props.activeMedia === "all" || isCollectionMediaType(props.activeMedia))}>{label}<span>{props.statusCounts[id]}</span></button>)}<i className="library-mode-divider" aria-hidden="true" />{orderedMediaMeta.filter(([id]) => ["music", "visual", "video"].includes(id)).map(([id, label, icon]) => <button key={id} className={`media-mode-button ${props.activeMedia === id ? "active" : ""}`} onClick={() => selectMedia(id as MediaType)} title={label}><i>{icon}</i>{label}</button>)}</nav>
      <div className="status-actions"><button className={props.activeMedia === "all" && props.activeStatus === "all" && props.includeStandaloneMedia ? "all-status active" : "all-status"} onClick={showAllMedia} title="含音乐、画廊和视频">全媒体 <span>{props.statusCounts.all}</span></button><RoundedSelect className="status-more" value={(props.activeMedia === "all" || isCollectionMediaType(props.activeMedia)) && secondaryStatusMeta.some(([id]) => id === props.activeStatus) ? props.activeStatus : "more"} onChange={(value) => { if (value !== "more") selectStatus(value as Status); }} options={[{ value: "more", label: "更多" }, ...secondaryStatusMeta.map(([id, label]) => ({ value: id, label: `${label} ${props.statusCounts[id]}` }))]} ariaLabel="更多状态" /></div>
    </div>
    {gallery && <div className="gallery-toolbar">
      <RoundedSelect value={props.visualSubtype} onChange={props.setVisualSubtype} options={[{ value: "all", label: "全部类型" }, ...Object.entries(props.visualSubtypeLabels).map(([id, label]) => ({ value: id, label }))]} ariaLabel="按画廊子类型筛选" />
      <button type="button" className="quiet-button" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(!filtersOpen)}>
        {filtersOpen ? "收起" : "筛选与排序"}{filterCount > 0 ? ` · ${filterCount}` : ""}
      </button>
      <button type="button" className="quiet-button" aria-pressed={selectionMode} onClick={toggleSelectionMode}>{selectionMode ? "取消选择" : "批量选择"}</button>
    </div>}
    {gallery && selectionMode && <div className="gallery-batch">
      <span>选择任一图片会选中整件作品，删除时会移除组内全部图片</span>
      <button type="button" className="batch-select-trigger" onClick={toggleSelectAll} disabled={!pageTotal}>{allVisibleSelected ? "取消全选" : "全选筛选结果"}</button>
      <button type="button" className="batch-delete-button" onClick={() => void deleteSelected()} disabled={props.batch.busy || !selectedVisibleIds.length}>删除已选作品 {selectedVisibleIds.length}</button>
    </div>}
    {props.ready && props.activeCollection !== "all" && <CollectionSummary items={props.anime} name={props.activeCollection} />}
    {props.ready && selectionMode && <OrganizeMedia key={selectionScope} batch={props.batch} selection={selectedIds} selected={props.visibleAnime.filter(item => selectedIds.has(item.id))} collections={props.collections} editor={props.galleryEditor} />}
    {(!gallery || filtersOpen) && <>
    <div className="collection-controls"><div className="media-tabs" aria-label="媒体分类">{orderedMediaMeta.filter(([id]) => id === "all" || isCollectionMediaType(id)).map(([id, label, icon], index) => <button key={id} draggable={canDragMedia && id !== "all"} onDragStart={() => { if (canDragMedia && id !== "all") props.mediaDragIndex.current = index; }} onDragEnd={() => { props.mediaDragIndex.current = null; }} onDragOver={(event) => { if (canDragMedia && id !== "all") event.preventDefault(); }} onDrop={() => { if (canDragMedia && id !== "all") props.moveMediaTab(index); }} title={id === "all" ? "全部收藏（不含音乐、画廊和视频）" : canDragMedia ? "拖动排序" : label} className={props.activeMedia === id && (id !== "all" || !props.includeStandaloneMedia) ? "active" : ""} onClick={() => selectMedia(id as MediaType | "all")}><i>{icon}</i>{id === "all" ? "综合收藏" : label}</button>)}</div><div className="library-tools"><button className="new-collection" onClick={props.openCollection}>＋ 新建合集</button><button className="collection-menu-button" onClick={props.openCollectionManager} aria-label="管理合集" title="管理合集">☰</button></div></div>
    {props.collections.length > 0 && <nav className="collection-chips collection-row" aria-label="合集">{props.collections.map((name) => <button key={name} className={props.activeCollection === name ? "active" : ""} onClick={() => props.selectCollection(name)}>{name}</button>)}</nav>}
    <section className="tag-library" aria-label="标签"><div className="tag-library-title"><i>◇</i><h3>标签</h3><span>{tagCounts.length} 个{props.activeTags.length ? ` · 已选 ${props.activeTags.length}` : ""}</span><button className="tag-manage-trigger" onClick={() => setTagManagerOpen(true)}>管理</button></div><div className="tag-library-chips"><button className={props.activeTags.length === 0 ? "active" : ""} onClick={() => props.setActiveTags([])} aria-pressed={props.activeTags.length === 0}>全部</button>{shownTagCounts.map(({ label, count, pinned }) => <button key={label} className={props.activeTags.includes(label) ? "active" : ""} onClick={() => toggleTag(label)} aria-pressed={props.activeTags.includes(label)}>{pinned && <b>★</b>}#{label} <span>({count})</span></button>)}</div></section>
    <div className="sort-filter-bar">
      {!gallery && <div>
        <RoundedSelect value={props.ratingScope} onChange={props.setRatingScope} options={[{ value: "personal", label: "个人评分" }, { value: "global", label: "Bangumi 评分" }, { value: "all", label: "两者较高" }]} ariaLabel="评分类型" />
        <RoundedSelect value={props.scoreFloor} onChange={props.setScoreFloor} options={[{ value: 0, label: "不限分数" }, { value: 6, label: "6 分以上" }, { value: 7, label: "7 分以上" }, { value: 8, label: "8 分以上" }, { value: 9, label: "9 分以上" }]} ariaLabel="最低评分" />
        {props.activeStatus === "all" && (props.activeMedia === "all" || isCollectionMediaType(props.activeMedia)) && <label className={props.hideDropped ? "active" : ""}><input type="checkbox" checked={props.hideDropped} onChange={(event) => props.setHideDropped(event.target.checked)} />隐藏抛弃</label>}
      </div>}
      <div className="sort-filter-actions">
        {gallery ? <button type="button" className="inline-manage-button" onClick={() => props.openSubtypeManager("visual")}>管理子类型</button> : <>{selectionMode && <><button type="button" className="batch-select-trigger" onClick={toggleSelectAll} disabled={!props.visibleAnime.length}>{allVisibleSelected ? "取消全选" : "全选筛选结果"}</button><button type="button" className="batch-delete-button" onClick={() => void deleteSelected()} disabled={props.batch.busy || !selectedVisibleIds.length}>删除已选{selectedVisibleIds.length ? ` ${selectedVisibleIds.length}` : ""}</button></>}<button type="button" className={`batch-select-trigger ${selectionMode ? "active" : ""}`} onClick={toggleSelectionMode} aria-pressed={selectionMode}>{selectionMode ? "取消选择" : "批量选择"}</button></>}
        <RoundedSelect className="sort-select" closeOnScroll={!isGallery} value={props.sortMode} onChange={props.setSortMode} options={props.sortOptions} ariaLabel="排序方式" />
      </div>
    </div>
    </>}
    {musicStats && <div className="music-filter-bar"><RoundedSelect value={props.musicAlbum} onChange={props.setMusicAlbum} options={[{ value: "all", label: "全部专辑" }, ...musicStats.albums.map((album) => ({ value: album, label: album }))]} ariaLabel="按专辑筛选" /><RoundedSelect value={props.musicArtist} onChange={props.setMusicArtist} options={[{ value: "all", label: "全部歌手" }, ...musicStats.artists.map((artist) => ({ value: artist, label: artist }))]} ariaLabel="按歌手筛选" /><RoundedSelect value={props.musicLyricist} onChange={props.setMusicLyricist} options={[{ value: "all", label: "全部作词" }, ...musicStats.lyricists.map((lyricist) => ({ value: lyricist, label: lyricist }))]} ariaLabel="按作词筛选" /><label className={props.animeSongsOnly ? "active" : ""}><input type="checkbox" checked={props.animeSongsOnly} onChange={(event) => props.setAnimeSongsOnly(event.target.checked)} />动漫歌曲</label></div>}
    {musicStats && <div className="music-showcase-bar">
      <dl className="music-stats" aria-label="音乐收藏统计">
        <div><dt>歌曲</dt><dd>{musicStats.total}<small> 首</small></dd></div>
        <div><dt>歌手</dt><dd>{musicStats.artists.length}<small> 位</small></dd></div>
        <div><dt>动漫歌曲</dt><dd>{musicStats.animeSongs}<small> 首</small></dd></div>
        <div><dt>平均分</dt><dd>{musicStats.average !== null ? musicStats.average.toFixed(1) : "—"}</dd></div>
      </dl>
      {musicShelf && <div className="music-group-control"><span className="music-group-label">陈列分组</span><div className="music-group-tabs yuehua-segments" role="group" aria-label="音乐陈列分组">{MUSIC_GROUP_MODES.map(([mode, label]) => <button key={mode} type="button" className={musicGroupMode === mode ? "active" : ""} aria-pressed={musicGroupMode === mode} onClick={() => setMusicGroupMode(mode)}>{label}</button>)}</div></div>}
    </div>}

    {props.activeMedia === "video" && <div className="music-filter-bar"><RoundedSelect value={props.videoSubtype} onChange={props.setVideoSubtype} options={[{ value: "all", label: "全部" }, ...Object.entries(props.videoSubtypeLabels).map(([id, label]) => ({ value: id, label }))]} ariaLabel="按视频子分类筛选" /><button type="button" className="inline-manage-button" onClick={() => props.openSubtypeManager("video")}>管理子类型</button></div>}
    </>}
    {gallery ? <LazyPanel close={props.numberSearch?.clear ?? (() => selectMedia("all"))} fallback={<p role="status">正在打开画廊…</p>}
      errorFallback={<p role="alert">画廊加载失败，请刷新页面重试。</p>}>
      {emptyState}<GalleryGrid ready={props.ready && !props.numberSearch} editor={props.galleryEditor}
      entries={gallery.wall} photos={gallery.photos}
      labels={props.visualSubtypeLabels} onDetails={props.onDetails}
      selectionMode={selectionMode} selectedIds={selectedIds} onSelect={toggleSelection} /></LazyPanel> : <>
    <div ref={pageAnchor} tabIndex={-1} className="collection-page-anchor" />
    <CollectionPager range={pageRange} total={pageTotal} go={goPage} />
    {musicShelf && (emptyState || <MusicShelves groups={musicShelfPage(groups, pageRange)} titleMode={props.titleMode} onDetails={props.onDetails} onRate={props.onRate} selectionMode={selectionMode} selectedIds={selectedIds} onSelect={toggleSelection} />)}
    {!musicShelf && <div className={`anime-grid ${layout === "list" ? "anime-grid-list" : ""} ${musicList ? "music-track-list" : props.activeMedia === "music" ? "music-record-grid" : ""}`}>
      {layout === "list" && (!props.numberSearch || pageTotal > 0) && (musicList ? <div className="music-list-header"><span>歌曲</span><span>专辑</span><span>评分</span><span>时长</span><span>操作</span></div> : <div className="anime-list-header"><span>分类</span><span>作品名</span><span>评分</span><span>进度</span><span>操作</span></div>)}
      {pageItems.map((item) => musicList
        ? <MusicListRow key={item.id} item={item} titleMode={props.titleMode} onDetails={props.onDetails} selectionMode={selectionMode} selected={selectionMode && selectedIds.has(item.id)} onSelect={toggleSelection} />
        : normalizeMediaType(item.mediaType) === "music" && layout === "grid"
        ? <MusicCard key={item.id} item={item} titleMode={props.titleMode} onDetails={props.onDetails} onRate={props.onRate} selectionMode={selectionMode} selected={selectionMode && selectedIds.has(item.id)} onSelect={toggleSelection} />
        : <AnimeCard key={item.id} item={item} layout={layout} onAdjust={props.onAdjust} onDetails={props.onDetails} onRate={props.onRate} titleMode={props.titleMode} visualSubtypeLabels={props.visualSubtypeLabels} videoSubtypeLabels={props.videoSubtypeLabels} airingBySubjectId={props.airingBySubjectId} selectionMode={selectionMode} selected={selectionMode && selectedIds.has(item.id)} onSelect={toggleSelection} />)}
      {emptyState}
    </div>}
    <CollectionPager range={pageRange} total={pageTotal} go={goPage} /></>}</div>{!props.numberSearch && !gallery && props.activeMedia !== "music" && <WeeklyCalendar open={props.openCalendar} toggle={props.toggleCalendarTracking} titleMode={props.titleMode} airingSchedules={props.airingSchedules} anime={props.anime} />}</section>{tagManagerOpen && <LazyPanel close={() => setTagManagerOpen(false)}><TagManagerModal entries={tagCounts} activeTags={props.activeTags} setActiveTags={props.setActiveTags} close={() => setTagManagerOpen(false)} setPreferences={props.setTagPreferences} /></LazyPanel>}</>;
}
