import { assetVersion } from "./asset-version.mjs";
import { galleryChanged, galleryCleared, galleryScope, imageStores, openDatabase, type ImageStore } from "./library-cache.ts";

type Stats = { count: number; bytes: number; epoch: string; scope?: string };
type Entry = { blob: Blob; bytes: number; savedAt: number };
const empty: Stats = { count: 0, bytes: 0, epoch: "" };
const limits = { previews: 128 * 1024 ** 2, displays: 256 * 1024 ** 2 };

export function galleryStore(src: string): ImageStore | undefined {
  const prefix = "/api/media-assets?";
  if (!src.startsWith(prefix) || /[\s#]/.test(src)) return;
  const params = new URLSearchParams(src.slice(prefix.length));
  const seen = new Set<string>();
  for (const [key, value] of params) {
    if (seen.has(key)) return;
    seen.add(key);
    if (key === "v" && assetVersion(value) === value) continue;
    if (key === "ref" && /^\d{1,20}$/.test(value)) continue;
    if (key === "preview" && value === "wall") continue;
    return;
  }
  if (!seen.has("v")) return;
  return seen.has("preview") ? "previews" : "displays";
}

function read<T>(store: IDBObjectStore, key: IDBValidKey) {
  return new Promise<T | undefined>((resolve, reject) => {
    const request = store.get(key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// Key 0 holds totals, so opening settings never needs to load the image bodies.
export async function measureGalleryCache() {
  const db = await openDatabase();
  const transaction = db.transaction([...imageStores]);
  return Promise.all(imageStores.map(async key => {
    const { bytes, count } = await read<Stats>(transaction.objectStore(key), 0) ?? empty;
    return { key, bytes, count };
  }));
}

async function storeBlob(key: ImageStore, src: string, blob: Blob, scope: string, epoch: string) {
  const db = await openDatabase();
  if (scope !== galleryScope()) return;
  const tx = db.transaction(key, "readwrite");
  const store = tx.objectStore(key);
  const [stats = { ...empty }, existing] = await Promise.all([read<Stats>(store, 0), read<Entry>(store, src)]);
  if (stats.epoch !== epoch || scope !== galleryScope()) return;
  if (stats.scope !== scope) {
    store.clear();
    Object.assign(stats, { scope, bytes: 0, count: 0 });
  } else if (existing) return;
  stats.bytes += blob.size;
  stats.count++;
  tx.oncomplete = () => window.dispatchEvent(new Event(galleryChanged));
  const commit = () => {
    store.put({ blob, bytes: blob.size, savedAt: Date.now() }, src);
    store.put(stats, 0);
  };
  if (stats.bytes <= limits[key]) return commit();
  // Evict oldest files by index, without reading their image bodies.
  const oldest = store.index("oldest").openKeyCursor();
  oldest.onsuccess = () => {
    const cursor = oldest.result;
    if (!cursor || stats.bytes <= limits[key]) return commit();
    stats.bytes -= Number((cursor.key as IDBValidKey[])[1]);
    stats.count--;
    store.delete(cursor.primaryKey);
    cursor.continue();
  };
}

export function reusableImage(response: Response, blob: Blob) {
  return response.status === 200 && !response.redirected && !/no-store/i.test(response.headers.get("cache-control") ?? "")
    && /^image\/(webp|jpeg|png)$/i.test(blob.type) && blob.size > 0 && blob.size <= 5 * 1024 ** 2;
}

// A successful HTTP response can still contain an undecodable file. Remove
// that entry so a retry can fetch a repaired image using the same source URL.
export async function discardBrokenImage(src: string) {
  const key = galleryStore(src);
  const scope = galleryScope();
  if (!key || !scope) return;
  try {
    const db = await openDatabase();
    const tx = db.transaction(key, "readwrite");
    const store = tx.objectStore(key);
    const [stats, entry] = await Promise.all([read<Stats>(store, 0), read<Entry>(store, src)]);
    if (stats?.scope !== scope || !entry) return;
    store.delete(src);
    store.put({ ...stats, bytes: stats.bytes - entry.bytes, count: stats.count - 1 }, 0);
    tx.oncomplete = () => window.dispatchEvent(new Event(galleryChanged));
  } catch { /* Storage is optional. */ }
}

// Images mounted together share a read-only transaction and one scope/epoch
// read. Drop the batch at the next microtask, before the transaction can close.
type ReadBatch = { db: IDBDatabase; store: IDBObjectStore; stats: Promise<Stats | undefined> };
const reads = new Map<ImageStore, ReadBatch>();

function readImage(db: IDBDatabase, key: ImageStore, src: string) {
  let batch = reads.get(key);
  if (!batch || batch.db !== db) {
    const store = db.transaction(key).objectStore(key);
    batch = { db, store, stats: read<Stats>(store, 0) };
    reads.set(key, batch);
    queueMicrotask(() => { if (reads.get(key) === batch) reads.delete(key); });
  }
  return Promise.all([batch.stats, read<Entry>(batch.store, src)]);
}

async function loadBlob(key: ImageStore, src: string, scope: string, background: boolean, signal?: AbortSignal) {
  const db = await openDatabase();
  const [stats = empty, cached] = await readImage(db, key, src);
  if (signal?.aborted || scope !== galleryScope() || (background && paused)) return;
  if (stats.scope === scope && cached?.blob instanceof Blob) return cached.blob;
  const timeout = AbortSignal.timeout(12000);
  const response = await fetch(src, {
    cache: "no-store", mode: "same-origin", redirect: "error", referrerPolicy: "no-referrer",
    priority: background ? "low" : key === "displays" ? "high" : "auto",
    signal: signal && typeof AbortSignal.any === "function" ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok || !response.headers.get("content-type")?.startsWith("image/")) return;
  const blob = await response.blob();
  if (signal?.aborted || scope !== galleryScope()) return;
  if (reusableImage(response, blob)) await storeBlob(key, src, blob, scope, stats.epoch).catch(() => {});
  return blob;
}

// The decoder and mounted wall share one object URL. Revoke it as soon as
// the final consumer leaves, including when an in-flight viewer is closed.
type Resource = { users: number; url: Promise<string>; controller?: AbortController };
const resources = new Map<string, Resource>();
let paused = false;
if (typeof window !== "undefined") window.addEventListener(galleryCleared, event => {
  const target = (event as CustomEvent).detail;
  if (target !== "displays") paused = true;
  for (const id of resources.keys()) {
    if (target === "all" || target === "images" || id.startsWith(target + ":")) resources.delete(id);
  }
});

export function previewPrefetchPaused() { return paused; }

export function acquireGalleryImage(src: string, mode: "visible" | "background" | "existing" = "visible") {
  const key = galleryStore(src);
  const scope = galleryScope();
  if (!key || !scope) return;
  const id = key + ":" + scope + ":" + src;
  let resource = resources.get(id);
  if (!resource) {
    // A temporary viewer placeholder must not start another download.
    if (mode === "existing") return;
    const controller = key === "displays" ? new AbortController() : undefined;
    const url = loadBlob(key, src, scope, mode === "background", controller?.signal)
      .then(blob => blob ? URL.createObjectURL(blob) : src).catch(() => src);
    resource = { users: 0, url, controller };
    resources.set(id, resource);
  }
  resource.users++;
  let released = false;
  return {
    url: resource.url,
    release() {
      if (released) return;
      released = true;
      if (--resource.users) return;
      // React cleans up the prefetch effect before mounting the selected
      // image. Let it take over the same download in this commit.
      queueMicrotask(() => {
        if (resource.users || resource.controller?.signal.aborted) return;
        if (resources.get(id) === resource) resources.delete(id);
        resource.controller?.abort();
        void resource.url.then(url => { if (url !== src) URL.revokeObjectURL(url); });
      });
    },
  };
}
