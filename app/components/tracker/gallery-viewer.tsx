"use client";

import { type ComponentProps, useLayoutEffect, useRef, useState } from "react";
import { DetailDrawer } from "./lazy-dialogs";
import { LazyPanel } from "./lazy-panel";
import type { Anime } from "../../lib/tracker-types";
import { refreshGalleryGroup, type GalleryPhoto } from "../../lib/gallery-layout";
import { previewUrl } from "../../lib/gallery-previews";
import type { SubtypeLabels } from "../../lib/constants";

function sourceLink(value?: string) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url : null;
  } catch { return null; }
}

function PhotoDetails({ photo, labels, resolution, edit }: {
  photo: GalleryPhoto;
  labels: SubtypeLabels;
  resolution: string;
  edit: () => void;
}) {
  const { item, title, image, count, position } = photo;
  const sources = [
    sourceLink(image?.sourceUrl), sourceLink(item.sourceUrl), sourceLink(item.twitterSource),
    item.pixivPid && /^\d+$/.test(item.pixivPid) ? sourceLink(`https://www.pixiv.net/artworks/${item.pixivPid}`) : null,
  ].filter((url, i, all): url is URL => !!url && all.findIndex(entry => entry?.href === url.href) === i);
  const subtitle = title === item.title ? item.jp : item.title;
  return <aside className="photo-details" aria-label="图片详情">
    <div className="photo-heading">
      <div><h2>{title}</h2>{subtitle && subtitle !== title && <p>{subtitle}</p>}</div>
      <button type="button" onClick={edit}>编辑作品</button>
    </div>
    <dl>
      {item.author && <div><dt>作者</dt><dd>{item.author}</dd></div>}
      <div><dt>类型</dt><dd>{labels[item.visualSubtype || "other"] || "画廊"}</dd></div>
      {resolution && <div><dt>展示尺寸</dt><dd>{resolution} px</dd></div>}
      {count > 1 && <div><dt>组内位置</dt><dd>第 {position + 1} 张，共 {count} 张{image?.isCover && " · 封面"}</dd></div>}
      {item.collection && <div><dt>合集</dt><dd>{item.collection}</dd></div>}
      {item.score ? <div><dt>个人评分</dt><dd>{item.score} / 10</dd></div> : null}
    </dl>
    {item.tags.length > 0 && <div className="photo-tags">{item.tags.map(tag => <span key={tag}>#{tag}</span>)}</div>}
    {item.metadata?.overview && <p className="photo-overview">{item.metadata.overview}</p>}
    {sources.length > 0 && <div className="photo-sources"><h3>来源</h3>
      {sources.map(url => <a href={url.href} key={url.href} target="_blank" rel="noopener noreferrer">{url.host} ↗</a>)}
    </div>}
    {item.note && item.note !== "手动加入月下集" && <details><summary>私人备注</summary><p>{item.note}</p></details>}
  </aside>;
}

export type GalleryEditor = Pick<ComponentProps<typeof DetailDrawer>,
  "collections" | "remove" | "uploadImage" | "imageUploading" | "visualSubtypeLabels" | "videoSubtypeLabels" | "syncSettings"
> & {
  titleMode: string;
  load: (id: number) => Promise<Anime | undefined>;
  save: (item: Anime, original?: Anime) => Promise<Anime>;
  discard: (id: number) => void;
};

type ViewerProps = {
  labels: SubtypeLabels;
  initialDetails: boolean;
  photos: GalleryPhoto[];
  initialIndex: number;
  close: () => void;
  editor: GalleryEditor;
};

export function GalleryViewer({ photos: initialPhotos, initialIndex, initialDetails, labels, close, editor }: ViewerProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const dragged = useRef(false);
  const image = useRef<HTMLImageElement>(null);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const currentThumb = useRef<HTMLButtonElement>(null);
  const [details, setDetails] = useState(() => initialDetails || window.matchMedia("(min-width: 1050px)").matches);
  const [size, setSize] = useState<{ src: string; value: string } | null>(null);
  const [editing, setEditing] = useState<{ item?: Anime; error?: string } | null>(null);
  const editRequest = useRef(0);
  const [photos, setPhotos] = useState(initialPhotos);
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

  useLayoutEffect(() => {
    currentThumb.current?.scrollIntoView({ block: "nearest", inline: "center", behavior: "instant" });
  }, [index, details]);

  async function edit() {
    const request = ++editRequest.current;
    setEditing({});
    try {
      const current = await editor.load(item.id);
      if (request !== editRequest.current) return;
      if (current?.mediaType !== "visual") throw new Error("作品类型已变化，请刷新画廊。");
      setEditing({ item: current });
    } catch (error) {
      if (request === editRequest.current) setEditing({ error: error instanceof Error ? error.message : "读取作品失败，请重试。" });
    }
  }

  function finish(updated?: Anime) {
    editRequest.current++;
    setEditing(null);
    if (updated) {
      const next = refreshGalleryGroup(photos, index, updated, editor.titleMode);
      if (!next) return close();
      setPhotos(next.photos);
      setIndex(next.index);
      if (next.photos[next.index].src !== src) setZoomed(false);
    }
    requestAnimationFrame(() => dialog.current?.querySelector<HTMLButtonElement>(".photo-heading button")?.focus({ preventScroll: true }));
  }

  function cancel() {
    if (editing?.item) editor.discard(item.id);
    finish(editing?.item);
  }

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

  return <dialog ref={dialog} className={details ? "gallery-viewer with-details" : "gallery-viewer"} aria-label="画廊大图"
    onCancel={(event) => { event.preventDefault(); if (!editing) close(); else if (!editing.item) cancel(); }}
    onKeyDown={(event) => {
      if (editing) return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      show(index + (event.key === "ArrowRight" ? 1 : -1));
    }}>
    <header className="viewer-bar" inert={!!editing}>
      <div className="viewer-title" aria-live="polite">
        <strong>{details ? "画廊" : title}</strong>
        <small>{!details && item.author && `${item.author} · `}{index + 1} / {photos.length}</small>
      </div>
      <button type="button" aria-label="切换两倍放大" aria-pressed={zoomed} disabled={broken} onClick={() => setZoomed(!zoomed)}>{zoomed ? "还原" : "2×"}</button>
      <button type="button" aria-expanded={details} onClick={() => setDetails(!details)}>详情</button>
      <button type="button" className="viewer-close" aria-label="关闭大图" onClick={close}>×</button>
    </header>
    <div inert={!!editing} className="viewer-stage" ref={stage}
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
      {broken ? <p role="status">大图加载失败 <button type="button" onClick={() => setFailed("")}>重新加载</button></p> :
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
          <img ref={image} key={src} src={src} alt={title} draggable={false} referrerPolicy="no-referrer"
            onLoad={({ currentTarget }) => setSize({ src, value: `${currentTarget.naturalWidth} × ${currentTarget.naturalHeight}` })}
            onError={() => setFailed(src)} />
        </button>}
    </div>
    <nav inert={!!editing} className="viewer-tools" aria-label="图片导航">
      <button type="button" aria-label="上一张" disabled={index === 0} onClick={() => show(index - 1)}>‹</button>
      {count > 1 ? <div className="viewer-strip" role="group" aria-label="同组图片">
        {photos.slice(index - position, index - position + count).map(entry =>
          <button type="button" key={entry.id} ref={entry === photo ? currentThumb : undefined}
            aria-current={entry === photo ? "true" : undefined}
            aria-label={`查看组内第 ${entry.position + 1} 张`} onClick={() => show(entry.viewerIndex)}>
            <img src={previewUrl(entry.src)} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer"
              onError={event => {
                if (event.currentTarget.getAttribute("src") !== entry.src) event.currentTarget.src = entry.src;
              }} />
          </button>)}
      </div> : <span>单图作品</span>}
      <button type="button" aria-label="下一张" disabled={index === photos.length - 1} onClick={() => show(index + 1)}>›</button>
    </nav>
    {details && <div className="photo-stack">
      <div className="photo-info" inert={!!editing}>
        <PhotoDetails key={item.id} photo={photo} labels={labels} edit={edit}
          resolution={!broken && size?.src === src ? size.value : ""} />
      </div>
      {editing && <div className="photo-editor">
        {editing.item ? <LazyPanel close={cancel}>
          <DetailDrawer {...editor} embedded item={editing.item} close={cancel}
            remove={(id) => { editor.remove(id); close(); }}
            save={async (updated, original) => finish(await editor.save(updated, original))} />
        </LazyPanel> : <div className="photo-heading">
          <p role={editing.error ? "alert" : "status"}>{editing.error || "正在读取作品…"}</p>
          <button type="button" onClick={cancel}>返回详情</button>
        </div>}
      </div>}
    </div>}
  </dialog>;
}
