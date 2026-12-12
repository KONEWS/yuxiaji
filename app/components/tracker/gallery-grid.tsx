"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { gallerySizes, type GalleryPhoto } from "../../lib/gallery-layout";
import type { VisualSubtypeLabels } from "../../lib/constants";
import { CoverImage } from "./common";
import { CollectionPager, useCollectionPage } from "./collection-pager";
import { GalleryViewer } from "./gallery-viewer";

export type GalleryMode = "wall" | "albums" | "list";

export function GalleryModes({ mode, change, selecting }: {
  mode: GalleryMode; change: (mode: GalleryMode) => void; selecting: boolean;
}) {
  return <div className="view-toggle gallery-modes" role="group" aria-label="画廊显示方式">
    {([["wall", "图片墙"], ["albums", "相册"], ["list", "列表"]] as const).map(([id, label]) =>
      <button type="button" key={id} className={mode === id ? "active" : ""} aria-pressed={mode === id}
        disabled={selecting && id === "wall"} onClick={() => change(id)}>{label}</button>)}
  </div>;
}

type GalleryProps = {
  entries: GalleryPhoto[];
  photos: GalleryPhoto[];
  albums: boolean;
  labels: VisualSubtypeLabels;
  onDetails: (id: number) => void;
  selectionMode: boolean;
  selectedIds: Set<number>;
  onSelect: (id: number) => void;
};

function WallImage({ photo, measure }: { photo: GalleryPhoto; measure: (ratio: number) => void }) {
  const [failed, setFailed] = useState(false);
  return failed ? <span className="gallery-missing">图片加载失败</span> :
    <img src={photo.src} alt={photo.title} loading="lazy" decoding="async" referrerPolicy="no-referrer"
      onError={() => setFailed(true)} onLoad={({ currentTarget }) => {
        if (currentTarget.naturalHeight) measure(currentTarget.naturalWidth / currentTarget.naturalHeight);
      }} />;
}

export function GalleryGrid({ entries, photos, albums, labels, onDetails, selectionMode, selectedIds, onSelect }: GalleryProps) {
  const { items, anchor, range, total, go } = useCollectionPage(entries, albums ? "albums" : "wall");
  const [viewer, setViewer] = useState<{ photos: GalleryPhoto[]; index: number } | null>(null);
  const [measured, setMeasured] = useState<Map<string, number>>(() => new Map());
  const grid = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = grid.current!;
    const update = () => setWidth(element.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const gap = width < 600 ? 7 : 12;
  const sizes = albums ? [] : gallerySizes(items.map(({ image, src }) => {
    const ratio = measured.get(src) || (image?.width && image.height ? image.width / image.height : 1);
    return Math.max(.4, Math.min(3, ratio));
  }), width, gap);
  const pager = <CollectionPager compact range={range} total={total} go={go} />;
  return <>
    <div ref={anchor} tabIndex={-1} className="collection-page-anchor" />
    {pager}
    <div ref={grid} className={albums ? "gallery-albums" : "gallery-wall"} style={{ gap }}>
      {items.map((photo, index) => {
        const { item, title, count, position, src } = photo;
        const selected = selectedIds.has(item.id);
        const detail = () => onDetails(item.id);
        const label = count > 1 ? `${title} 第 ${position + 1} 张` : title;
        const caption = [item.author, labels[item.visualSubtype || "other"], item.score && `★ ${item.score}`].filter(Boolean).join(" · ");
        return <article className={`gallery-tile${selected ? " is-selected" : ""}`} key={photo.id} style={sizes[index]}>
          <button type="button" className="gallery-picture"
            aria-label={selectionMode ? `选择作品 ${title}` : src ? `查看 ${label}` : `编辑 ${title}`}
            aria-pressed={selectionMode ? selected : undefined}
            onClick={() => {
              if (selectionMode) onSelect(item.id);
              else if (!src) detail();
              else setViewer({ photos, index: photo.viewerIndex });
            }}>
            {!src ? <span className="gallery-missing">{title} · 添加图片</span> : albums ?
              <CoverImage key={src} src={src} alt={title} className="gallery-cover" framing={item.metadata || {}} placeholder="图片加载失败" /> :
              <WallImage key={src} photo={photo} measure={(ratio) => {
                setMeasured((current) => current.get(src) === ratio ? current : new Map(current).set(src, ratio));
              }} />}
            {count > 1 && <span className="gallery-count">{albums ? `${count} 张` : `${position + 1} / ${count}`}</span>}
            {selectionMode && <span className="gallery-check">{selected ? "✓" : ""}</span>}
          </button>
          {!selectionMode && <button type="button" className="gallery-caption" aria-label={`查看详情 ${title}`} onClick={detail}>
            <span><strong>{title}</strong>{albums && <small>{caption}</small>}</span><i aria-hidden="true">↗</i>
          </button>}
          {selectionMode && <strong className="gallery-select-title">{title}</strong>}
        </article>;
      })}
    </div>
    {pager}
    {viewer && <GalleryViewer photos={viewer.photos} initialIndex={viewer.index} close={() => setViewer(null)} onDetails={onDetails} />}
  </>;
}
