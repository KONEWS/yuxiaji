"use client";

import { memo } from "react";
import type { Anime } from "../../../lib/tracker-types";
import { CollectionNumber, CoverImage, Rating } from "../common";
import { musicShelfPage } from "../../../lib/music-shelves";

export const MusicCard = memo(function MusicCard({
  item,
  titleMode,
  onDetails,
  onRate,
  selectionMode,
  selected,
  onSelect,
}: {
  item: Anime;
  titleMode: string;
  onDetails: (id: number) => void;
  onRate: (id: number, score: number) => void;
  selectionMode: boolean;
  selected: boolean;
  onSelect: (id: number) => void;
}) {
  const title = titleMode === "jp" && item.jp ? item.jp : item.title;
  const cover = item.image || item.thumbnail || "";
  return (
    <article className={`music-record ${selected ? "batch-selected" : ""}`}>
      <div className="music-record-art">
        <button
          type="button"
          className="music-record-cover"
          onClick={() => onDetails(item.id)}
          aria-label={`查看${title}详情`}
        >
          <CoverImage
            key={cover}
            className="music-record-image"
            src={cover}
            alt={`${title}封面`}
            placeholder="♫"
            framing={item.metadata || {}}
          />
          <span className="music-record-open" aria-hidden="true">
            查看唱片 ↗
          </span>
        </button>
        <CollectionNumber id={item.id} onCover />
        {selectionMode && (
          <label className="batch-checkbox poster-checkbox" aria-label={`选择${item.title}`}>
            <input type="checkbox" checked={selected} onChange={() => onSelect(item.id)} />
          </label>
        )}
        {item.animeSong && <span className="music-record-badge">动漫歌曲</span>}
      </div>
      <div className="music-record-info">
        <h3>
          <button type="button" onClick={() => onDetails(item.id)} title={title}>
            {title}
          </button>
        </h3>
        <p className="music-record-artist" title={item.musicArtist || "歌手未记录"}>
          {item.musicArtist || "歌手未记录"}
        </p>
        <p className="music-record-album" title={item.musicAlbum || "单曲"}>
          {item.musicAlbum || "单曲"}
          {item.metadata?.duration && <span> · {item.metadata.duration}</span>}
        </p>
        {item.note && (
          <p className="music-record-note" title={item.note}>
            {item.note}
          </p>
        )}
        <Rating score={item.score} onRate={(score) => onRate(item.id, score)} />
      </div>
    </article>
  );
});

export const MusicListRow = memo(function MusicListRow({
  item,
  titleMode,
  onDetails,
  selectionMode,
  selected,
  onSelect,
}: {
  item: Anime;
  titleMode: string;
  onDetails: (id: number) => void;
  selectionMode: boolean;
  selected: boolean;
  onSelect: (id: number) => void;
}) {
  const displayTitle = titleMode === "jp" && item.jp ? item.jp : item.title;
  const cover = item.image || item.thumbnail || "";
  const artist = item.musicArtist || "歌手未记录";
  const album = item.musicAlbum || "单曲";
  const credits = [item.lyricist ? `作词 ${item.lyricist}` : "", item.composer ? `作曲 ${item.composer}` : ""]
    .filter(Boolean)
    .join(" · ");
  return (
    <article className={`music-list-row ${selected ? "batch-selected" : ""}`}>
      <div className="music-list-song">
        {selectionMode && (
          <label className="batch-checkbox" aria-label={`选择${item.title}`}>
            <input type="checkbox" checked={selected} onChange={() => onSelect(item.id)} />
          </label>
        )}
        <button
          type="button"
          className="music-list-cover"
          onClick={() => onDetails(item.id)}
          aria-label={`查看${displayTitle}详情`}
        >
          <CoverImage
            key={cover}
            className="music-list-cover-image"
            src={cover}
            alt={`${item.title}封面`}
            placeholder={item.title.slice(0, 2)}
            framing={item.metadata || {}}
          />
        </button>
        <div className="music-list-info">
          <CollectionNumber id={item.id} />
          <button
            type="button"
            className="music-list-title"
            onClick={() => onDetails(item.id)}
            title={displayTitle}
          >
            {displayTitle}
          </button>
          <div className="music-list-artist">
            <span title={artist}>{artist}</span>
            {item.animeSong && <em>动漫歌曲</em>}
          </div>
          {credits && (
            <div className="music-list-credits" title={credits}>
              {credits}
            </div>
          )}
          <span className="music-list-mobile-album" title={album}>
            {album}
          </span>
        </div>
      </div>
      <span className="music-list-album" title={album}>
        {album}
      </span>
      <span
        className="music-list-score"
        aria-label={`个人评分${item.score ? `${item.score.toFixed(1)}分` : "未评"}`}
      >
        {item.score ? item.score.toFixed(1) : "—"}
      </span>
      <span className="music-list-duration" title={item.metadata?.duration || "时长未记录"}>
        {item.metadata?.duration || "—"}
      </span>
      <button
        type="button"
        className="music-list-detail"
        onClick={() => onDetails(item.id)}
        aria-label={`查看${displayTitle}详情`}
      >
        详情
      </button>
    </article>
  );
});

export function MusicShelves({
  groups,
  titleMode,
  onDetails,
  onRate,
  selectionMode,
  selectedIds,
  onSelect,
}: {
  groups: ReturnType<typeof musicShelfPage>;
  titleMode: string;
  onDetails: (id: number) => void;
  onRate: (id: number, score: number) => void;
  selectionMode: boolean;
  selectedIds: Set<number>;
  onSelect: (id: number) => void;
}) {
  return (
    <div className="music-shelves">
      {groups.map((group) => (
        <section key={group.label} className="music-shelf" aria-label={`${group.label} 陈列架`}>
          <div className="music-shelf-head">
            <h3>{group.label}</h3>
            <span>{group.total} 首</span>
          </div>
          <div className="music-shelf-board">
            <div className="anime-grid music-record-grid">
              {group.items.map((item) => (
                <MusicCard
                  key={item.id}
                  item={item}
                  titleMode={titleMode}
                  onDetails={onDetails}
                  onRate={onRate}
                  selectionMode={selectionMode}
                  selected={selectionMode && selectedIds.has(item.id)}
                  onSelect={onSelect}
                />
              ))}
            </div>
          </div>
        </section>
      ))}
    </div>
  );
}
