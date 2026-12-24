"use client";

import { type ComponentProps, type ComponentType, useLayoutEffect, useRef, useState } from "react";
import { CollectionNumber } from "./common";
import { DetailDrawer } from "./lazy-dialogs";
import { LazyPanel } from "./lazy-panel";
import type { Anime } from "../../lib/tracker-types";
import { ClientApiError } from "../../lib/client/http";
import { refreshGalleryGroup, type GalleryPhoto } from "../../lib/gallery-layout";
import { checkGalleryEdit, type GalleryCheck, type GalleryLoader } from "../../lib/gallery-edit";
import { GalleryImage } from "./gallery-image";
import { previewUrl } from "../../lib/gallery-previews";
import type { SubtypeLabels } from "../../lib/constants";

function sourceLink(value?: string) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url : null;
  } catch { return null; }
}

function PhotoDetails({ photo, labels, resolution, edit, pending }: {
  photo: GalleryPhoto;
  labels: SubtypeLabels;
  resolution: string;
  pending: boolean;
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
      <button type="button" disabled={pending} onClick={edit}>编辑作品</button>
    </div>
    <dl>
      {item.author && <div><dt>作者</dt><dd>{item.author}</dd></div>}
      <div><dt>类型</dt><dd>{labels[item.visualSubtype || "other"] || "画廊"}</dd></div>
      {resolution && <div><dt>展示尺寸</dt><dd>{resolution} px</dd></div>}
      {count > 1 && <div><dt>组内位置</dt><dd>第 {position + 1} 张，共 {count} 张{image?.isCover && " · 封面"}</dd></div>}
      {item.collection && <div><dt>合集</dt><dd>{item.collection}</dd></div>}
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
  "collections" | "onStorageChange" | "remove" | "uploadImage" | "imageUploading" | "visualSubtypeLabels" | "videoSubtypeLabels" | "syncSettings"
> & {
  titleMode: string;
  pending: (id: number) => boolean;
  load: GalleryLoader;
  save: (item: Anime, original?: Anime) => Promise<Anime>;
  discard: (id: number) => void;
};

type ViewerProps = {
  Drawer?: ComponentType<ComponentProps<typeof DetailDrawer>>;
  labels: SubtypeLabels;
  initialDetails: boolean;
  photos: GalleryPhoto[];
  initialIndex: number;
  close: () => void;
  editor: GalleryEditor;
};

export function GalleryViewer({ Drawer = DetailDrawer, photos: initialPhotos, initialIndex, initialDetails, labels, close, editor }: ViewerProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const dragged = useRef(false);
  const image = useRef<HTMLImageElement>(null);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const currentThumb = useRef<HTMLButtonElement>(null);
  const [details, setDetails] = useState(() => initialDetails || window.matchMedia("(min-width: 1050px)").matches);
  const [size, setSize] = useState<{ src: string; value: string } | null>(null);
  const [editing, setEditing] = useState<GalleryCheck | null>(null);
  const editRequest = useRef<AbortController | null>(null);
  const viewerGuard = useRef<(() => boolean) | null>(null);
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
    return () => { editRequest.current?.abort(); element.close(); };
  }, []);

  useLayoutEffect(() => {
    currentThumb.current?.scrollIntoView({ block: "nearest", inline: "center", behavior: "instant" });
  }, [index, details]);

  async function edit() {
    editRequest.current?.abort();
    const request = new AbortController();
    editRequest.current = request;
    setEditing({ status: "checking" });
    const result = await checkGalleryEdit(item, editor.load, request.signal);
    if (result && !request.signal.aborted) setEditing(result);
  }

  function exitViewer() {
    if (viewerGuard.current && !viewerGuard.current()) return;
    editRequest.current?.abort();
    if (editing) editor.discard(item.id);
    close();
  }

  function finish(updated?: Anime) {
    editRequest.current?.abort();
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
    editor.discard(item.id);
    finish(editing && "latest" in editing ? editing.latest : undefined);
  }

  async function save(updated: Anime, original?: Anime) {
    try {
      finish(await editor.save(updated, original));
    } catch (error) {
      if (!(error instanceof ClientApiError) || error.code !== "media_conflict") throw error;
      // Only drop the rejected queue entry. Keep the open drawer and its draft.
      editor.discard(item.id);
      setEditing({ status: "error", message: "保存时作品版本冲突，草稿已保留。" });
    }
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
    onCancel={(event) => { event.preventDefault(); exitViewer(); }}
    onKeyDown={(event) => {
      if (editing) return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      show(index + (event.key === "ArrowRight" ? 1 : -1));
    }}>
    <header className="viewer-bar">
      <div className="viewer-title" aria-live="polite">
        <strong>{details ? "画廊" : title}</strong>
        <small><CollectionNumber id={item.id} /> · {index + 1} / {photos.length}{!details && item.author && ` · ${item.author}`}</small>
      </div>
      <button type="button" aria-label="切换两倍放大" aria-pressed={zoomed} disabled={broken || !!editing} onClick={() => setZoomed(!zoomed)}>{zoomed ? "还原" : "2×"}</button>
      <button type="button" disabled={!!editing} aria-expanded={details} onClick={() => setDetails(!details)}>详情</button>
      <button type="button" className="viewer-close" aria-label="关闭大图" onClick={exitViewer}>×</button>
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
          <GalleryImage imageRef={image} key={src} src={src} alt={title} draggable={false} referrerPolicy="no-referrer"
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
            <GalleryImage src={previewUrl(entry.src)} fallback={entry.src} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" />
          </button>)}
      </div> : <span>单图作品</span>}
      <button type="button" aria-label="下一张" disabled={index === photos.length - 1} onClick={() => show(index + 1)}>›</button>
    </nav>
    {details && <div className="photo-stack">
      <div className="photo-info" inert={!!editing}>
        <PhotoDetails key={item.id} photo={photo} labels={labels} edit={edit} pending={editor.pending(item.id)}
          resolution={!broken && size?.src === src ? size.value : ""} />
      </div>
      {editing && <div className="photo-editor">
        <LazyPanel close={cancel} fallback={<div className="photo-heading"><button type="button" onClick={cancel}>取消编辑</button></div>}>
          <Drawer {...editor} onStorageChange={(id, storageLinks) => {
            editor.onStorageChange(id, storageLinks);
            setEditing(current => current && "latest" in current && current.latest.id === id
              ? { ...current, latest: { ...current.latest, storageLinks } } : current);
          }} embedded item={item} close={cancel} viewerGuard={viewerGuard} galleryCheck={editing} retryCheck={edit}
            remove={(id) => { editor.remove(id); close(); }}
            save={save} />
        </LazyPanel>
      </div>}
    </div>}
  </dialog>;
}
