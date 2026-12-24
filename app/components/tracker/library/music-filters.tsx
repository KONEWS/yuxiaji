"use client";

import { useEffect, useMemo, useState } from "react";
import { RoundedSelect } from "../common";
import { groupMusicBy, type MusicGroupMode } from "../../../lib/music-shelves";
import type { MediaLibraryProps } from "./library-props";

const MUSIC_GROUP_MODES: [MusicGroupMode, string][] = [
  ["artist", "按歌手"],
  ["album", "按专辑"],
  ["year", "按年份"],
];

export function useMusicGroups(props: MediaLibraryProps) {
  const [musicGroupMode, setMusicGroupMode] = useState<MusicGroupMode>(() => {
    try {
      const stored = typeof window !== "undefined" ? window.localStorage.getItem("yuexiaji:music-group:v1") : null;
      return stored === "album" || stored === "year" ? stored : "artist";
    } catch {
      return "artist";
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem("yuexiaji:music-group:v1", musicGroupMode);
    } catch {
      /* storage unavailable */
    }
  }, [musicGroupMode]);

  const musicShelf = !props.numberSearch && props.activeMedia === "music" && props.musicLayout === "grid";
  const groups = useMemo(
    () => (musicShelf ? groupMusicBy(props.visibleAnime, musicGroupMode) : []),
    [musicShelf, props.visibleAnime, musicGroupMode],
  );
  const musicStats = useMemo(() => {
    if (props.activeMedia !== "music" || props.numberSearch) return null;
    const albums = new Set<string>();
    const artists = new Set<string>();
    const lyricists = new Set<string>();
    let total = 0,
      animeSongs = 0,
      scored = 0,
      sum = 0;
    for (const item of props.anime) {
      if (item.mediaType !== "music") continue;
      total++;
      if (item.musicAlbum) albums.add(item.musicAlbum);
      if (item.musicArtist) artists.add(item.musicArtist);
      if (item.lyricist) lyricists.add(item.lyricist);
      if (item.animeSong) animeSongs++;
      if (item.score && item.score > 0) {
        scored++;
        sum += item.score;
      }
    }
    const sorted = (values: Set<string>) => [...values].sort((a, b) => a.localeCompare(b, "zh-CN"));
    return {
      total,
      animeSongs,
      average: scored ? sum / scored : null,
      albums: sorted(albums),
      artists: sorted(artists),
      lyricists: sorted(lyricists),
    };
  }, [props.activeMedia, props.anime, props.numberSearch]);
  return { musicGroupMode, setMusicGroupMode, musicShelf, groups, musicStats };
}

export function MusicFilters({
  library: props,
  music,
}: {
  library: MediaLibraryProps;
  music: ReturnType<typeof useMusicGroups>;
}) {
  const { musicGroupMode, setMusicGroupMode, musicShelf, musicStats } = music;
  return (
    <>
      {musicStats && (
        <div className="music-filter-bar">
          <RoundedSelect
            value={props.musicAlbum}
            onChange={props.setMusicAlbum}
            options={[
              { value: "all", label: "全部专辑" },
              ...musicStats.albums.map((album) => ({ value: album, label: album })),
            ]}
            ariaLabel="按专辑筛选"
          />
          <RoundedSelect
            value={props.musicArtist}
            onChange={props.setMusicArtist}
            options={[
              { value: "all", label: "全部歌手" },
              ...musicStats.artists.map((artist) => ({ value: artist, label: artist })),
            ]}
            ariaLabel="按歌手筛选"
          />
          <RoundedSelect
            value={props.musicLyricist}
            onChange={props.setMusicLyricist}
            options={[
              { value: "all", label: "全部作词" },
              ...musicStats.lyricists.map((lyricist) => ({ value: lyricist, label: lyricist })),
            ]}
            ariaLabel="按作词筛选"
          />
          <label className={props.animeSongsOnly ? "active" : ""}>
            <input
              type="checkbox"
              checked={props.animeSongsOnly}
              onChange={(event) => props.setAnimeSongsOnly(event.target.checked)}
            />
            动漫歌曲
          </label>
        </div>
      )}
      {musicStats && (
        <div className="music-showcase-bar">
          <dl className="music-stats" aria-label="音乐收藏统计">
            <div>
              <dt>歌曲</dt>
              <dd>
                {musicStats.total}
                <small> 首</small>
              </dd>
            </div>
            <div>
              <dt>歌手</dt>
              <dd>
                {musicStats.artists.length}
                <small> 位</small>
              </dd>
            </div>
            <div>
              <dt>动漫歌曲</dt>
              <dd>
                {musicStats.animeSongs}
                <small> 首</small>
              </dd>
            </div>
            <div>
              <dt>平均分</dt>
              <dd>{musicStats.average !== null ? musicStats.average.toFixed(1) : "—"}</dd>
            </div>
          </dl>
          {musicShelf && (
            <div className="music-group-control">
              <span className="music-group-label">陈列分组</span>
              <div className="music-group-tabs yuehua-segments" role="group" aria-label="音乐陈列分组">
                {MUSIC_GROUP_MODES.map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    className={musicGroupMode === mode ? "active" : ""}
                    aria-pressed={musicGroupMode === mode}
                    onClick={() => setMusicGroupMode(mode)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
}
