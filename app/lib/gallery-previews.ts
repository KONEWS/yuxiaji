import type { GalleryPhoto } from "./gallery-layout";
// @ts-expect-error Node's native TypeScript tests require the explicit extension.
import { COLLECTION_PAGE_SIZE } from "./collection-page.ts";

// Keep the current and next wall in memory. The browser's private HTTP cache
// can still satisfy older pages without keeping their decoded pixels alive.
const ready = new Map<string, { ratio: number; fallback: boolean; image?: HTMLImageElement }>();
const pending = new Map<string, Promise<void>>();

export function previewUrl(src: string) {
  return /^\/api\/media-assets\?v=[\w-]+$/.test(src) ? src + "&preview=wall" : src;
}

export function canPrefetchGallery() {
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  return !connection?.saveData && !document.hidden;
}

export function wallSnapshot(items: GalleryPhoto[], finished = false) {
  return items.map(({ src, image }) => {
    const decoded = ready.get(src);
    const ratio = decoded?.ratio ?? (image?.width && image.height ? image.width / image.height : 1);
    const attempt = decoded?.fallback ? 1 : finished && src && !decoded ? 2 : 0;
    return { loaded: !src || !!decoded, attempt, ratio: Math.max(.4, Math.min(3, ratio)) };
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

export async function prepareWall(items: GalleryPhoto[], signal: AbortSignal, background = false) {
  let next = 0;
  async function load() {
    while (!signal.aborted && next < items.length) {
      const { src } = items[next++];
      // Don't contact arbitrary third-party hosts before the user opens that page.
      if (!src || (background && previewUrl(src) === src)) continue;
      await loadPreview(src, background);
      if (!background && !signal.aborted && !ready.has(src) && previewUrl(src) !== src) {
        await loadPreview(src, false, true);
      }
    }
  }
  await Promise.all(Array.from({ length: background ? 5 : 10 }, load));
}
