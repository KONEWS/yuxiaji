import assert from "node:assert/strict";
import { test } from "node:test";
import { acquireGalleryImage, discardBrokenImage, galleryStore, measureGalleryCache, reusableImage } from "../app/lib/gallery-cache.ts";
import { clearLibrarySnapshots, LibraryCache } from "../app/lib/library-cache.ts";

const display = "/api/media-assets?v=111";
const preview = display + "&preview=wall";

test("only gallery asset URLs and storable image responses are eligible", () => {
  assert.equal(galleryStore(display), "displays");
  assert.equal(galleryStore(preview), "previews");
  for (const url of ["https://external.invalid" + display, "//external.invalid" + preview, display + "&extra=1", "/api/avatar?v=1"]) {
    assert.equal(galleryStore(url), undefined);
  }
  assert.equal(galleryStore(display + "&ref=0"), "displays");
  assert.equal(galleryStore(preview + "&ref=1"), "previews");
  for (const url of [display + "&ref=", display + "&ref=-1", display + "&ref=0&ref=1", preview + "&preview=wall",
    "/api/media-assets?ref=1", "/api/media-assets?v=bad", display + "#ref", display + "&unknown=123"]) {
    assert.equal(galleryStore(url), undefined);
  }
  const image = new Blob(["image"], { type: "image/webp" });
  assert.ok(reusableImage(new Response(image), image));
  assert.ok(!reusableImage(new Response(image, { headers: { "cache-control": "private, no-store" } }), image));
  assert.ok(!reusableImage(new Response(image, { status: 404 }), image));
  assert.ok(!reusableImage(new Response(image), new Blob(["bad"], { type: "text/html" })));
  assert.ok(!reusableImage(new Response(image), new Blob([], { type: "image/png" })));
});

test("image cache shares requests, isolates sessions, clears selectively and rejects late writes", async t => {
  const records = { snapshots: new Map(), previews: new Map(), displays: new Map() };
  function request(result) {
    const req = { result };
    queueMicrotask(() => req.onsuccess());
    return req;
  }
  let previewReads = 0;
  const db = {
    transaction(name, mode = "readonly") {
      if (name === "previews" && mode === "readonly") previewReads++;
      const tx = {
        objectStore(name) {
          const rows = records[name];
          return {
            get: key => request(structuredClone(rows.get(key))),
            put: (value, key) => rows.set(key, structuredClone(value)),
            delete: key => rows.delete(key),
            clear() { rows.clear(); queueMicrotask(() => tx.oncomplete?.()); },
          };
        },
      };
      return tx;
    },
  };
  globalThis.indexedDB = { open: () => request(db) };
  globalThis.window = Object.assign(new EventTarget(), { setTimeout });
  t.after(() => { delete globalThis.window; delete globalThis.indexedDB; });
  let scope = "first";
  const calls = [];
  let delayed;
  const waitForDownload = Promise.withResolvers();
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url === "/api/library-versions") return Response.json({ scope, media: "a", airing: "b", devices: "c", preferences: "d" });
    assert.equal(init.cache, "no-store");
    calls.push(url);
    if (delayed) { waitForDownload.resolve(); await delayed.promise; }
    return new Response("image", { headers: { "content-type": "image/webp" } });
  });
  async function start() {
    const library = new LibraryCache(new AbortController().signal);
    await library.load("devices", async () => [], () => {});
  }
  async function load(src) {
    const image = acquireGalleryImage(src);
    assert.ok(image);
    try { return await image.url; } finally { image.release(); }
  }
  await start();
  assert.equal(acquireGalleryImage(preview, "existing"), undefined);
  const urls = await Promise.all([load(preview), load(preview), load(display)]);
  assert.match(urls[0], /^blob:/);
  assert.equal(urls[0], urls[1]);
  assert.deepEqual(calls, [preview, display]);
  await load(display);
  assert.equal(calls.length, 2);
  assert.deepEqual(await measureGalleryCache(), [
    { key: "previews", bytes: 5, count: 1 }, { key: "displays", bytes: 5, count: 1 },
  ]);
  await clearLibrarySnapshots("previews");
  await load(display);
  assert.equal(calls.length, 2);
  assert.equal(records.snapshots.size, 1);
  assert.equal((await measureGalleryCache())[0].count, 0);
  delayed = Promise.withResolvers();
  const pending = load(preview);
  await waitForDownload.promise;
  await clearLibrarySnapshots("images");
  delayed.resolve();
  await pending;
  assert.ok((await measureGalleryCache()).every(row => !row.bytes && !row.count));
  assert.equal(records.snapshots.size, 1);
  await load(display);
  await discardBrokenImage(display);
  assert.equal((await measureGalleryCache())[1].count, 0);
  await load(display);
  const before = calls.length;
  scope = "second";
  await start();
  await load(display);
  assert.equal(calls.length, before + 1, "different sessions cannot reuse an image");
  const shared = [0, 1].map(ref => display + "&ref=" + ref + "&preview=wall");
  const downloaded = calls.length;
  for (const src of [...shared, ...shared]) await load(src);
  assert.deepEqual(calls.slice(downloaded), shared);
  assert.equal((await measureGalleryCache())[0].count, 2);
  const batches = previewReads;
  const cached = await Promise.all(shared.map(load));
  assert.equal(previewReads, batches + 1, "two mounted previews share a read-only transaction");
  assert.notEqual(cached[0], cached[1]);
  await load(shared[0]);
  assert.equal(previewReads, batches + 2, "the next task opens a fresh transaction");
  assert.deepEqual(calls.slice(downloaded), shared);
  await clearLibrarySnapshots("all");
  assert.equal(records.snapshots.size, 0);
  assert.ok((await measureGalleryCache()).every(row => !row.bytes && !row.count));

  const started = Promise.withResolvers();
  t.mock.method(globalThis, "fetch", (url, { signal, priority }) => {
    started.resolve({ signal, priority });
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
  });
  const ahead = acquireGalleryImage(display, "background");
  const { signal, priority } = await started.promise;
  assert.equal(priority, "low");
  ahead.release();
  const selected = acquireGalleryImage(display);
  assert.equal(selected.url, ahead.url, "viewer takes over the pending prefetch");
  await Promise.resolve();
  assert.equal(signal.aborted, false);
  selected.release();
  await Promise.resolve();
  assert.equal(signal.aborted, true, "leaving the image cancels a download nobody needs");
  assert.equal(await selected.url, display);
  assert.equal(acquireGalleryImage(display, "existing"), undefined);
});
