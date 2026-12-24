import type { Anime, MediaImage } from "./tracker-types";
// @ts-expect-error Node's native TypeScript tests require the explicit extension.
import { mediaImageUrl, normalizeMediaImages } from "./tracker-types.ts";
// @ts-expect-error Node's native TypeScript tests require the explicit extension.
import { COLLECTION_PAGE_SIZE } from "./collection-page.ts";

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

// Keep short sets together across pages without leaving a sparse page for a large album.
export function galleryPageStarts(entries: GalleryPhoto[]) {
  const starts = [0];
  let end = COLLECTION_PAGE_SIZE;
  while (end < entries.length) {
    const next = entries[end];
    if (next.count <= 12) end -= next.position;
    starts.push(end);
    end += COLLECTION_PAGE_SIZE;
  }
  return starts;
}

// At most 60 photos. Prefer breaks between works, but allow long sets to
// wrap instead of shrinking them to an unreadable row on a narrow screen.
export function gallerySizes(ratios: number[], width: number, gap: number, groups?: number[]) {
  if (width <= 0) return ratios.map(() => ({ width: 0, height: 0 }));
  const target = width < 600 ? Math.min(185, width * .48) : Math.min(285, width * .26);
  // Leave room for the work number and, on narrow portraits, a second
  // line for the position in the set. Keep the image's original ratio.
  const minimumHeights = ratios.map((ratio, index) => {
    const digits = String(groups?.[index] ?? "").length;
    return Math.max(88, Math.max(68, 24 + digits * 7) / ratio);
  });
  const best: { end: number; height: number; cost: number }[] = [];
  for (let i = ratios.length - 1; i >= 0; i--) {
    let sum = 0, minimum = 0;
    for (let end = i + 1; end <= ratios.length; end++) {
      sum += ratios[end - 1];
      minimum = Math.max(minimum, minimumHeights[end - 1]);
      const height = (width - (end - i - 1) * gap) / sum;
      if (end > i + 1 && height < minimum) break;
      const splitsSet = groups && end < ratios.length && groups[end - 1] === groups[end];
      const cost = Math.log(height / target) ** 2 + (splitsSet ? .35 : 0) + (best[end]?.cost ?? 0);
      if (!best[i] || cost < best[i].cost) best[i] = { end, height, cost };
    }
  }
  const sizes: { width: number; height: number }[] = [];
  for (let start = 0; start < ratios.length; start = best[start].end) {
    const { end, height: fitted } = best[start];
    const height = start === 0 && end === ratios.length ? Math.min(Math.max(target, ...minimumHeights), fitted) : fitted;
    for (let i = start; i < end; i++) {
      sizes.push({ width: Math.floor(height * ratios[i] * 64) / 64, height });
    }
  }
  return sizes;
}
