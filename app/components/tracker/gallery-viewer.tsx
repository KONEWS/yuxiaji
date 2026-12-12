"use client";

import { useLayoutEffect, useRef, useState } from "react";
import type { GalleryPhoto } from "../../lib/gallery-layout";

type ViewerProps = {
  photos: GalleryPhoto[];
  initialIndex: number;
  close: () => void;
  onDetails: (id: number) => void;
};

export function GalleryViewer({ photos, initialIndex, close, onDetails }: ViewerProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const dragged = useRef(false);
  const image = useRef<HTMLImageElement>(null);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const [index, setIndex] = useState(initialIndex);
  const [zoomed, setZoomed] = useState(false);
  const [failed, setFailed] = useState("");
  const photo = photos[index];
  const { title, src, item, count, position } = photo;
  const broken = failed === src;
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  function show(next: number) {
    if (next < 0 || next >= photos.length || next === index) return;
    setZoomed(false);
    setIndex(next);
    stage.current?.scrollTo(0, 0);
  }

  // Limit panning to the scaled picture, especially for landscape art on phones.
  useLayoutEffect(() => {
    const box = stage.current!;
    const img = image.current;
    if (!img || !zoomed) return;
    const resize = () => {
      if (!img.naturalWidth || !img.naturalHeight) return;
      const scale = 2 * Math.min(box.clientWidth / img.naturalWidth, box.clientHeight / img.naturalHeight);
      box.style.setProperty("--zoom-width", `${scale * img.naturalWidth}px`);
      box.style.setProperty("--zoom-height", `${scale * img.naturalHeight}px`);
      box.scrollTo((box.scrollWidth - box.clientWidth) / 2, (box.scrollHeight - box.clientHeight) / 2);
    };
    const observer = new ResizeObserver(resize);
    observer.observe(box);
    img.addEventListener("load", resize);
    return () => {
      observer.disconnect();
      img.removeEventListener("load", resize);
    };
  }, [zoomed, src]);

  return <dialog ref={dialog} className="gallery-viewer" aria-label="画廊大图"
    onCancel={(event) => { event.preventDefault(); close(); }}
    onKeyDown={(event) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      show(index + (event.key === "ArrowRight" ? 1 : -1));
    }}>
    <div className="viewer-bar">
      <div className="viewer-title" aria-live="polite">
        <strong>{title}</strong>
        <small>{[item.author, count > 1 && `组内 ${position + 1} / ${count}`].filter(Boolean).join(" · ")}</small>
      </div>
      <button type="button" onClick={() => { close(); onDetails(item.id); }}>详情</button>
      <button type="button" className="viewer-close" aria-label="关闭大图" onClick={close}>×</button>
    </div>
    <div className="viewer-stage" ref={stage}
      onTouchStart={(event) => {
        const point = event.touches[0];
        touch.current = event.touches.length === 1 && !zoomed ? { x: point.clientX, y: point.clientY } : null;
      }}
      onTouchCancel={() => { touch.current = null; }}
      onTouchEnd={(event) => {
        const start = touch.current;
        touch.current = null;
        if (!start) return;
        const point = event.changedTouches[0];
        const dx = point.clientX - start.x;
        if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(point.clientY - start.y) * 1.5) {
          show(index + (dx < 0 ? 1 : -1));
        }
      }}>
      {broken ? <p role="status">图片加载失败，请在详情中检查图片地址。</p> :
        <button type="button" className={zoomed ? "viewer-image zoomed" : "viewer-image"}
          aria-label={zoomed ? "恢复完整图片" : "放大图片"}
          onPointerDown={(event) => {
            dragged.current = false;
            if (!zoomed || event.pointerType !== "mouse" || event.button !== 0) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            const box = stage.current!;
            drag.current = { x: event.clientX, y: event.clientY, left: box.scrollLeft, top: box.scrollTop };
          }}
          onPointerMove={(event) => {
            const start = drag.current;
            if (!start || !zoomed) return;
            const dx = event.clientX - start.x, dy = event.clientY - start.y;
            if (Math.hypot(dx, dy) > 4) dragged.current = true;
            if (dragged.current) stage.current?.scrollTo(start.left - dx, start.top - dy);
          }}
          onLostPointerCapture={() => { drag.current = null; }}
          onClick={(event) => { if (!dragged.current || event.detail === 0) setZoomed(!zoomed); }}>
          <img ref={image} key={src} src={src} alt={title} draggable={false} referrerPolicy="no-referrer" onError={() => setFailed(src)} />
        </button>}
    </div>
    <div className="viewer-tools">
      <button type="button" aria-label="上一张" disabled={index === 0} onClick={() => show(index - 1)}>‹</button>
      <span aria-live="polite">{index + 1} / {photos.length}</span>
      <button type="button" aria-label="下一张" disabled={index === photos.length - 1} onClick={() => show(index + 1)}>›</button>
      <button type="button" aria-label="切换两倍放大" aria-pressed={zoomed} disabled={broken} onClick={() => setZoomed(!zoomed)}>{zoomed ? "还原" : "2×"}</button>
    </div>
  </dialog>;
}
