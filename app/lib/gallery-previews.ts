import type { GalleryPhoto } from "./gallery-layout";
// @ts-expect-error Node's native TypeScript tests require the explicit extension.
import { COLLECTION_PAGE_SIZE } from "./collection-page.ts";

// The mounted wall holds its own images. Keep at most two pages of decoded
// previews for navigation, and only URLs for the more distant HTTP cache.
const ready = new Map<string, { ratio: number; fallback: boolean; image?: HTMLImageElement }>();
const pending = new Map<string, Promise<void>>();
const downloaded = new Set<string>();
const downloading = new Set<string>();

export function previewUrl(src: string) {
  return /^\/api\/media-assets\?v=[\w-]+$/.test(src) ? src + "&preview=wall" : src;
}

export function canPrefetchGallery(distant = false) {
  const connection = (navigator as Navigator & {
    connection?: { saveData?: boolean; type?: string; effectiveType?: string };
  }).connection;
  if (connection?.saveData || document.hidden) return false;
  return !distant || (connection?.type !== "cellular" && !["slow-2g", "2g", "3g"].includes(connection?.effectiveType ?? ""));
}

export function wallSnapshot(items: GalleryPhoto[], finished = false) {
  return items.map(({ src, image }) => {
    const decoded = ready.get(src);
    const ratio = decoded?.ratio ?? (image?.width && image.height ? image.width / image.height : 1);
    const attempt = decoded?.fallback ? 1 : finished && src && !decoded ? 2 : 0;
    return { loaded: !src || !!decoded, attempt, ratio: Math.max(.4, Math.min(3, ratio)) };
  });
}

function rememberDownload(src: string) {
  downloaded.add(src);
  if (downloaded.size > 4096) downloaded.delete(downloaded.values().next().value!);
}

// Use the same image request mode as the wall, without decoding or retaining
// hundreds of offscreen images. A visible request can reuse the browser cache.
function downloadPreview(src: string) {
  if (downloaded.has(src) || downloading.has(src) || ready.has(src) || pending.has(src)) return;
  downloading.add(src);
  return new Promise<void>(resolve => {
    const image = new Image();
    image.referrerPolicy = "no-referrer";
    image.fetchPriority = "low";
    const finish = () => {
      clearTimeout(timeout);
      downloading.delete(src);
      image.onload = image.onerror = null;
      resolve();
    };
    const timeout = window.setTimeout(() => {
      finish();
      image.removeAttribute("src");
    }, 8000);
    image.onerror = finish;
    image.onload = () => { rememberDownload(src); finish(); };
    image.src = previewUrl(src);
  });
}

function loadPreview(src: string, background: boolean, fallback = false) {
  const cached = ready.get(src);
  if (cached) {
    // Revisiting a page should keep its images ahead of older offscreen pages.
    ready.delete(src);
    ready.set(src, cached);
    return;
  }
  const existing = pending.get(src);
  if (existing) return existing;
  const image = new Image();
  image.referrerPolicy = "no-referrer";
  image.fetchPriority = background ? "low" : "auto";
  image.src = fallback ? src : previewUrl(src);
  const timeout = window.setTimeout(() => image.removeAttribute("src"), 8000);
  const request = image.decode().then(() => {
    if (!image.naturalHeight) return;
    if (!fallback && previewUrl(src) !== src) rememberDownload(src);
    // Do not pin full-resolution fallbacks or large external images in memory.
    ready.set(src, {
      fallback,
      ratio: image.naturalWidth / image.naturalHeight,
      image: image.naturalWidth * image.naturalHeight <= 512 * 640 ? image : undefined,
    });
    if (ready.size > COLLECTION_PAGE_SIZE * 2) ready.delete(ready.keys().next().value!);
  }).catch(() => {
    // Do not cache failures. A visible tile can retry or use its display image.
  }).finally(() => {
    clearTimeout(timeout);
    pending.delete(src);
  });
  pending.set(src, request);
  return request;
}

export async function prepareWall(items: GalleryPhoto[], signal: AbortSignal, mode: "visible" | "near" | "distant" = "visible") {
  const background = mode !== "visible";
  let next = 0;
  async function load() {
    while (!signal.aborted && next < items.length) {
      if (background && !canPrefetchGallery(mode === "distant")) return;
      const { src } = items[next++];
      // Don't contact arbitrary third-party hosts before the user opens that page.
      if (!src || (background && previewUrl(src) === src)) continue;
      if (mode === "distant") {
        await downloadPreview(src);
        continue;
      }
      await loadPreview(src, background);
      if (!background && !signal.aborted && !ready.has(src) && previewUrl(src) !== src) {
        await loadPreview(src, false, true);
      }
    }
  }
  await Promise.all(Array.from({ length: background ? 5 : 10 }, load));
}

export async function prefetchGallery(entries: GalleryPhoto[], starts: number[], page: number, signal: AbortSignal) {
  const end = starts[page + 1] ?? entries.length;
  const nearEnd = starts[page + 3] ?? entries.length;
  await prepareWall(entries.slice(end, nearEnd), signal, "near");
  if (signal.aborted || !canPrefetchGallery(true)) return;
  // Continue past the next two pages even when the user stays on this page.
  // If they jumped ahead, fill any skipped pages last.
  await prepareWall(entries.slice(nearEnd), signal, "distant");
  if (!signal.aborted && page > 0) await prepareWall(entries.slice(0, starts[page]), signal, "distant");
}
