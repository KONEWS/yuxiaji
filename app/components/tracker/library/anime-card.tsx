"use client";

import { useEffect, useState } from "react";
import { highResCoverUrl } from "../../../lib/client/catalog";
import { mediaMeta, mediaSettings, statusLabels } from "../../../lib/tracker-data";
import { isCollectionMediaType, type SubtypeLabels } from "../../../lib/constants";
import { formatAiringCountdown, formatWeekday } from "../../../lib/anime-airing-time";
import {
  mediaImageUrl,
  normalizeMediaImages,
  type AiringSchedule,
  type Anime,
  type LayoutMode,
} from "../../../lib/tracker-types";
import { CollectionNumber, CoverImage, Rating } from "../common";

export function AnimeCard({
  item,
  onAdjust,
  onDetails,
  onRate,
  titleMode,
  layout,
  visualSubtypeLabels,
  videoSubtypeLabels,
  airingBySubjectId,
  selectionMode,
  selected,
  onSelect,
}: {
  item: Anime;
  onAdjust: (id: number, delta: number) => void;
  onDetails: (id: number) => void;
  onRate: (id: number, score: number) => void;
  titleMode: string;
  layout: LayoutMode;
  visualSubtypeLabels: SubtypeLabels;
  videoSubtypeLabels: SubtypeLabels;
  airingBySubjectId?: Map<number, AiringSchedule>;
  selectionMode: boolean;
  selected: boolean;
  onSelect: (id: number) => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  const percentage = Math.min(100, Math.max(0, Math.round((item.progress / Math.max(item.total, 1)) * 100)));
  const displayTitle = titleMode === "jp" && item.jp ? item.jp : item.title;
  const mediaType = item.mediaType || "anime";
  const airing = mediaType === "anime" && item.subjectId ? airingBySubjectId?.get(item.subjectId) : undefined;
  const isVisual = mediaType === "visual";
  const isVideo = mediaType === "video";
  const galleryImages = isVisual ? normalizeMediaImages(item.images, item.thumbnail || "") : [];
  const cover = isVisual
    ? mediaImageUrl(galleryImages.find((image) => image.isCover) || galleryImages[0])
    : item.image ||
      (isVideo
        ? item.thumbnail || ""
        : mediaType === "anime" && item.subjectId && item.source === "bangumi"
          ? highResCoverUrl(item.jp || item.title)
          : "");
  const galleryCount = galleryImages.length;
  const setting = mediaSettings[mediaType];
  const isMusic = mediaType === "music";
  const unit = item.unit || setting.unit;
  const rawSourceLabel = isVideo
    ? item.metadata?.videoSource || item.source || setting.sources
    : item.metadata?.provider === "tmdb"
      ? "TMDB"
      : item.source || setting.sources;
  const normalizedSourceLabel = rawSourceLabel.trim().toLowerCase();
  const sourceLabel =
    normalizedSourceLabel === "manual"
      ? "Custom"
      : normalizedSourceLabel === "bangumi"
        ? "Bangumi"
        : normalizedSourceLabel === "vndb"
          ? "VNDB"
          : rawSourceLabel;
  const tracksProgress = isCollectionMediaType(mediaType);
  const statusLabel = !tracksProgress ? "" : statusLabels[item.status];
  const progressText = mediaType === "game" ? `${item.progress}%` : `${item.progress} / ${item.total} ${unit}`;
  const mediaLabel = mediaMeta.find(([id]) => id === mediaType)?.[1] || "动画";
  useEffect(() => {
    if (!airing) return;
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, [airing]);
  const airingInfo = airing && (
    <div className="airing-card-meta">
      <span>
        下一集 {airing.nextEpisode ?? "待定"} ·{" "}
        {airing.airTime ? `${formatWeekday(airing.weekday)} ${airing.airTime}` : airing.weekdayLabel}
      </span>
      <small>{formatAiringCountdown(airing.nextAirAt, now)}</small>
    </div>
  );
  const actions = (
    <>
      {tracksProgress && (
        <>
          <button className="square" onClick={() => onAdjust(item.id, -setting.step)} aria-label="撤销上次进度">
            −
          </button>
          <button className="record" onClick={() => onAdjust(item.id, setting.step)}>
            {setting.action}
          </button>
        </>
      )}
      <button className="text-button" onClick={() => onDetails(item.id)}>
        详情 <span>↗</span>
      </button>
    </>
  );
  if (layout === "list")
    return (
      <article className={`anime-list-row ${selected ? "batch-selected" : ""}`}>
        <div className="anime-list-category">
          {selectionMode && (
            <label className="batch-checkbox" aria-label={`选择${item.title}`}>
              <input type="checkbox" checked={selected} onChange={() => onSelect(item.id)} />
            </label>
          )}
          <span className={`media-badge media-${mediaType}`}>{mediaLabel}</span>
          {statusLabel && <small>{statusLabel}</small>}
        </div>
        <div className={isVisual ? "anime-list-main gallery-list-main" : "anime-list-main"}>
          <CollectionNumber id={item.id} />
          <div className="anime-list-title-line">
            <h3>{displayTitle}</h3>
            <span className="anime-list-subtitle">{item.jp || item.source || "未记录来源"}</span>
            {item.tags.length > 0 && (
              <span className="anime-list-tags">
                {item.tags.slice(0, 3).map((tag) => (
                  <span key={tag}>#{tag}</span>
                ))}
              </span>
            )}
          </div>
          {airingInfo}
        </div>
        {!isVisual && (
          <div className="anime-list-score">
            <b>{item.score ? item.score.toFixed(1) : "—"}</b>
            <small>个人评分</small>
          </div>
        )}
        <div className="anime-list-progress">
          {isMusic ? (
            <small>{item.musicArtist || "单曲"}</small>
          ) : isVisual ? (
            <small>{item.visualSubtype ? visualSubtypeLabels[item.visualSubtype] : "视觉收藏"}</small>
          ) : isVideo ? (
            <small>{item.videoSubtype ? videoSubtypeLabels[item.videoSubtype] : "视频收藏"}</small>
          ) : (
            <>
              <b>{progressText}</b>
              <small>{percentage}%</small>
            </>
          )}
        </div>
        <div className="anime-list-actions">{actions}</div>
      </article>
    );
  return (
    <article className={`anime-card ${selected ? "batch-selected" : ""}`}>
      <div className={`anime-poster poster-${item.kind} ${isVisual ? "gallery-poster" : ""}`}>
        {selectionMode && (
          <label className="batch-checkbox poster-checkbox" aria-label={`选择${item.title}`}>
            <input type="checkbox" checked={selected} onChange={() => onSelect(item.id)} />
          </label>
        )}
        <CoverImage
          key={cover}
          className="anime-cover-image"
          src={cover}
          alt={`${item.title}封面`}
          placeholder={item.title.slice(0, 2)}
          framing={isVisual ? {} : item.metadata || {}}
          fit={isVisual ? "contain" : "cover"}
        />
        <CollectionNumber id={item.id} onCover />
        {statusLabel && <span className="poster-status">{statusLabel}</span>}
        {isVisual && galleryCount > 1 && (
          <em className="gallery-count" aria-label={`共 ${galleryCount} 张图片`}>
            ＋{galleryCount - 1}
          </em>
        )}
      </div>
      <div className="anime-info">
        <div className="anime-title">
          <div>
            <h3>{displayTitle}</h3>
            <p>
              <span className={`media-badge media-${mediaType}`}>{mediaLabel}</span>
              {sourceLabel}
              {!isVisual && <> · 个人评分 {item.score ? item.score.toFixed(1) : "未评"}</>}
            </p>
          </div>
          <button type="button" className="mobile-detail-trigger" onClick={() => onDetails(item.id)}>
            详情
          </button>
        </div>
        {item.next && <div className="next-episode">{item.next}</div>}
        {airingInfo}
        {isVisual && (
          <div className="music-card-meta">
            <b>{item.visualSubtype ? visualSubtypeLabels[item.visualSubtype] : "视觉收藏"}</b>
            <span>
              {item.author || "作者未记录"}
              {item.pixivPid ? ` · Pixiv ${item.pixivPid}` : ""}
            </span>
            {item.tags.length ? <em>{item.tags.slice(0, 2).join(" · ")}</em> : null}
          </div>
        )}
        {isVideo && (
          <div className="music-card-meta">
            <b>{item.metadata?.platform || "平台未记录"}</b>
            <span>
              {item.metadata?.creator || "创作者未记录"}
              {item.metadata?.duration ? ` · ${item.metadata.duration}` : ""}
            </span>
            <em>{item.videoSubtype ? videoSubtypeLabels[item.videoSubtype] : "视频收藏"}</em>
          </div>
        )}
        <p className="anime-note">{item.note}</p>
        {!isVisual && <Rating score={item.score} onRate={(score) => onRate(item.id, score)} />}
        {item.tags.length > 0 && (
          <div className="anime-personal-tags">
            {item.tags.slice(0, 4).map((tag) => (
              <span key={tag}>{tag}</span>
            ))}
          </div>
        )}
        {tracksProgress && (
          <>
            <div className="episode-line">
              <span>
                <b>{progressText}</b>
              </span>
              <small>{percentage}%</small>
            </div>
            <div className="progress-track">
              <i style={{ width: `${percentage}%` }} />
            </div>
          </>
        )}
        <div className={`card-actions ${tracksProgress ? "" : "music-actions"}`}>{actions}</div>
      </div>
    </article>
  );
}
