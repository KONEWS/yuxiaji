import { COLLECTION_PAGE_SIZE } from "./collection-page.ts";

type Preview = {
  ratio: number;
  fallback: boolean;
  image?: HTMLImageElement;
  release?: () => void;
};

// This budget covers the offscreen warm-up pool. Mounted images have their
// own references, and the browser manages its own HTTP and decoding caches.
const homePixelBudget = 8 * 1024 * 1024; // roughly 32 MiB at four bytes per pixel
const maxPreviewPixels = 512 * 640;

export class GalleryPreviewPool {
  private readonly entries = new Map<string, Preview>();
  private pixels = 0;
  private retained = 0;
  private leading = new Set<string>();
  private browsing = false;

  // While the wall is open keep at most the approaching page ready. On
  // departure drop back to the smaller home budget immediately.
  openWall() {
    this.browsing = true;
    return () => {
      this.browsing = false;
      this.trim();
    };
  }

  // Keep the first rows of the approaching page ahead of the far end.
  prioritize(sources: string[]) {
    this.leading = new Set(sources.slice(0, 12));
  }

  get(src: string) {
    return this.entries.get(src);
  }

  has(src: string) {
    return this.entries.has(src);
  }

  touch(src: string) {
    const entry = this.entries.get(src);
    if (!entry) return false;
    this.entries.delete(src);
    this.entries.set(src, entry);
    return true;
  }

  private release(entry: Preview) {
    if (!entry.image) return;
    this.pixels -= entry.image.naturalWidth * entry.image.naturalHeight;
    this.retained--;
    entry.image = undefined;
    entry.release?.();
    entry.release = undefined;
  }

  // Preserve dimensions for layout even when the decoded bitmap is evicted.
  remember(src: string, fallback: boolean, image: HTMLImageElement, release?: () => void) {
    const previous = this.entries.get(src);
    if (previous) {
      this.release(previous);
      this.entries.delete(src);
    }
    const entry: Preview = { ratio: image.naturalWidth / image.naturalHeight, fallback };
    this.entries.set(src, entry);
    if (this.entries.size > COLLECTION_PAGE_SIZE * 4) {
      const [oldest, value] = this.entries.entries().next().value!;
      this.release(value);
      this.entries.delete(oldest);
    }
    const pixels = image.naturalWidth * image.naturalHeight;
    if (pixels > maxPreviewPixels) {
      release?.();
      return;
    }
    this.pixels += pixels;
    this.retained++;
    entry.image = image;
    entry.release = release;
    this.trim();
  }

  private trim() {
    const budget = this.browsing ? maxPreviewPixels * COLLECTION_PAGE_SIZE : homePixelBudget;
    if (this.pixels <= budget && this.retained <= COLLECTION_PAGE_SIZE) return;
    // Even at the maximum preview size the first 12 fit in the home budget.
    for (const [key, value] of this.entries) {
      if (!value.image || this.leading.has(key)) continue;
      this.release(value);
      if (this.pixels <= budget && this.retained <= COLLECTION_PAGE_SIZE) break;
    }
  }

  clear(target: string) {
    this.leading.clear();
    for (const [src, item] of this.entries) {
      if ((target === "displays" && !item.fallback) || (target === "previews" && item.fallback)) continue;
      this.release(item);
      this.entries.delete(src);
    }
  }
}
