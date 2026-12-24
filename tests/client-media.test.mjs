import assert from "node:assert/strict";
import { test } from "node:test";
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
