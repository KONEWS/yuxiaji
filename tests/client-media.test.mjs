import assert from "node:assert/strict";
import { test } from "node:test";
import {
  countTags,
  hiddenTagLabels,
  mediaSearchGroups,
  mediaSearchIndex,
  compareMedia,
} from "../app/lib/library-filters.ts";
import {
  editableSourceIds,
  primarySupplementalProvider,
  mergeCatalogDetail,
  mediaFromDetail,
} from "../app/lib/client/detail-record.ts";
import { ClientApiError } from "../app/lib/client/http.ts";
import { MediaSaveQueue } from "../app/lib/client/media-save-queue.ts";
import { mediaPayload, normalizeLoadedAnime } from "../app/lib/client/media-record.ts";
import { emptyAddForm, mediaFromDraft } from "../app/lib/client/media-draft.ts";
import { devicePayload, formForDevice, normalizeDevice } from "../app/lib/client/device-form.ts";

const stored = {
  id: 12,
  revision: "v1",
  title: "星光",
  progress: 1,
  total: 12,
  status: "watching",
  mediaType: "anime",
  tags: ["北,南", "夏"],
  characterTags: ["夏", "朝、夕"],
  note: "保留笔记",
  storageLinks: [{ id: 22, provider: "baidu", path: "/fixture" }],
};
const original = normalizeLoadedAnime(stored);
const updated = (patch = {}) => ({ ok: true, subject: { ...stored, revision: "v2", ...patch } });

function fixture(save, remove = async () => ({ ok: true })) {
  const queue = new MediaSaveQueue({ save, remove });
  queue.load([original], true);
  const statuses = new Map();
  const commits = [];
  const status = (key, error) => (error === undefined ? statuses.delete(key) : statuses.set(key, error));
  const observer = { status, committed: (key, saved, latest) => commits.push({ key, saved, latest }) };
  return {
    queue,
    commits,
    statuses,
    write: (item, base, original, ready = true) => queue.save({ item, original }, base, ready, observer),
    discard: (id, visible) => queue.discardDetail(id, visible, status),
    erase: (id) => queue.remove(id, status),
  };
}

test("two rapid edits serialize per item, adopt the revision and keep the latest UI", async () => {
  const requests = [];
  const first = Promise.withResolvers();
  const fx = fixture(async (body) => {
    requests.push(body);
    if (requests.length === 1) return first.promise;
    return updated({ progress: 2, score: 9, revision: "v3" });
  });
  const next = { ...original, progress: 2 };
  const a = fx.write(next, original);
  const b = fx.write({ ...next, score: 9 }, next);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(requests, [{ id: 12, expectedRevision: "v1", progress: 2 }]);
  assert.deepEqual(fx.queue.snapshot(), [original]);
  first.resolve(updated({ progress: 2 }));
  await Promise.all([a, b]);
  assert.deepEqual(requests[1], { id: 12, expectedRevision: "v2", score: 9 });
  assert.deepEqual(
    fx.commits.map((c) => c.latest),
    [false, true],
  );
  assert.equal(fx.queue.current(12).revision, "v3");
  assert.equal(fx.statuses.size, 0);
});

test("a failed partial edit survives a subsequent edit without resending unedited fields", async () => {
  const requests = [];
  const fx = fixture(async (body) => {
    requests.push(body);
    if (requests.length === 1) throw new Error("offline");
    return updated({ progress: 3, note: "新笔记" });
  });
  const next = { ...original, progress: 3 };
  await assert.rejects(fx.write(next, original), /offline/);
  assert.equal(fx.statuses.get(12), "offline");
  assert.equal(fx.queue.failedDraft(12).item, next);
  assert.equal(fx.queue.current(12), original);
  await fx.write({ ...next, note: "新笔记" }, next);
  assert.deepEqual(requests[1], { id: 12, expectedRevision: "v1", progress: 3, note: "新笔记" });
  assert.equal(fx.queue.failedDraft(12), undefined);
});

test("detail conflict and discard preserve an unrelated pending progress edit", async () => {
  let count = 0;
  const fx = fixture(async () => {
    count++;
    throw new Error("offline");
  });
  const next = { ...original, progress: 3 };
  await assert.rejects(fx.write(next, original), /offline/);
  await assert.rejects(fx.write({ ...next, note: "draft" }, next, { ...original, revision: "v0" }), {
    code: "media_conflict",
  });
  assert.equal(count, 1);
  fx.discard(12, next);
  assert.deepEqual(fx.queue.failedDraft(12), { item: next });
  assert.equal(fx.queue.hasChanges(12), true);
  assert.equal(fx.queue.current(12).note, "保留笔记");
});

test("cached previews, removed targets and unconfirmed reads never turn into creates", async () => {
  const fx = fixture(() => assert.fail("no writes"));
  fx.queue.load([], true);
  await assert.rejects(fx.write({ ...original, note: "draft" }, original, original), /移除/);
  fx.discard(12, original);
  assert.equal(fx.statuses.size, 0);
  fx.queue.load([original], false);
  await assert.rejects(fx.write(original, original), /尚未读取/);
  await assert.rejects(fx.write(original, original, undefined, false), /请等待/);
  assert.deepEqual(fx.queue.snapshot(), []);
});

test("lost creation receipt replays identical payload and key before patching the new id", async () => {
  const requests = [];
  const fx = fixture(async (body) => {
    requests.push(body);
    if (requests.length === 1) throw new Error("reply lost");
    return updated({ id: 99, title: body.title });
  });
  const item = mediaFromDraft({ ...emptyAddForm(), title: "初稿" }, -1, 100);
  await assert.rejects(fx.write(item), /reply lost/);
  await fx.write({ ...item, title: "再编辑" });
  assert.equal(requests.length, 3);
  assert.ok(requests[0].idempotencyKey);
  assert.deepEqual(requests[0], requests[1]);
  assert.deepEqual(requests[2], { id: 99, expectedRevision: "v2", title: "再编辑" });
  assert.equal(fx.queue.keyFor(99), -1);
  assert.equal(fx.queue.current(99).title, "再编辑");
  assert.equal(fx.queue.hasChanges(99), false);
});

test("only pre-reservation validation allows a corrected creation payload", async () => {
  const requests = [];
  const fx = fixture(async (body) => {
    requests.push(body);
    if (requests.length === 1) throw new ClientApiError("invalid", 400, "media_input_invalid");
    return updated({ id: 98, title: body.title });
  });
  const item = mediaFromDraft({ ...emptyAddForm(), title: "初稿" }, -2, 100);
  await assert.rejects(fx.write(item), /invalid/);
  await fx.write({ ...item, title: "更正" });
  assert.equal(requests.length, 2);
  assert.equal(requests[1].title, "更正");
  assert.equal(requests[1].idempotencyKey, requests[0].idempotencyKey);
});

test("delete waits for an in-flight creation, removes the server id and suppresses stale append", async () => {
  const first = Promise.withResolvers();
  const removed = [];
  const fx = fixture(
    () => first.promise,
    async (id) => {
      removed.push(id);
      return { ok: true };
    },
  );
  const item = mediaFromDraft({ ...emptyAddForm(), title: "临时" }, -3, 100);
  const save = fx.write(item);
  const erase = fx.erase(-3);
  await assert.rejects(fx.write(item), /正在移除/);
  assert.deepEqual(removed, []);
  first.resolve(updated({ id: 101 }));
  await save;
  assert.deepEqual(await erase, new Set([-3, 101]));
  assert.deepEqual(removed, [101]);
  assert.equal(fx.commits[0].latest, false);
  assert.equal(fx.queue.current(101), undefined);
  assert.equal(fx.statuses.size, 0);
});

test("failed deletion after saving keeps the newest snapshot and releases the row", async () => {
  const fx = fixture(
    async () => updated({ progress: 3 }),
    async () => {
      throw new Error("not removed");
    },
  );
  const save = fx.write({ ...original, progress: 3 }, original);
  const erase = fx.erase(12);
  await save;
  await assert.rejects(erase, /not removed/);
  assert.equal(fx.queue.current(12).progress, 3);
  assert.equal(fx.statuses.size, 0);
  await fx.write({ ...original, progress: 4 }, fx.queue.current(12));
});

test("a different id in a save receipt cannot replace another collection item", async () => {
  const fx = fixture(async () => updated({ id: 103 }));
  await assert.rejects(fx.write({ ...original, progress: 2 }, original), /未确认/);
  assert.deepEqual(fx.queue.snapshot(), [original]);
  assert.equal(fx.queue.failedDraft(12).item.progress, 2);
});

test("partial payloads keep legacy personal tags intact and leave storage links out", () => {
  assert.deepEqual(original.tags, ["北,南", "夏", "朝、夕"]);
  assert.deepEqual(original.storageLinks, stored.storageLinks);
  const payload = mediaPayload(original);
  assert.deepEqual(payload.tags, original.tags);
  for (const field of ["storageLinks", "id", "revision", "images"])
    assert.equal(Object.hasOwn(payload, field), false);
});

test("gallery draft uses its cover and sends no rating, even for a legacy row", () => {
  const images = [
    { id: 2, url: "/one.webp", thumbnail: "/one.webp" },
    { id: 3, url: "/two.webp", thumbnail: "/two.webp", isCover: true },
  ];
  const draft = mediaFromDraft({ ...emptyAddForm(), title: "画册", mediaType: "visual", images }, -4, 100);
  assert.equal(draft.thumbnail, "/two.webp");
  const item = normalizeLoadedAnime({ ...mediaPayload(draft), id: 7, score: 10, globalScore: 8.2 });
  const payload = mediaPayload(item);
  assert.equal(payload.images.length, 2);
  assert.equal(payload.images[1].isCover, true);
  for (const field of ["score", "globalScore"]) assert.equal(Object.hasOwn(payload, field), false);
});

test("device edits round-trip fixed ids, timestamps and tags containing punctuation", () => {
  const device = normalizeDevice({
    id: 102,
    name: "耳机",
    tags: ["北,南", "朝、夕"],
    updatedAt: 98765,
    price: 12.33,
  });
  const patch = devicePayload({ ...formForDevice(device, "audio"), name: "耳机二代" }, device);
  assert.equal(patch.id, 102);
  assert.equal(patch.expectedUpdatedAt, 98765);
  assert.equal(patch.price, 12.33);
  assert.deepEqual(patch.tags, device.tags);
});

test("a blocked write must not hold up unrelated media or leak its pending fields", async () => {
  const slow = Promise.withResolvers();
  const next = normalizeLoadedAnime({ ...stored, id: 13, title: "次日" });
  const requests = [];
  const fx = fixture(async (body) => {
    requests.push(body);
    if (body.id === 12) return slow.promise;
    return updated({ ...next, revision: "second", progress: 5 });
  });
  fx.queue.load([original, next], true);
  const one = fx.write({ ...original, note: "第一条备注" }, original);
  const two = fx.write({ ...next, progress: 5 }, next);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fx.queue.current(12), original);
  assert.deepEqual(requests[1], { id: 13, expectedRevision: "v1", progress: 5 });
  assert.equal(fx.queue.current(13).revision, "second");
  slow.resolve(updated({ note: "第一条备注" }));
  await Promise.all([one, two]);
  assert.equal(fx.queue.current(12).note, "第一条备注");
  assert.equal(fx.queue.current(13).note, "保留笔记");
  assert.equal(fx.statuses.size, 0);
});

test("deletion failure during creation restores the server number and permits retry by that number", async () => {
  const ids = [];
  const fx = fixture(
    async () => updated({ id: 101 }),
    async (id) => {
      ids.push(id);
      return { ok: ids.length > 1 };
    },
  );
  const draft = mediaFromDraft({ ...emptyAddForm(), title: "临时" }, -2, 100);
  const save = fx.write(draft);
  const erase = fx.erase(-2);
  await save;
  await assert.rejects(erase, /未确认删除/);
  assert.equal(fx.queue.current(-2).id, 101);
  assert.equal(fx.queue.current(-2), fx.queue.current(101));
  assert.equal(fx.queue.keyFor(101), -2);
  await fx.erase(101);
  assert.deepEqual(ids, [101, 101]);
  assert.deepEqual(fx.queue.snapshot(), [original]);
  assert.equal(fx.queue.keyFor(101), 101);
});

test("a negative save acknowledgement keeps the previous snapshot and draft for retry", async () => {
  const fx = fixture(async () => ({ ...updated({ progress: 10 }), ok: false }));
  await assert.rejects(fx.write({ ...original, progress: 10 }, original), /未确认/);
  assert.equal(fx.queue.current(12), original);
  assert.equal(fx.queue.failedDraft(12).item.progress, 10);
});

test("a delete after a lost create response only removes the id returned on replay", async () => {
  const requests = [];
  const removed = [];
  const fx = fixture(
    async (body) => {
      requests.push(body);
      if (requests.length === 1) throw new Error("no reply");
      return updated({ id: 77 });
    },
    async (id) => {
      removed.push(id);
      return { ok: true };
    },
  );
  const draft = mediaFromDraft({ ...emptyAddForm(), title: "临时" }, -3, 100);
  await assert.rejects(fx.write(draft), /no reply/);
  await fx.erase(-3);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0], requests[1]);
  assert.deepEqual(removed, [77]);
  assert.equal(fx.queue.hasChanges(-3), false);
  assert.deepEqual(fx.queue.snapshot(), [original]);
});

test("search covers gallery, music and storage paths without counting hidden aliases", () => {
  const prefs = { aliases: { 春: "花开", 花: "花开" }, hidden: ["春"], pinned: [] };
  const rows = [
    original,
    normalizeLoadedAnime({ id: 20, title: "晨", type: "music", musicArtist: "Fixture Artist" }),
    normalizeLoadedAnime({ id: 21, title: "画", mediaType: "visual", author: "FIxTURE" }),
    normalizeLoadedAnime({ id: 22, title: "fixture", mediaType: "visual", tags: ["春"] }),
    normalizeLoadedAnime({ id: 23, title: "fixture", mediaType: "game", tags: ["花"] }),
  ];
  const hidden = hiddenTagLabels(prefs);
  const index = mediaSearchIndex(rows);
  assert.deepEqual(
    [...mediaSearchGroups(rows, index, "fixture", hidden, prefs)],
    [
      ["anime", 1],
      ["music", 1],
      ["visual", 1],
    ],
  );
  assert.equal(mediaSearchGroups(rows, null, "fixture", hidden, prefs).size, 0);
  assert.deepEqual([...mediaSearchGroups(rows, index, "/fixture", hidden, prefs)], [["anime", 1]]);
});

test("tag counts deduplicate aliases per item and creation order ignores edits", () => {
  const prefs = { aliases: { 椿: "花", 樱: "花" }, pinned: ["樱"], hidden: [] };
  const rows = [
    { ...original, updatedAt: 900, tags: ["椿", "樱"] },
    { ...original, id: 13, updatedAt: 10, tags: ["椿"] },
  ];
  assert.deepEqual(countTags(rows, prefs), [
    { label: "花", rawTags: ["椿", "樱"], count: 2, pinned: true, hidden: false },
  ]);
  assert.deepEqual(
    rows.toSorted((a, b) => compareMedia(a, b, "newest")).map((row) => row.id),
    [13, 12],
  );
  assert.deepEqual(
    rows.toSorted((a, b) => compareMedia(a, b, "oldest")).map((row) => row.id),
    [12, 13],
  );
});

const edited = normalizeLoadedAnime({
  ...stored,
  source: "bangumi",
  subjectId: 42,
  score: 9,
  globalScore: 8.1,
  jp: "原名",
  image: "/local-cover",
  metadata: {
    overview: "手写简介",
    overviewOverride: true,
    coverZoom: 175,
    coverOffsetY: -22,
    sources: { bangumi: "42", ndl: "book", anilist: "123" },
  },
});
const result = {
  id: 55,
  title: "新标题",
  originalTitle: "新原名",
  summary: "新简介",
  total: 24,
  score: 7.2,
  image: "/new-cover",
  metadata: { sources: { mangadex: "volume" } },
};
const primary = { isVndb: false, targetSubjectId: 55, targetVndbId: "", targetSupplementalId: "" };
const allowAll = { title: true, cover: true, overview: true, score: true };

test("catalog matching honors the four field preferences and never edits the open record", () => {
  const before = structuredClone(edited);
  const next = mergeCatalogDetail(
    edited,
    result,
    { title: false, cover: false, overview: false, score: false },
    primary,
  );
  assert.equal(next.subjectId, 55);
  assert.equal(next.title, edited.title);
  assert.equal(next.jp, edited.jp);
  assert.equal(next.note, edited.note);
  assert.equal(next.globalScore, 8.1);
  assert.equal(next.image, edited.image);
  assert.equal(next.metadata.overview, "手写简介");
  assert.equal(next.metadata.overviewOverride, true);
  assert.equal(next.metadata.coverZoom, 175);
  assert.equal(next.metadata.coverOffsetY, -22);
  assert.deepEqual(next.tags, edited.tags);
  assert.deepEqual(next.storageLinks, edited.storageLinks);
  assert.deepEqual(editableSourceIds(next), { ndl: "book", anilist: "123", mangadex: "volume" });
  assert.equal(primarySupplementalProvider(next), undefined);
  assert.deepEqual(edited, before);
});

test("refreshing a different cover resets its framing without replacing personal scores", () => {
  const next = mergeCatalogDetail(edited, result, allowAll, primary);
  assert.equal(next.score, 9);
  assert.equal(next.globalScore, 7.2);
  assert.equal(next.title, "新标题");
  assert.equal(next.jp, "新原名");
  assert.equal(next.metadata.overview, "新简介");
  assert.equal(next.metadata.overviewOverride, false);
  assert.equal(next.metadata.coverZoom, 100);
  assert.equal(next.metadata.coverOffsetY, 0);
  const same = mergeCatalogDetail(edited, { ...result, image: edited.image }, allowAll, primary);
  assert.equal(same.metadata.coverZoom, 175);
});

test("supplemental ids stay distinct from the primary media id and empty source fields can be cleared", () => {
  const next = mergeCatalogDetail(edited, result, allowAll, {
    ...primary,
    changedSupplementalProvider: "anilist",
    targetSupplementalId: "658",
  });
  assert.equal(next.id, edited.id);
  assert.equal(next.subjectId, undefined);
  assert.equal(primarySupplementalProvider(next), "anilist");
  const saved = mediaFromDetail(
    { ...next, progress: 26, status: "wish" },
    {
      sourceIdDrafts: { ndl: "" },
      detailVndbId: "",
      previewTags: edited.tags,
      now: 240,
    },
  );
  assert.deepEqual(saved.metadata.sources, { bangumi: "42", anilist: "658", mangadex: "volume" });
  assert.equal(saved.progress, 24);
  assert.equal(saved.status, "watching");
  assert.equal(saved.updatedAt, 240);
  assert.equal(saved.revision, edited.revision);
  assert.deepEqual(saved.tags, edited.tags);
  assert.deepEqual(saved.characterTags, []);
});

test("a VNDB binding updates the subject id, while gallery, film and video edits never acquire one", () => {
  const next = mergeCatalogDetail({ ...edited, mediaType: "game" }, result, allowAll, {
    ...primary,
    isVndb: true,
    targetVndbId: "v83",
  });
  const edits = { sourceIdDrafts: {}, detailVndbId: "v83", previewTags: edited.tags, now: 250 };
  const saved = mediaFromDetail(next, edits);
  assert.equal(saved.subjectId, 83);
  assert.equal(saved.metadata.vndbUrl, "https://vndb.org/v83");
  assert.equal(saved.source, "vndb");
  for (const mediaType of ["visual", "movie", "tv", "video"]) {
    const record = mediaFromDetail({ ...edited, mediaType }, edits);
    assert.equal(record.subjectId, undefined);
    assert.equal(record.progress, mediaType === "tv" ? 1 : 0);
    assert.equal(record.total, mediaType === "tv" ? 12 : 1);
    if (mediaType === "visual") assert.equal(record.image, undefined);
    if (mediaType === "video") assert.equal(record.source, "manual");
  }
});
