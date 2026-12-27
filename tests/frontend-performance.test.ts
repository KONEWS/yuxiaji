import assert from "node:assert/strict";
import { test } from "node:test";
import { CacheWriteQueue, discardClientCache, flushClientCache, queueClientCache } from "../app/lib/client-cache.ts";
import { changeTagAliases } from "../app/lib/tag-aliases.ts";
import { normalizeMediaMetadata, normalizeTagPreferences, tagDisplayName } from "../app/lib/constants.ts";
import { collectionPage, pageNumbers } from "../app/lib/collection-page.ts";
import { collectionNumber, collectionQuery, collectionResults } from "../app/lib/collection-number.ts";
import { galleryCollection, galleryPageStarts, gallerySizes, refreshGalleryGroup } from "../app/lib/gallery-layout.ts";
import { checkGalleryEdit } from "../app/lib/gallery-edit.ts";
import { GalleryPreviewPool } from "../app/lib/gallery-preview-pool.ts";
import { canPrefetchGallery, prefetchGallery, prepareWall, previewUrl, wallSnapshot } from "../app/lib/gallery-previews.ts";
import { LibraryCache, clearLibrarySnapshots, measureLibraryCache } from "../app/lib/library-cache.ts";
import { normalizeMediaImages, type Anime } from "../app/lib/tracker-types.ts";
import { compareMedia, countTags, libraryControls, mediaInScope, mediaSearchGroups, mediaSearchIndex } from "../app/lib/library-filters.ts";
import { groupMusicBy, musicShelfPage } from "../app/lib/music-shelves.ts";

test("gallery controls ignore inherited ratings and progress while preserving other media options", () => {
  for (const mode of ["personal", "global", "progress"] as const) {
    const gallery = libraryControls("visual", mode, 9);
    assert.equal(gallery.sortMode, "newest");
    assert.equal(gallery.scoreFloor, 0);
    assert.deepEqual(gallery.sortOptions.map(({ value }) => value), ["newest", "oldest", "title"]);
    const anime = libraryControls("anime", mode, 9);
    assert.equal(anime.sortMode, mode);
    assert.equal(anime.scoreFloor, 9);
    assert.ok(anime.sortOptions.some(({ value }) => value === mode));
  }
  for (const mode of ["newest", "oldest", "title"] as const) {
    assert.equal(libraryControls("visual", mode, 0).sortMode, mode);
  }
});

test("display cache coalesces edits before serializing and keeps the latest snapshot", () => {
  const writes: string[] = [];
  const queue = new CacheWriteQueue((_key: string, value: string) => writes.push(value));
  let serialized = 0;
  queue.enqueue("media", { toJSON() { serialized++; return "obsolete"; } });
  queue.enqueue("media", { toJSON() { serialized++; return "latest"; } });
  assert.equal(serialized, 0);
  queue.flush();
  assert.equal(serialized, 1);
  assert.deepEqual(writes, ['"latest"']);
  queue.flush();
  assert.equal(writes.length, 1);
});

test("an unavailable cache key does not block other collection snapshots", () => {
  const writes: [string, string][] = [];
  const queue = new CacheWriteQueue((key: string, value: string) => {
    if (key === "media") throw new Error("Quota exceeded");
    writes.push([key, value]);
  });
  queue.enqueue("media", [1]);
  queue.enqueue("devices", [2]);
  assert.doesNotThrow(() => queue.flush());
  assert.deepEqual(writes, [["devices", "[2]"]]);
});

test("a cache serialization error leaves later snapshots usable", () => {
  const writes: string[] = [];
  const queue = new CacheWriteQueue((_key: string, value: string) => writes.push(value));
  queue.enqueue("invalid", { toJSON() { throw new Error("bad value"); } });
  queue.enqueue("valid", 42);
  queue.flush();
  assert.deepEqual(writes, ["42"]);
});

test("prototype-like tag labels are plain strings throughout normalization, merging and removal", () => {
  const raw = ["__proto__", "prototype", "constructor", "toString", "hasOwnProperty"];
  const original = normalizeTagPreferences({ pinned: raw, hidden: raw });
  for (const tag of raw) assert.equal(tagDisplayName(tag, original), tag);
  const aliases = changeTagAliases(original.aliases, raw, "合并");
  const saved = normalizeTagPreferences(JSON.parse(JSON.stringify({ ...original, aliases })));
  assert.deepEqual(saved, { pinned: raw, hidden: raw, aliases });
  assert.equal(Object.getPrototypeOf(aliases), Object.prototype);
  assert.equal(Object.keys(original.aliases).length, 0);
  assert.deepEqual(countTags([entry(1, { tags: raw })], saved), [
    { label: "合并", count: 1, pinned: true, hidden: true, rawTags: raw },
  ]);
  const removed = changeTagAliases(aliases, ["__proto__"], "__proto__");
  assert.equal(Object.hasOwn(removed, "__proto__"), false);
  assert.equal(tagDisplayName("__proto__", { ...saved, aliases: removed }), "__proto__");
});

test("logging out discards pending local tag settings before pagehide flushes", t => {
  const globals = globalThis as unknown as Record<string, unknown>;
  const writes: string[] = [];
  globals.window = { localStorage: { setItem: (key: string) => writes.push(key) } };
  t.after(() => { discardClientCache(); delete globals.window; });
  queueClientCache("old-session", {});
  discardClientCache();
  flushClientCache();
  queueClientCache("new-session", {});
  flushClientCache();
  assert.deepEqual(writes, ["new-session"]);
});

test("collection pages cover every result once and never mount more than 60", () => {
  const ids = Array.from({ length: 135 }, (_, i) => i + 1);
  const shown: number[] = [];
  for (let page = 0; page < 3; page++) {
    const range = collectionPage(ids.length, page);
    const items = ids.slice(range.start, range.end);
    assert.ok(items.length <= 60);
    shown.push(...items);
  }
  assert.deepEqual(shown, ids);
});

test("gallery pager shows nine desktop pages and keeps both ends around the current mobile page", () => {
  const at = (index: number) => collectionPage(481, index);
  assert.deepEqual(pageNumbers(at(0), 9), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(pageNumbers(at(0), 7), [0, 1, 2, 3, 4, null, 8]);
  assert.deepEqual(pageNumbers(at(4), 7), [0, null, 3, 4, 5, null, 8]);
  assert.deepEqual(pageNumbers(at(8), 7), [0, null, 4, 5, 6, 7, 8]);
  assert.deepEqual(pageNumbers(collectionPage(61, 0), 7), [0, 1]);
  assert.deepEqual(pageNumbers(collectionPage(6000, 50), 9), [0, null, 48, 49, 50, 51, 52, null, 99]);
});

test("collection pages clamp after filtering and handle empty and exact-size results", () => {
  assert.deepEqual(collectionPage(0, 4), { page: 0, pages: 1, start: 0, end: 0 });
  assert.deepEqual(collectionPage(60, 1), { page: 0, pages: 1, start: 0, end: 60 });
  assert.deepEqual(collectionPage(65, 8), { page: 1, pages: 2, start: 60, end: 65 });
  assert.equal(collectionPage(65, -1).page, 0);
});

function entry(id: number, fields: Partial<Anime>): Anime {
  return { id, title: String(id), jp: "", note: "", progress: 0, total: 0, status: "watching", kind: "coral", tags: [], ...fields };
}

test("library search retains tag hiding, link fields, title order and category aliases", () => {
  const items = [
    entry(1, { title: "空山", tags: ["内部"], storageLinks: [{ provider: "Disk", path: "/A/Folder" }] }),
    entry(2, { title: "云海", mediaType: "book" as Anime["mediaType"], author: "Folder" }),
    entry(3, { title: "月光", mediaType: "music", musicAlbum: "Folder" }),
  ];
  const index = mediaSearchIndex(items);
  const prefs = { aliases: { 内部: "隐藏项" }, pinned: [], hidden: [] };
  assert.match(index.get(1)!, /disk \/a\/folder/);
  assert.deepEqual([...mediaSearchGroups(items, index, "folder", new Set(["隐藏项"]), prefs)], [
    ["light_novel", 1], ["music", 1],
  ]);
  assert.deepEqual([...mediaSearchGroups(items, index, "folder", new Set(), prefs)], [
    ["anime", 1], ["light_novel", 1], ["music", 1],
  ]);
  assert.deepEqual([...items].sort((a, b) => compareMedia(a, b, "title")),
    [...items].sort((a, b) => a.title.localeCompare(b.title, "zh-CN")));
});

test("cover numbers identify the saved record across libraries, independently of rank or external IDs", () => {
  assert.equal(collectionNumber(42), "#42");
  assert.equal(collectionNumber(42, "devices"), "#D42");
  for (const id of [-Date.now(), 0, 1.5, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(collectionNumber(id), "");
  }
  for (const view of ["acg", "devices"] as const) {
    assert.deepEqual(collectionQuery("#42", view), { view: "acg", id: 42, text: "", exact: true });
    assert.deepEqual(collectionQuery("#D42", view), { view: "devices", id: 42, text: "", exact: true });
    assert.deepEqual(collectionQuery("42", view), { view, id: 42, text: "42", exact: false });
  }
  for (const input of [" ＃００４２ ", "编号：42", "收藏编号 #42", "id: 42"]) {
    assert.deepEqual(collectionQuery(input, "acg"), { view: "acg", id: 42, text: "", exact: true });
  }
  for (const input of ["编号 D42", "＃ｄ００４２", "#D 42"]) {
    assert.deepEqual(collectionQuery(input, "acg"), { view: "devices", id: 42, text: "", exact: true });
  }
  for (const input of ["", " #风景 ", "v42", "D4", "D4DJ", "86 -不存在的战区-", "4.2", "4 2", "#0", "-42", "#9007199254740993"]) {
    assert.deepEqual(collectionQuery(input, "acg"), { view: "acg", id: undefined, text: input.trim().toLowerCase(), exact: false });
  }
});

test("short number aliases keep matching titles and device models", () => {
  const query = collectionQuery("NO.6", "acg");
  const titles = [{ id: 6, title: "Other" }, { id: 16, title: "NO.6" }];
  assert.equal(query.text, "no.6");
  assert.deepEqual(collectionResults(titles, query, () => [titles[1]]), { items: titles, byNumber: true });
  const device = collectionQuery("D850", "devices");
  const models = [{ id: 12, name: "Nikon D850" }];
  assert.equal(device.text, "d850");
  assert.deepEqual(collectionResults(models, device, () => models), { items: models, byNumber: false });
  assert.deepEqual(collectionResults(models, collectionQuery("#D850", "devices"), () => models), { items: [], byNumber: true });
});

test("all nine media types can be found by exact number outside the current filters and page", () => {
  const types = ["anime", "movie", "tv", "game", "light_novel", "manga", "music", "visual", "video"] as const;
  const library = Array.from({ length: 65 }, (_, index) => entry(index + 1, { title: "Other", subjectId: 101 }));
  const targets = types.map((mediaType, index) => entry(101 + index, {
    mediaType, title: "Same title", status: "dropped", collection: "Other", subjectId: 42,
    tags: ["hidden"], pixivPid: "101", images: mediaType === "visual" ? [{ url: "/one" }, { url: "/two" }] : [],
  }));
  library.push(...targets);
  for (const target of targets) {
    const query = collectionQuery(collectionNumber(target.id), "acg");
    const results = collectionResults(library, query, () => assert.fail("an exact lookup must not depend on active filters"));
    assert.deepEqual(results, { items: [target], byNumber: true });
    assert.equal(collectionNumber(results.items[0].id), collectionNumber(target.id));
  }
  const gallery = galleryCollection([targets[7]], "cn");
  assert.deepEqual(gallery.wall.map(photo => collectionNumber(photo.item.id)), ["#108", "#108"]);
  assert.deepEqual(collectionResults(library, collectionQuery("#999", "acg"), () => library), { items: [], byNumber: true });
});

test("bare digits pin the exact hit once while keeping ordinary keyword results in their original order", () => {
  const items = [entry(420, { title: "No match" }), entry(5, { title: "42" }), entry(42, { title: "Target" }), entry(8, { pixivPid: "1420" })];
  const query = collectionQuery("42", "acg");
  const scoped = [items[3], items[1]];
  const expected = { items: [items[2], ...scoped], byNumber: true };
  assert.deepEqual(collectionResults(items, query, () => scoped), expected);
  assert.deepEqual(collectionResults(items, query, () => [...scoped, items[2]]), expected);
  assert.deepEqual(collectionResults(items, collectionQuery("#42", "acg"), () => scoped), { items: [items[2]], byNumber: true });
  assert.deepEqual(collectionResults(items, collectionQuery("1420", "acg"), () => [items[3]]), { items: [items[3]], byNumber: false });
  assert.deepEqual(collectionResults(items, collectionQuery("", "acg"), () => scoped), { items: scoped, byNumber: false });
  const devices = [{ id: 420 }, { id: 42 }];
  assert.deepEqual(collectionResults(devices, collectionQuery("#D42", "acg"), () => []), { items: [devices[1]], byNumber: true });
});

test("music shelves page globally ranked groups, preserving totals and every track", () => {
  const songs = Array.from({ length: 135 }, (_, i) => entry(i, {
    mediaType: "music", musicArtist: i < 10 ? "A" : i < 70 ? "B" : "C",
  }));
  const groups = groupMusicBy(songs, "artist");
  const pages = [0, 1, 2].map((page) => musicShelfPage(groups, collectionPage(songs.length, page)));
  assert.deepEqual(pages.map((shelves) => shelves.map((shelf) => [shelf.label, shelf.items.length, shelf.total])), [
    [["C", 60, 65]], [["C", 5, 65], ["B", 55, 60]], [["B", 5, 60], ["A", 10, 10]],
  ]);
  const shown = pages.flat().flatMap((shelf) => shelf.items);
  assert.deepEqual(shown, [...songs.slice(70), ...songs.slice(10, 70), ...songs.slice(0, 10)]);
  assert.deepEqual(musicShelfPage([], collectionPage(0, 0)), []);
});

test("music groups keep unknown years last and group missing albums as singles", () => {
  const songs = [entry(1, {}), entry(2, { metadata: { director: "", actors: [], region: "", year: 2020 } }), entry(3, { metadata: { director: "", actors: [], region: "", year: 2024 } })];
  assert.deepEqual(groupMusicBy(songs, "year").map((group) => group.label), ["2024", "2020", "年份未记录"]);
  assert.deepEqual(groupMusicBy(songs, "album"), [{ label: "单曲", items: songs }]);
});

test("tag counts and lists share the same media, status and collection scope", () => {
  const items = [
    entry(1, { collection: "A", tags: ["x", "y", "x"] }),
    entry(2, { mediaType: "movie", collection: "A", tags: ["x", "z"] }),
    entry(3, { mediaType: "music", collection: "A", status: "finished" }),
    entry(4, { mediaType: "anime", collection: "A", status: "wish" }),
    entry(5, { collection: "B" }),
  ];
  const scoped = mediaInScope(items, "all", false, "watching", "A");
  assert.deepEqual(scoped, items.slice(0, 2));
  assert.deepEqual(mediaInScope(items, "music", false, "watching", "all"), [items[2]]);
  assert.deepEqual(mediaInScope(items, "all", true, "watching", "all"), items);
  assert.deepEqual(mediaInScope(items, "anime", false, "all", "A"), [items[0], items[3]]);
  assert.deepEqual(countTags(scoped, { aliases: { x: "X", y: "X" }, pinned: ["y"], hidden: ["x", "z"] }), [
    { label: "X", rawTags: ["x", "y"], count: 2, pinned: true, hidden: false },
    { label: "z", rawTags: ["z"], count: 1, pinned: false, hidden: true },
  ]);
});

test("gallery editing validates the exact work and revision without changing the draft", async () => {
  const item = { id: 9, mediaType: "visual", title: "Local", revision: "r1" } as Anime;
  const signal = new AbortController().signal;
  const ready = await checkGalleryEdit(item, async id => {
    assert.equal(id, item.id);
    return { ...item };
  }, signal);
  assert.deepEqual(ready, { status: "ready", latest: item });
  for (const latest of [{ ...item, title: "Remote", revision: "r2" }, { ...item, mediaType: "video" as const }]) {
    const result = await checkGalleryEdit(item, async () => latest, signal);
    assert.equal(result?.status, "changed");
    assert.equal(result.latest, latest);
    assert.equal(item.title, "Local");
    assert.equal(item.revision, "r1");
  }
});

test("gallery checks return current storage links even when the work revision is unchanged", async () => {
  const item = { id: 8, mediaType: "visual", revision: "r1", storageLinks: [{ provider: "mega", path: "/old" }] } as Anime;
  for (const storageLinks of [[{ provider: "mega", path: "/new" }], []]) {
    const result = await checkGalleryEdit(item, async () => ({ ...item, storageLinks }), new AbortController().signal);
    assert.equal(result?.status, "ready");
    assert.deepEqual(result.latest.storageLinks, storageLinks);
    assert.equal(item.storageLinks?.[0].path, "/old");
  }
});

test("a failed gallery version check can be retried and never authorizes a write", async () => {
  const item = { id: 10, mediaType: "visual", revision: "r1" } as Anime;
  const signal = new AbortController().signal;
  for (const invalid of [undefined, { ...item, id: 11 }, { ...item, revision: undefined }]) {
    assert.equal((await checkGalleryEdit(item, async () => invalid, signal))?.status, "error");
  }
  const failed = await checkGalleryEdit(item, async () => { throw new Error("Offline"); }, signal);
  assert.deepEqual(failed, { status: "error", message: "Offline" });
  assert.equal((await checkGalleryEdit(item, async () => item, signal))?.status, "ready");
});

test("closing a gallery editor aborts the request and ignores a late response", async () => {
  const item = { id: 12, mediaType: "visual", revision: "r1" } as Anime;
  const controller = new AbortController();
  let aborted = false;
  const pending = checkGalleryEdit(item, async (_id, signal) => {
    signal.addEventListener("abort", () => { aborted = true; });
    return { ...item, revision: "r2" };
  }, controller.signal);
  controller.abort();
  assert.equal(await pending, undefined);
  assert.ok(aborted);
  let requested = false;
  const closed = await checkGalleryEdit(item, async () => { requested = true; return item; }, controller.signal);
  assert.equal(closed, undefined);
  assert.equal(requested, false);
});

test("gallery wall keeps image order, marks covers and skips empty records in the viewer", () => {
  const items = [
    { id: 8, title: "A", jp: "別名", images: [
      { url: "/cover", sortOrder: 2, isCover: true }, { url: "/first", sortOrder: 1 }, { url: "/first" },
    ] },
    { id: 9, title: "Empty" },
    { id: 10, title: "Legacy", thumbnail: "/legacy" },
  ] as Anime[];
  const { wall, photos } = galleryCollection(items, "jp");
  assert.deepEqual(wall.map(p => p.src), ["/first", "/cover", "", "/legacy"]);
  assert.deepEqual(wall.filter(p => p.image?.isCover).map(p => p.src), ["/cover", "/legacy"]);
  assert.equal(wall[0].title, "別名");
  assert.deepEqual(wall.map(p => p.viewerIndex), [0, 1, -1, 2]);
  assert.equal(photos[wall[1].viewerIndex].position, 1);
  assert.equal(photos[2].title, "Legacy");
  assert.equal(new Set(wall.map(p => p.id)).size, wall.length);
});

test("editing a group keeps the selected photo and reindexes its neighbors", () => {
  const work = { id: 2, mediaType: "visual", title: "旧标题", images: [{ url: "/a" }, { url: "/b" }] } as Anime;
  const { photos } = galleryCollection([{ id: 1, thumbnail: "/previous" } as Anime, work, { id: 3, thumbnail: "/next" } as Anime], "cn");
  const edited = { ...work, title: "新标题", images: [{ url: "/b" }, { url: "/a" }, { url: "/c" }] };
  const result = refreshGalleryGroup(photos, 2, edited, "cn")!;
  assert.equal(result.index, 1);
  assert.equal(result.photos[result.index].title, "新标题");
  assert.deepEqual(result.photos.map(photo => photo.src), ["/previous", "/b", "/a", "/c", "/next"]);
  assert.deepEqual(result.photos.map(photo => photo.viewerIndex), [0, 1, 2, 3, 4]);
  assert.equal(photos[2].src, "/b");
  const removed = refreshGalleryGroup(photos, 2, { ...work, images: [{ url: "/a" }] }, "cn")!;
  assert.equal(removed.photos[removed.index].src, "/a");
  assert.equal(refreshGalleryGroup(photos, 2, { ...work, images: [] }, "cn"), null);
});

test("gallery pagination can split a group without losing its place in the viewer", () => {
  const items = [1, 2, 3].map(id => ({
    id, title: String(id), images: Array.from({ length: 38 }, (_, index) => ({ url: `/${id}/${index}` })),
  })) as Anime[];
  const { wall, photos } = galleryCollection(items, "cn");
  const next = collectionPage(wall.length, 1);
  assert.deepEqual(galleryPageStarts(wall), [0, 60]);
  assert.deepEqual(photos.filter(p => p.position === 0).map(p => p.viewerIndex), [0, 38, 76]);
  assert.equal(photos[wall[next.start].viewerIndex].src, "/2/22");
  assert.equal(wall[next.start].count, 38);
  assert.equal(wall[next.start - 1].src, "/2/21");
  assert.equal(photos.length, 114);
});

test("page edges preserve small works and keep the global viewer order", () => {
  const works = [58, 4, 55, 3].map((count, id) => entry(id, {
    images: Array.from({ length: count }, (_, index) => ({ url: `/${id}/${index}` })),
  }));
  const { wall } = galleryCollection(works, "cn");
  assert.deepEqual(galleryPageStarts(wall), [0, 58, 117]);
  assert.equal(wall[117].position, 0);
  assert.equal(wall[117].viewerIndex, 117);
});

test("prefer one row per small set while allowing large sets to wrap", () => {
  const groups = [0, 1, 2, 3, 4, 4, 4, 5, 6, 7, 8, 9];
  const sizes = gallerySizes(groups.map(() => .75), 1400, 12, groups);
  let row = 0, used = 0;
  const rows = sizes.map(({ width }) => {
    if (used && used + 12 + width > 1400) { row++; used = 0; }
    used += (used ? 12 : 0) + width;
    return row;
  });
  assert.equal(rows[4], rows[6]);
  const album = gallerySizes(Array(60).fill(.75), 360, 7, Array(60).fill(1));
  assert.ok(album.every(tile => tile.width > 70));
});

test("narrow gallery rows leave space for numbers, group counts and selection", () => {
  const ratios = [.45, .5, .45, 1.85, 1.1, 1, ...Array(12).fill(.4), 1, .7, 1.2, .8];
  const groups = [98501, 98501, 98501, 98501, 98501, 113, ...Array(12).fill(112), 110, 108, 108, 108];
  for (const width of [292, 362, 599.75]) {
    const sizes = gallerySizes(ratios, width, 7, groups);
    for (const [index, tile] of sizes.entries()) {
      assert.ok(tile.width >= 68 && tile.height >= 88);
      assert.ok(Math.abs(tile.width / tile.height - ratios[index]) < .001);
    }
    assert.ok(gallerySizes([.4], width, 7, [98501])[0].width >= 68);
    assert.ok(gallerySizes([.4], width, 7, [1234567890])[0].width >= 94);
  }
});

test("image normalization deduplicates before sorting and keeps the first record and its metadata", () => {
  const images = normalizeMediaImages([
    { url: "a", id: 11, imageHash: "original", thumbnail: "a-small", sortOrder: 3 },
    { thumbnail: "b", isCover: true, sortOrder: 1 },
    { url: "a", id: 22, isCover: true, sortOrder: 0 },
    null, undefined, {}, { url: "c", sortOrder: 2, isCover: true },
  ]);
  assert.deepEqual(images.map(image => [image.url, image.sortOrder, image.isCover]), [
    ["b", 0, true], ["c", 1, false], ["a", 2, false],
  ]);
  assert.equal(images[2].id, 11);
  assert.equal(images[2].imageHash, "original");
  assert.equal(images[2].thumbnail, "a-small");
  assert.deepEqual(normalizeMediaImages([null, {}], "fallback"), [
    { url: "fallback", thumbnail: "fallback", sortOrder: 0, isCover: true },
  ]);
});

test("offscreen preview retention is bounded by pixels and metadata has a separate four-page limit", () => {
  const pool = new GalleryPreviewPool();
  const releases: string[] = [];
  const store = (key: string, width = 512, height = 640, fallback = false) => pool.remember(
    key, fallback, { naturalWidth: width, naturalHeight: height } as HTMLImageElement, () => releases.push(key),
  );
  for (let i = 0; i < 25; i++) store(String(i));
  assert.equal(pool.touch("0"), true);
  store("25");
  assert.deepEqual(releases, ["1"]);
  assert.equal(pool.get("1")?.ratio, .8);
  assert.equal(pool.get("1")?.image, undefined);
  assert.ok(pool.get("0")?.image);
  store("large", 2400, 1600, true);
  assert.equal(pool.get("large")?.fallback, true);
  assert.equal(pool.get("large")?.ratio, 1.5);
  assert.equal(pool.get("large")?.image, undefined);
  assert.deepEqual(releases, ["1", "large"]);
  pool.clear("previews");
  assert.equal(pool.has("large"), true);
  assert.equal(pool.has("0"), false);
  assert.equal(new Set(releases).size, 27);
  pool.clear("displays");
  assert.equal(pool.has("large"), false);
  assert.equal(releases.length, 27);
  pool.prioritize(["tiny-1"]);
  for (let i = 0; i < 241; i++) store("tiny-" + i, 16, 16);
  assert.ok(pool.get("tiny-1")?.image);
  assert.equal(pool.get("tiny-2")?.image, undefined);
  assert.equal(pool.has("tiny-0"), false);
  assert.equal(pool.has("tiny-1"), true);
  pool.clear("all");
  assert.equal(releases.length, 268);
});

test("the mounted gallery holds at most one prepared page and releases excess previews on exit", () => {
  const pool = new GalleryPreviewPool();
  const close = pool.openWall();
  const released: string[] = [];
  const image = { naturalWidth: 512, naturalHeight: 640 } as HTMLImageElement;
  pool.prioritize(["0"]);
  for (let i = 0; i < 61; i++) pool.remember(String(i), false, image, () => released.push(String(i)));
  assert.deepEqual(released, ["1"]);
  close();
  assert.equal(released.length, 36);
  assert.ok(pool.get("0")?.image);
  assert.equal(pool.get("36")?.image, undefined);
  assert.ok(pool.get("37")?.image);
  pool.clear("all");
  assert.equal(new Set(released).size, 61);
  assert.equal(released.length, 61);
});

test("only first-party display URLs opt into wall previews", () => {
  const url = "/api/media-assets?v=123";
  assert.equal(previewUrl(url), url + "&preview=wall");
  for (const src of ["", "https://example.com" + url, "//example.com" + url, url + "&extra=1"]) {
    assert.equal(previewUrl(src), src);
  }
  const { wall } = galleryCollection([entry(1, { images: [{ url, width: 900, height: 1200 }] })], "cn");
  assert.equal(wallSnapshot(wall)[0].ratio, .75);
  assert.equal(wall[0].src, url);
});

test("gallery probes legacy dimensions, defers second-page decoding and pauses on restricted connections", async () => {
  const { wall } = galleryCollection(Array.from({ length: 303 }, (_, i) =>
    entry(i, { thumbnail: "/api/media-assets?v=warm-test-gallery-" + i })), "cn");
  wall[300].src = "https://example.com/image";
  wall[301].src = wall[299].src;
  const starts = galleryPageStarts(wall);
  const requests: string[] = [];
  const decoded: string[] = [];
  const connection = { saveData: false, effectiveType: "4g", type: "wifi" };
  const visibility = { hidden: true };
  const controller = new AbortController();
  class FakeImage {
    naturalWidth = 300;
    naturalHeight = 400;
    onload?: () => void;
    url = "";
    set src(url: string) {
      requests.push(url);
      this.url = url;
      queueMicrotask(() => this.onload?.());
    }
    async decode() { decoded.push(this.url); }
  }
  const descriptors = Object.getOwnPropertyDescriptors(globalThis);
  let prefetchAll = false;
  const mocks = { window: globalThis, document: visibility, navigator: { connection }, Image: FakeImage,
    localStorage: { getItem: () => prefetchAll ? "1" : null } };
  try {
    for (const [key, value] of Object.entries(mocks)) Object.defineProperty(globalThis, key, { configurable: true, value });
    const run = () => prefetchGallery(wall, starts, 0, controller.signal);
    assert.equal(canPrefetchGallery("display"), false);
    await run();
    visibility.hidden = false;
    connection.saveData = true;
    assert.equal(canPrefetchGallery("display"), false);
    await run();
    assert.equal(requests.length, 0);
    connection.saveData = false;
    connection.effectiveType = "3g";
    assert.equal(canPrefetchGallery("display"), false);
    await run();
    assert.equal(requests.length, 120);
    connection.effectiveType = "4g";
    connection.type = "cellular";
    assert.equal(canPrefetchGallery("display"), false);
    connection.type = "wifi";
    assert.equal(canPrefetchGallery("display"), true);
    await run();
    assert.equal(requests.length, 120);
    prefetchAll = true;
    connection.effectiveType = "3g";
    await run();
    assert.equal(requests.length, 120);
    connection.effectiveType = "4g";
    await run();
    assert.deepEqual(decoded, wall.slice(60, 180).map(p => previewUrl(p.src)));
    assert.equal(requests.length, 241);
    assert.ok(requests.every(url => url.endsWith("&preview=wall")));
    assert.ok(requests.includes(previewUrl(wall[302].src)));
    assert.ok(wallSnapshot(wall.slice(60, 180)).every(tile => tile.loaded));
    assert.ok(wallSnapshot(wall.slice(180)).every(tile => !tile.loaded));
    await run();
    assert.equal(requests.length, 241);
    const known = galleryCollection(Array.from({ length: 120 }, (_, i) =>
      entry(i, { images: [{ url: "/api/media-assets?v=known-preview-page-" + i, width: 300, height: 400 }] })), "cn").wall;
    requests.length = decoded.length = 0;
    await prepareWall(known, controller.signal, "near");
    assert.equal(requests.length, 120);
    assert.deepEqual(decoded, known.slice(0, 60).map(photo => previewUrl(photo.src)));
    assert.ok(wallSnapshot(known.slice(60)).every(tile => !tile.loaded && tile.ratio === .75));
    await prepareWall(known, controller.signal, "near");
    assert.equal(requests.length, 120);
    await prepareWall(known.slice(60), controller.signal);
    assert.equal(decoded.length, 120);
    assert.ok(wallSnapshot(known).every(tile => tile.loaded));
    requests.length = 0;
    controller.abort();
    await prefetchGallery(wall, starts, 2, controller.signal);
    assert.equal(requests.length, 0);
  } finally {
    for (const key of Object.keys(mocks)) {
      if (descriptors[key]) Object.defineProperty(globalThis, key, descriptors[key]);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test("empty galleries and sparse single rows keep their natural size", () => {
  assert.deepEqual(gallerySizes([], 300, 7), []);
  assert.ok(gallerySizes([.6], 1392, 12)[0].width < 200);
  assert.deepEqual(gallerySizes([.6, .7], 1400, 12).map(tile => tile.height), [285, 285]);
});

test("multi-row galleries fill every row, including pages ending in a landscape or three portraits", () => {
  const pages = [
    [.65, 1.8, .5, 1.2, 1, 1, 1, .8, 2, .7, 1.2],
    [...Array(55).fill(.93), 2.23, .665, .6, .71, 1.855],
    [...Array(30).fill(.78), ...Array(21).fill(.65), .75, .75, 1.37, .71, .555, .67, .677, .75, .76],
  ];
  for (const ratios of pages) {
    for (const width of [292, 362, 599.75, 734, 976, 1392, 1399.75, 1400]) {
      const gap = width < 600 ? 7 : 12;
      const sizes = gallerySizes(ratios, width, gap);
      assert.equal(sizes.length, ratios.length);
      let used = 0;
      for (const [index, tile] of sizes.entries()) {
        if (used && used + gap + tile.width > width) {
          assert.ok(width - used < 1);
          used = 0;
        }
        assert.ok(tile.width > 0 && tile.height > 0 && tile.height < 400);
        assert.ok(Math.abs(tile.width / tile.height - ratios[index]) < .001);
        used += (used ? gap : 0) + tile.width;
        assert.ok(used <= width);
      }
      assert.ok(width - used < 1, `last row uses ${used} of ${width}px`);
    }
  }
});

test("authenticated previews, manual cache cleanup and recovery", async t => {
  const records = new Map<string, unknown>();
  const versions = { scope: "s1", devices: "a", media: "m", preferences: "p", airing: "t" };
  const request = (result: unknown) => {
    const req = { result, onsuccess: () => {} };
    queueMicrotask(() => req.onsuccess());
    return req;
  };
  const store = {
    get: (key: string) => request(records.get(key)),
    put: (value: unknown, key: string) => records.set(key, value),
  };
  const globals = globalThis as unknown as Record<string, unknown>;
  let failClear = false;
  const db = { transaction: () => {
    const transaction = {
      oncomplete: () => {}, onabort: () => {},
      objectStore: () => ({ ...store, clear() {
        queueMicrotask(() => {
          if (failClear) return transaction.onabort();
          records.clear();
          transaction.oncomplete();
        });
      } }),
    };
    return transaction;
  } };
  globals.indexedDB = { open: () => request(db) };
  globals.window = Object.assign(new EventTarget(), { setTimeout });
  t.after(() => { delete globals.window; delete globals.indexedDB; });
  const service = t.mock.method(globalThis, "fetch", async () => Response.json(versions));
  let downloads = 0;
  const load = async () => {
    const cache = new LibraryCache(new AbortController().signal);
    const shown: string[] = [];
    await cache.load("devices", async () => [{ id: 1, name: String(++downloads) }], (items, verified) => {
      shown.push(items[0].name + (verified ? "!" : ""));
    });
    return shown;
  };
  assert.deepEqual(await load(), ["1!"]);
  assert.deepEqual(await load(), ["1!"]);
  versions.devices = "b";
  assert.deepEqual(await load(), ["1", "2!"]);
  versions.scope = "s2";
  assert.deepEqual(await load(), ["3!"]);
  records.set("devices", { scope: "s2", version: "b", data: [null] });
  assert.deepEqual(await load(), ["4!"]);
  service.mock.mockImplementation(async () => new Response(null, { status: 503 }));
  assert.deepEqual(await load(), ["5!"]);
  assert.equal(downloads, 5);

  await t.test("a delayed version confirms a matching preview once and only replaces stale data", async t => {
    t.mock.method(performance, "getEntriesByType", () => [{ serverTiming: [{ name: "library", description: "s2" }] }]);
    const current = records.get("devices");
    for (const outcome of ["match", "changed", "cancel"] as const) {
      const response = Promise.withResolvers<Response>();
      const preview = Promise.withResolvers<void>();
      service.mock.mockImplementation(() => response.promise);
      const controller = new AbortController();
      const cache = new LibraryCache(controller.signal);
      const events: string[] = [];
      const read = cache.prepare("devices", async () => {
        events.push("download");
        return [{ id: 1, name: "new" }];
      });
      const loading = read((items, verified) => {
        events.push("show " + items[0].name + (verified ? "!" : ""));
        preview.resolve();
      }, items => events.push("confirm " + items[0].name));
      await preview.promise;
      assert.deepEqual(events, ["show 4"]);
      if (outcome === "cancel") controller.abort();
      response.resolve(Response.json({ ...versions, devices: outcome === "changed" ? "c" : "b" }));
      await loading;
      records.set("devices", current);
      assert.deepEqual(events, outcome === "changed"
        ? ["show 4", "download", "show new!", "confirm new"]
        : outcome === "cancel" ? ["show 4"] : ["show 4", "confirm 4"]);
    }
  });

  service.mock.mockImplementation(async () => Response.json(versions));
  await t.test("preferences without valid alias metadata require a fresh read even if the cache version matches", async () => {
    const valid = { tagAliases: {}, tagAliasesRevision: "d".repeat(64) };
    let reads = 0;
    for (const data of [{}, { ...valid, tagAliases: [] }, { ...valid, tagAliasesRevision: "" }, valid]) {
      records.set("preferences", { scope: versions.scope, version: versions.preferences, data });
      const cache = new LibraryCache(new AbortController().signal);
      const received: unknown[] = [];
      await cache.load("preferences", async () => { reads++; return valid; }, snapshot => received.push(snapshot));
      assert.deepEqual(received, [valid]);
    }
    assert.equal(reads, 3);
    records.delete("preferences");
  });
  await t.test("a prepared read is shared once, never saved before display and discarded on cancellation", async () => {
    const controller = new AbortController();
    const cache = new LibraryCache(controller.signal);
    const read = cache.prepare("devices", async () => [{ id: 1, name: String(++downloads) }]);
    await read((items, verified) => {
      assert.equal(verified, true);
      assert.equal(items[0].name, "4");
    });
    assert.equal(downloads, 5, "the valid on-disk snapshot skips any extra download");
    let downloadsStarted = 0;
    const started = Promise.withResolvers<void>();
    const start = () => cache.prepare("airing", async () => {
      started.resolve();
      return [{ id: ++downloadsStarted, title: "A" }];
    });
    const airing = start();
    await started.promise;
    assert.equal(downloadsStarted, 1);
    assert.equal(records.has("airing"), false);
    await airing((items, verified) => {
      assert.equal(verified, true);
      assert.equal(items[0].id, 1);
    });
    assert.equal(downloadsStarted, 1);
    assert.equal(records.delete("airing"), true);
    const requested = Promise.withResolvers<void>();
    const failed = cache.prepare("airing", async () => {
      requested.resolve();
      throw new Error("early read failed");
    });
    await requested.promise;
    await assert.rejects(failed(() => assert.fail("failed read became visible")), /early read failed/);
    const cancelled = start();
    controller.abort();
    await cancelled(() => assert.fail("cancelled read became visible"));
    assert.equal(downloadsStarted, 1);
    assert.equal(records.has("airing"), false);
  });
  const existingPage = new LibraryCache(new AbortController().signal);
  await existingPage.load("media", async () => [{ id: 1, title: "已保存" }], () => {});
  const rows = await measureLibraryCache();
  assert.equal(rows.length, 4);
  assert.equal(rows.find(row => row.key === "media")?.bytes, Buffer.byteLength(JSON.stringify(records.get("media"))));
  assert.equal(rows.find(row => row.key === "preferences")?.bytes, 0);
  assert.equal(records.size, 2, "measuring does not delete any record");
  failClear = true;
  await assert.rejects(clearLibrarySnapshots());
  assert.deepEqual(await measureLibraryCache(), rows);
  failClear = false;
  await clearLibrarySnapshots();
  assert.ok((await measureLibraryCache()).every(row => row.bytes === 0));
  await existingPage.save("media", [{ id: 1, title: "延迟写入" }]);
  assert.equal(records.size, 0);
  assert.deepEqual(await load(), ["6!"]);
  assert.deepEqual(await load(), ["6!"]);
});

import { archiveReview } from "../app/lib/archive-review.ts";
test("archive review keeps private paths out of reports and distinguishes stale and missing evidence", () => {
  const data = [
    { id: 1, title: "one", mediaType: "visual", sourceUrl: "same", images: [{ imageHash: "abc" }],
      storageLinks: [{ state: "verified", path: "private", verifiedAt: 1, objectCount: 2 }] },
    { id: 2, title: "two", sourceUrl: "same", images: [{ imageHash: "abc" }] },
    { id: 3, title: "three", storageLinks: [{ state: "uncertain" }] },
  ] as Anime[];
  const rows = archiveReview(data, 91 * 86400000);
  assert.deepEqual(rows[0].flags, ["验证超过 90 天", "图数不符", "疑似重复"]);
  assert.deepEqual(rows[1].related, [1]);
  assert.deepEqual(rows[2].flags, ["存疑或失败", "缺来源"]);
  assert.doesNotMatch(JSON.stringify(rows), /private|same|abc/);
});

import { detailFromHistory, libraryLocation, pageForScope } from "../app/lib/library-location.ts";
test("library URL restores validated navigation fields, never free-text queries", () => {
  assert.deepEqual(libraryLocation("?media=visual&status=all&page=3&q=secret&view=oops&collection=Demo&sort=oldest"), {
    media: "visual", status: "all", page: 2, view: "acg", collection: "Demo", sort: "oldest", standalone: false,
  });
  assert.equal(libraryLocation("?page=-5").page, 0);
});

import { mediaTags, planOrganization, saveOrganization } from "../app/lib/organize-media.ts";

test("organization appends only new tags and skips missing revisions, occupied collections and excess tags", () => {
  const original = entry(1, { revision: "v1", score: 9, note: "保留", tags: ["原标签"], collection: "已有" });
  const missing = entry(2, {});
  const full = entry(3, { revision: "v2", tags: Array.from({ length: 30 }, (_, i) => String(i)) });
  const result = planOrganization([original, missing, full], { field: "tags", value: "原标签,新增，新增" });
  assert.deepEqual(result, { updates: [{ original, next: { ...original, tags: ["原标签", "新增"] } }], skipped: 2 });
  assert.deepEqual(original.tags, ["原标签"]);
  assert.equal(planOrganization([original], { field: "collection", value: "换组" }).skipped, 1);
  assert.equal(planOrganization([{ ...original, mediaType: "visual" }], { field: "status", value: "wish" }).skipped, 1);
  assert.deepEqual(planOrganization([original], { field: "status", value: "wish" }).updates[0].next, { ...original, status: "wish" });
});

test("organization respects exact stored tags through serialization and stops on cancel or conflict", async () => {
  const tags = ["Project Sekai", "北,南", "朝、夕", "原，文"];
  const items = [1, 2, 3].map(id => entry(id, { revision: "v" + id, tags, note: "memo", score: 9 }));
  const { updates } = planOrganization(items, { field: "tags", value: "追加 一,Project Sekai" });
  const controller = new AbortController();
  const saved: number[] = [];
  await saveOrganization(updates, controller.signal, async (next, original) => {
    assert.deepEqual(mediaTags(next), [...tags, "追加 一"]);
    assert.equal(next.score, original.score);
    assert.equal(next.note, original.note);
    saved.push(next.id);
    controller.abort();
  }, () => {});
  assert.deepEqual(saved, [1]);
  await assert.rejects(saveOrganization(updates, new AbortController().signal, async next => {
    saved.push(next.id);
    if (next.id === 2) throw new Error("conflict");
  }, () => {}), /conflict/);
  assert.deepEqual(saved, [1, 1, 2]);
});

test("archive review recognizes supported source IDs without trusting empty labels", () => {
  const rows = archiveReview([
    { id: 1, metadata: { tmdbId: 123 } },
    { id: 2, metadata: { vndbId: "v42" } },
    { id: 3, metadata: { sources: { anilist: "456" } } },
    { id: 4, metadata: { sources: { google_books: "volume" } } },
    { id: 5, metadata: { identifiers: { isbn13: "9781234567890" } } },
    { id: 6, pixivPid: " ", metadata: { sources: { anilist: " " } } },
    { id: 7, metadata: { provider: "tmdb", sources: { other: "label" } } },
  ] as Anime[], 0);
  assert.deepEqual(rows.filter(row => row.flags.includes("缺来源")).map(row => row.id), [6, 7]);
});

test("archive review groups per-image sources with work sources, without exposing URLs", () => {
  const url = "https://example.invalid/one";
  const rows = archiveReview([
    entry(1, { images: [{ sourceUrl: " " + url + " " }, { sourceUrl: url }] }),
    entry(2, { images: [{ sourceUrl: url }] }),
    entry(3, { twitterSource: "other\n" + url }),
    entry(4, { images: [{ sourceUrl: " " }] }),
  ], 0);
  assert.deepEqual(rows.map(row => row.related), [[2, 3], [1, 3], [1, 2], []]);
  assert.doesNotMatch(JSON.stringify(rows), /example|other/);
});

test("archive review never counts shared music pages, images or storage manifests as audio duplicates", () => {
  const shared = {
    title: "Track", musicArtist: "Band", musicAlbum: "Album", sourceUrl: "album", twitterSource: "post", pixivPid: "123",
    images: [{ sourceUrl: "sleeve", imageHash: "a".repeat(64) }],
    storageLinks: [{ provider: "local", state: "verified", objectCount: 1, manifestSha256: "b".repeat(64) }],
  } satisfies Partial<Anime>;
  const rows = archiveReview([
    entry(1, { ...shared, mediaType: "music" }),
    entry(2, { ...shared, mediaType: "music" }),
    entry(3, { ...shared, mediaType: "music", title: "Other" }),
    entry(4, { ...shared, mediaType: "visual" }),
    entry(5, { ...shared, mediaType: "video" }),
  ], 0);
  assert.deepEqual(rows.map(row => row.related), [[], [], [], [5], [4]]);
});

test("archive review matches files despite renaming and compares decoded music only within the same edition and format", () => {
  const file = "a1".repeat(32);
  const pcm = "b2".repeat(32);
  function song(id: number, identifiers: Record<string, string>, fields: Partial<Anime> = {}) {
    return entry(id, { mediaType: "music", title: "New Track", musicAlbum: "EP", ...fields,
      metadata: normalizeMediaMetadata({ identifiers: { audioPcmSha256: pcm, audioSampleRate: "44100", audioChannels: "2", ...identifiers } }) });
  }
  const rows = archiveReview([
    song(1, { audioFileSha256: file }),
    song(2, { audioFileSha256: file.toUpperCase() }, { title: "Renamed" }),
    song(3, { audioFileSha256: "c".repeat(64), audioPcmSha256: pcm.toUpperCase() }, { title: "new   track", musicAlbum: "ＥＰ" }),
    song(4, {}, { title: "New Track (TV Size)" }),
    song(5, {}, { musicAlbum: "Album" }),
    song(6, { audioChannels: "1" }),
    song(7, { audioSampleRate: "48000" }),
    song(8, { audioPcmSha256: "d".repeat(64) }),
    song(9, { audioFileSha256: file }),
  ], 0);
  assert.deepEqual(rows.map(row => row.related), [[2, 9, 3], [1, 9], [1, 9], [], [], [], [], [], [1, 2, 3]]);
  assert.deepEqual(rows.filter(row => row.flags.includes("疑似重复")).map(row => row.id), [1, 2, 3, 9]);
  assert.doesNotMatch(JSON.stringify(rows), /(?:a1|b2){32}/i);
});

test("archive review rejects malformed or incomplete music evidence", () => {
  const pcm = "a".repeat(64);
  for (const [audioPcmSha256, audioSampleRate, audioChannels] of [
    ["z".repeat(64), "44100", "2"], [pcm, "", "2"], [pcm, "48000", "0"], [pcm, "44.1", "2"], [pcm, "44100", "-2"],
  ]) {
    const metadata = normalizeMediaMetadata({ identifiers: { audioFileSha256: "short", audioPcmSha256, audioSampleRate, audioChannels } });
    const rows = archiveReview([1, 2].map(id => entry(id, { mediaType: "music", title: "Song", metadata })), 0);
    assert.deepEqual(rows.map(row => row.related), [[], []]);
  }
});

test("archive review accepts local music sources only with a file digest and a verified local path", () => {
  const link = { provider: "local", state: "verified", verifiedAt: 1, path: "private.flac" } as const;
  const local = { mediaType: "music", source: "local", storageLinks: [link] } satisfies Partial<Anime>;
  function source(id: number, fields: Partial<Anime> = {}) {
    return entry(id, { ...local, metadata: normalizeMediaMetadata({ identifiers: { audioFileSha256: String(id).repeat(64) } }), ...fields });
  }
  const rows = archiveReview([
    source(1),
    source(2, { metadata: normalizeMediaMetadata({ identifiers: { audioFileSha256: "invalid" } }) }),
    source(3, { source: "manual" }),
    source(4, { storageLinks: [{ ...link, provider: "cloud" }] }),
    source(5, { storageLinks: [{ ...link, state: "linked" }] }),
    source(6, { storageLinks: [{ ...link, path: " " }] }),
    source(7, { mediaType: "video" }),
  ], 91 * 86400000);
  assert.deepEqual(rows[0].flags, ["验证超过 90 天"]);
  assert.deepEqual(rows.filter(row => row.flags.includes("缺来源")).map(row => row.id), [2, 3, 4, 5, 6, 7]);
  assert.doesNotMatch(JSON.stringify(rows), /private/);
});

test("pagination restores only within the matching library and validates detail markers", () => {
  for (const [search, expected] of [
    ["?page=3", [2, 0, 0]],
    ["?media=visual&page=3", [0, 2, 0]],
    ["?view=devices&media=visual&page=3", [0, 0, 2]],
  ] as const) {
    assert.deepEqual((["media", "gallery", "devices"] as const).map(scope => pageForScope(search, scope)), expected);
  }
  assert.equal(detailFromHistory({ libraryDetail: 3 }), 3);
  for (const state of [null, {}, { libraryDetail: "3" }, { libraryDetail: -1 }, { libraryDetail: 2.5 }]) {
    assert.equal(detailFromHistory(state), undefined);
  }
});

test("focus checks retry after an unavailable baseline and notify once per recovered data version", async t => {
  const version = { scope: "s1", media: "m", devices: "d", preferences: "p", airing: "air-100" };
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    if (calls === 1) throw new Error("offline");
    if (calls === 2) return new Response(null, { status: 503 });
    return Response.json(version);
  });
  const controller = new AbortController();
  const cache = new LibraryCache(controller.signal);
  assert.equal(await cache.changedSinceLoad(), false);
  assert.equal(await cache.changedSinceLoad(), true, "unverified snapshot needs a one-time refresh prompt");
  assert.equal(await cache.changedSinceLoad(), false);
  version.airing = "air-101";
  assert.equal(await cache.changedSinceLoad(), false);
  version.devices = "new";
  assert.equal(await cache.changedSinceLoad(), true);
  assert.equal(await cache.changedSinceLoad(), false);
  controller.abort();
  assert.equal(await cache.changedSinceLoad(), false);
  assert.equal(calls, 7);
});

test("airing time buckets expire cached schedules without repeating a cloud change alert", async t => {
  const version = { scope: "s1", media: "m", devices: "d", preferences: "p", airing: "air-100" };
  t.mock.method(globalThis, "fetch", async () => Response.json(version));
  const cache = new LibraryCache(new AbortController().signal);
  version.airing = "air-101";
  assert.equal(await cache.changedSinceLoad(), false);
  assert.equal(await cache.changedSinceLoad(), false);
  for (const section of ["airing", "media", "devices", "preferences"] as const) {
    version[section] = section + "-new-101";
    assert.equal(await cache.changedSinceLoad(), true);
    version.airing = "airing-new-102";
    assert.equal(await cache.changedSinceLoad(), false);
  }
});

test("restored shared gallery URLs retain the ref and opt into wall previews only for trusted shapes", () => {
  const src = "/api/media-assets?v=000123&ref=0";
  for (const url of [src, "/api/media-assets?ref=12&v=abcdefghijklmnop"]) {
    assert.equal(previewUrl(url), url + "&preview=wall");
    assert.equal(previewUrl(previewUrl(url)), previewUrl(url));
  }
  for (const url of [src + "&ref=1", src + "&v=1", src + "&extra=1", src + "#fragment",
      src + "&preview=no", src + "x", src.replace("000123", "0"), src.replace("000123", "bad"),
      "https://external.invalid" + src, "//external.invalid" + src]) assert.equal(previewUrl(url), url);
});
