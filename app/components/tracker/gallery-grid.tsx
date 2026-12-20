"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { gallerySizes, type GalleryPhoto } from "../../lib/gallery-layout";
import type { SubtypeLabels } from "../../lib/constants";
import { CollectionPager, useCollectionPage } from "./collection-pager";
import { GalleryViewer, type GalleryEditor } from "./gallery-viewer";

type GalleryProps = {
  editor: GalleryEditor;
  entries: GalleryPhoto[];
  photos: GalleryPhoto[];
  labels: SubtypeLabels;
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

export function GalleryGrid({ editor, entries, photos, labels, onDetails, selectionMode, selectedIds, onSelect }: GalleryProps) {
  const { items, anchor, range, total, go } = useCollectionPage(entries);
  const [viewer, setViewer] = useState<{ photos: GalleryPhoto[]; index: number; details: boolean } | null>(null);
  const [measured, setMeasured] = useState<Map<string, number>>(() => new Map());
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
  const sizes = gallerySizes(items.map(({ image, src }) => {
    const ratio = measured.get(src) || (image?.width && image.height ? image.width / image.height : 1);
    return Math.max(.4, Math.min(3, ratio));
  }), width, gap);
  const pager = <CollectionPager numberSlots={width < 600 ? 7 : 9} range={range} total={total} go={go} />;
  return <>
    <div ref={anchor} tabIndex={-1} className="collection-page-anchor" />
    {pager}
    <div ref={grid} className="gallery-wall" style={{ gap }}>
      {items.map((photo, index) => {
        const { item, title, count, position, src } = photo;
        const selected = selectedIds.has(item.id);
        const open = (details: boolean) => {
          if (!src) onDetails(item.id);
          else setViewer({ photos, index: photo.viewerIndex, details });
        };
        const label = count > 1 ? `${title} 第 ${position + 1} 张` : title;
        return <article className={`gallery-tile${selected ? " is-selected" : ""}`} key={photo.id} style={sizes[index]}>
          <button type="button" className="gallery-picture"
            aria-label={selectionMode ? `选择整件作品 ${label}` : src ? `查看 ${label}` : `编辑 ${title}`}
            aria-pressed={selectionMode ? selected : undefined}
            onClick={() => {
              if (selectionMode) onSelect(item.id);
              else open(false);
            }}>
            {!src ? <span className="gallery-missing">{title} · 添加图片</span> :
              <WallImage key={src} photo={photo} measure={(ratio) => {
                setMeasured((current) => current.get(src) === ratio ? current : new Map(current).set(src, ratio));
              }} />}
            {count > 1 && <span className="gallery-count">{position + 1} / {count}</span>}
            {selectionMode && <span className="gallery-check">{selected ? "✓" : ""}</span>}
          </button>
          {!selectionMode && <button type="button" className="gallery-caption" aria-label={`查看详情 ${label}`} onClick={() => open(true)}>
            <strong>{title}</strong><i aria-hidden="true">↗</i>
          </button>}
          {selectionMode && <strong className="gallery-select-title">{title}</strong>}
        </article>;
      })}
    </div>
    {pager}
    {viewer && <GalleryViewer photos={viewer.photos} initialIndex={viewer.index} initialDetails={viewer.details} labels={labels} close={() => setViewer(null)} editor={editor} />}
  </>;
}
