"use client";

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { galleryPageStarts, gallerySizes, type GalleryPhoto } from "../../lib/gallery-layout";
import { collectionNumber } from "../../lib/collection-number";
import { canPrefetchGallery, prefetchGallery, prepareWall, previewUrl, retainNextGalleryPage, wallSnapshot } from "../../lib/gallery-previews";
import type { SubtypeLabels } from "../../lib/constants";
import { CollectionNumber } from "./common";
import { CollectionPager, useCollectionPage } from "./collection-pager";
import { DetailDrawer } from "./lazy-dialogs";
import { GalleryImage } from "./gallery-image";
import { GalleryViewer, type GalleryEditor } from "./gallery-viewer";

type GalleryProps = {
  pageSignature: string;
  ready: boolean;
  editor: GalleryEditor;
  entries: GalleryPhoto[];
  photos: GalleryPhoto[];
  labels: SubtypeLabels;
  onDetails: (id: number) => void;
  selectionMode: boolean;
  selectedIds: Set<number>;
  onSelect: (id: number) => void;
};

function WallPicture({ photo, label, selected, initialAttempt, onClick }: {
  photo: GalleryPhoto; label: string; selected?: boolean; initialAttempt: number; onClick: () => void;
}) {
  const [attempt, setAttempt] = useState(initialAttempt);
  const { src, title, count, position } = photo;
  const retry = attempt >= 2 && selected === undefined;
  return <button type="button" className={retry ? "gallery-picture is-failed" : "gallery-picture"}
    aria-label={selected !== undefined ? `选择整件作品 ${label}` : retry ? `重新加载 ${label}` : src ? `查看 ${label}` : `编辑 ${label}`}
    aria-pressed={selected} onClick={retry ? () => setAttempt(0) : onClick}>
    {!src ? <span className="gallery-missing">{title} · 添加图片</span> :
      attempt >= 2 ? <span className="gallery-missing">{retry ? "加载失败，点此重试" : "图片加载失败"}</span> :
      <GalleryImage key={attempt} src={attempt ? src : previewUrl(src)} alt={title}
        decoding="async" referrerPolicy="no-referrer" onError={() => setAttempt(attempt + 1)} />}
    <span className="gallery-markers" aria-hidden="true">
      {selected !== undefined && <span className="gallery-check">{selected ? "✓" : ""}</span>}
      <CollectionNumber id={photo.item.id} onCover />
      {count > 1 && <span className="gallery-count">{position + 1} / {count}</span>}
    </span>
  </button>;
}

const GalleryTile = memo(function GalleryTile({ photo, size, attempt, selected, onSelect, onOpen }: {
  photo: GalleryPhoto;
  size: ReturnType<typeof gallerySizes>[number];
  attempt: number;
  selected?: boolean;
  onSelect: GalleryProps["onSelect"];
  onOpen: (photo: GalleryPhoto, details: boolean) => void;
}) {
  const { item, title, count, position, src } = photo;
  const label = `${title} ${collectionNumber(item.id)}${count > 1 ? ` 第 ${position + 1} 张` : ""}`;
  return <article className={`gallery-tile${selected ? " is-selected" : ""}`} style={size}>
    <WallPicture key={src} photo={photo} label={label} initialAttempt={attempt} selected={selected}
      onClick={() => selected === undefined ? onOpen(photo, false) : onSelect(item.id)} />
    {selected === undefined ? (
      <button type="button" className="gallery-caption" aria-label={`查看详情 ${label}`} onClick={() => onOpen(photo, true)}>
        <strong>{title}</strong><i aria-hidden="true">↗</i>
      </button>
    ) : <strong className="gallery-select-title">{title}</strong>}
  </article>;
});

export function GalleryGrid({ pageSignature, ready, editor, entries, photos, labels, onDetails, selectionMode, selectedIds, onSelect }: GalleryProps) {
  const starts = useMemo(() => galleryPageStarts(entries), [entries]);
  const { items, anchor, range, total, go } = useCollectionPage(entries, pageSignature, starts, ready && "gallery");
  const [viewer, setViewer] = useState<{ photos: GalleryPhoto[]; index: number; details: boolean } | null>(null);
  const open = useCallback((photo: GalleryPhoto, details: boolean) => {
    if (!photo.src) onDetails(photo.item.id);
    else setViewer({ photos, index: photo.viewerIndex, details });
  }, [onDetails, photos]);
  const [prepared, setPrepared] = useState<{ items: GalleryPhoto[]; sizes: ReturnType<typeof wallSnapshot> } | null>(null);
  const initial = useMemo(() => wallSnapshot(items), [items]);
  const warm = initial.every(tile => tile.loaded);
  useEffect(retainNextGalleryPage, []);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    // Commit one layout per page. Avoid exposing a half-loaded wall on a slow
    // connection, but let a few stragglers finish in their reserved spaces.
    let shown = false;
    let timer: number | undefined;
    const show = (finished = false) => {
      if (signal.aborted || shown) return;
      shown = true;
      setPrepared({ items, sizes: wallSnapshot(items, finished) });
    };
    async function prepare() {
      if (!warm) {
        timer = window.setTimeout(() => {
          const missing = wallSnapshot(items).filter(tile => !tile.loaded).length;
          if (missing <= Math.max(1, items.length * .05)) show();
          else timer = window.setTimeout(show, 2800);
        }, 1200);
        await prepareWall(items, signal);
        if (signal.aborted) return;
        clearTimeout(timer);
        show(true);
      }
      let running = false;
      const prefetch = async () => {
        if (running || !canPrefetchGallery()) return;
        running = true;
        try { await prefetchGallery(entries, starts, range.page, signal); }
        finally { running = false; }
      };
      document.addEventListener("visibilitychange", prefetch, { signal });
      void prefetch();
    }
    void prepare();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [entries, items, starts, range.page, warm]);

  useEffect(() => {
    if (canPrefetchGallery()) DetailDrawer.preload();
  }, []);
  const grid = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = grid.current!;
    // Rounding the wall up to an integer can wrap the last tile at fractional zoom.
    setWidth(element.getBoundingClientRect().width);
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const gap = width < 600 ? 7 : 12;
  const layout = warm ? initial : prepared?.items === items ? prepared.sizes : null;
  const sizes = useMemo(() => layout
    ? gallerySizes(layout.map(tile => tile.ratio), width, gap, items.map(photo => photo.item.id))
    : [], [layout, items, width, gap]);
  const pager = <CollectionPager numberSlots={width < 600 ? 7 : 9} range={range} total={total} go={go} />;
  return <>
    <div ref={anchor} tabIndex={-1} className="collection-page-anchor" />
    {pager}
    <div ref={grid} className="gallery-wall" style={{ gap }} aria-busy={!layout}>
      {!layout && items.length > 0 && <p role="status">正在准备图片…</p>}
      {layout && items.map((photo, index) =>
        <GalleryTile key={photo.id} photo={photo} size={sizes[index]} attempt={layout[index].attempt}
          selected={selectionMode ? selectedIds.has(photo.item.id) : undefined}
          onSelect={onSelect} onOpen={open} />
      )}
    </div>
    {pager}
    {viewer && <GalleryViewer photos={viewer.photos} initialIndex={viewer.index} initialDetails={viewer.details} labels={labels} close={() => setViewer(null)} editor={editor} />}
  </>;
}
