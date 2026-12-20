import type { Anime, MediaImage } from "./tracker-types";
// @ts-expect-error Node's native TypeScript tests require the explicit extension.
import { mediaImageUrl, normalizeMediaImages } from "./tracker-types.ts";

export type GalleryPhoto = {
  id: string;
  item: Anime;
  image?: MediaImage;
  src: string;
  title: string;
  position: number;
  count: number;
  viewerIndex: number;
};

export function galleryCollection(items: Anime[], titleMode: string) {
  const photos: GalleryPhoto[] = [];
  const wall: GalleryPhoto[] = [];
  for (const item of items) {
    const images = normalizeMediaImages(item.images, item.thumbnail);
    const title = titleMode === "jp" && item.jp ? item.jp : item.title;
    // Keep empty records reachable for editing, but skip them when flipping through photos.
    for (const [position, image] of (images.length ? images : [undefined]).entries()) {
      const photo = {
        id: `${item.id}:${position}`, item, image, title, position, count: images.length,
        src: mediaImageUrl(image), viewerIndex: image ? photos.length : -1,
      };
      wall.push(photo);
      if (image) photos.push(photo);
    }
  }
  return { photos, wall };
}

// Refresh only the edited group so a change in wall sorting doesn't move the viewer.
export function refreshGalleryGroup(photos: GalleryPhoto[], index: number, item: Anime, titleMode: string) {
  const current = photos[index];
  const start = index - current.position;
  const group = galleryCollection([item], titleMode).photos;
  if (!group.length || item.mediaType !== "visual") return null;
  const match = group.findIndex(photo => photo.src === current.src);
  const next = [...photos.slice(0, start), ...group, ...photos.slice(start + current.count)];
  return {
    photos: next.map((photo, viewerIndex) => photo.viewerIndex === viewerIndex ? photo : { ...photo, viewerIndex }),
    index: start + (match === -1 ? Math.min(current.position, group.length - 1) : match),
  };
}

type GalleryRow = { end: number; height: number };

// Pick contiguous, full-width rows with the least total squared height error.
// Each suffix reuses the best breaks already found for the images after it.
function balanceTail(ratios: number[], start: number, width: number, gap: number, target: number) {
  const best: (GalleryRow & { cost: number })[] = [];
  for (let i = ratios.length - 1; i >= start; i--) {
    let sum = 0;
    for (let end = i + 1; end <= ratios.length; end++) {
      sum += ratios[end - 1];
      const height = (width - (end - i - 1) * gap) / sum;
      if (height <= 0) break;
      const cost = (height - target) ** 2 + (best[end]?.cost ?? 0);
      if (!best[i] || cost < best[i].cost) best[i] = { end, height, cost };
    }
  }
  const rows: GalleryRow[] = [];
  for (let i = start; i < ratios.length; i = best[i].end) rows.push(best[i]);
  return rows;
}

export function gallerySizes(ratios: number[], width: number, gap: number) {
  const target = width < 600 ? Math.min(185, width * .48) : Math.min(285, width * .26);
  const rows: GalleryRow[] = [];
  let start = 0;
  while (start < ratios.length) {
    let end = start + 1;
    let sum = ratios[start];
    let height = width / sum;
    while (height > target && end < ratios.length) {
      const next = (width - (end - start) * gap) / (sum + ratios[end]);
      if (next <= 0 || (next < target && target - next > height - target)) break;
      sum += ratios[end++];
      height = next;
    }
    rows.push({ end, height });
    start = end;
  }

  const last = rows.at(-1);
  if (last && last.height > target) {
    if (rows.length === 1) {
      // A sparse single-row result has no neighbors to borrow from.
      last.height = target;
    } else {
      // Only revisit the last three rows so lazy loads don't shift earlier rows.
      rows.splice(-3);
      rows.push(...balanceTail(ratios, rows.at(-1)?.end ?? 0, width, gap, target));
    }
  }

  const sizes: { width: number; height: number }[] = [];
  start = 0;
  for (const { end, height } of rows) {
    for (let i = start; i < end; i++) {
      sizes.push({ width: Math.floor(height * ratios[i] * 64) / 64, height });
    }
    start = end;
  }
  return sizes;
}
