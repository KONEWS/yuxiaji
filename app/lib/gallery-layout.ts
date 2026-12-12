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
  const albums: GalleryPhoto[] = [];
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
      if (!image || image.isCover) albums.push(photo);
      if (image) photos.push(photo);
    }
  }
  return { photos, albums, wall };
}

// Keep reading order left to right. Choose the row break closest to the target
// height and leave an incomplete last row at its natural size.
export function gallerySizes(ratios: number[], width: number, gap: number) {
  const target = width < 600 ? Math.min(185, width * .48) : Math.min(285, width * .26);
  const sizes: { width: number; height: number }[] = [];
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
    if (end === ratios.length) height = Math.min(height, target);
    for (let i = start; i < end; i++) {
      sizes.push({ width: Math.floor(height * ratios[i] * 64) / 64, height });
    }
    start = end;
  }
  return sizes;
}
