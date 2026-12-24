import type { Anime } from "../tracker-types";
import { normalizeMediaMetadata } from "../constants.ts";
import { changedFields, mergePendingChanges, requireMediaTarget } from "../client-save-state.ts";
import { ClientApiError } from "./http.ts";
import { mediaPayload, normalizeLoadedAnime } from "./media-record.ts";
import { saveMedia, removeMedia, type MediaRecordPayload, type MediaUpdatePayload } from "./media.ts";

type PendingChange = { patch: MediaUpdatePayload; originalRevision?: string };
type Creation = { key: string; payload: MediaRecordPayload; correctable?: boolean };
type Draft = { item: Anime; original?: Anime };

type RowQueue = {
  key: number;
  version: number;
  changes: Map<number, PendingChange>;
  serverId?: number;
  creation?: Creation;
  failed?: Draft;
  tail?: Promise<Anime>;
  removing?: boolean;
};

type MediaTransport = { save: typeof saveMedia; remove: typeof removeMedia };

export type SaveObserver = {
  status: (key: number, message: string | undefined) => void;
  committed: (key: number, saved: Anime, latest: boolean) => void;
};

function changeFor(full: MediaRecordPayload, item: Anime, base?: Anime, original?: Anime): PendingChange {
  const patch: MediaUpdatePayload = base ? changedFields(full, mediaPayload(base)) : full;
  if (base && patch.metadata) {
    patch.metadata = changedFields(normalizeMediaMetadata(item.metadata), normalizeMediaMetadata(base.metadata));
  }
  return { patch, originalRevision: original ? original.revision || "" : undefined };
}

/** A temporary id can acquire a server id while another edit is waiting. Keep both
 * names on the same queue and only put server-confirmed snapshots in the cache. */
export class MediaSaveQueue {
  private persisted = new Set<number>();
  private confirmed = new Map<number, Anime>();
  private rows = new Map<number, RowQueue>();
  private localIds = new Map<number, number>();
  private readonly transport: MediaTransport;

  constructor(transport: MediaTransport = { save: saveMedia, remove: removeMedia }) {
    this.transport = transport;
  }

  load(items: Anime[], confirmed: boolean) {
    const persisted = new Set<number>();
    const snapshots = confirmed ? new Map<number, Anime>() : undefined;
    for (const item of items) {
      persisted.add(item.id);
      snapshots?.set(item.id, item);
    }
    this.persisted = persisted;
    if (snapshots) this.confirmed = snapshots;
  }

  snapshot() {
    return Array.from(this.confirmed.values());
  }
  current(id: number) {
    return this.confirmed.get(this.rows.get(id)?.serverId ?? id);
  }
  isPersisted(id: number) {
    return this.persisted.has(id);
  }
  updateSnapshot(item: Anime) {
    this.confirmed.set(item.id, item);
  }
  keyFor(id: number) {
    return this.localIds.get(id) ?? id;
  }
  hasChanges(id: number) {
    return Boolean(this.rows.get(this.keyFor(id))?.changes.size);
  }
  failedDraft(key: number) {
    return this.rows.get(key)?.failed;
  }

  private rowFor(id: number): RowQueue {
    const key = this.keyFor(id);
    let row = this.rows.get(key);
    if (!row) {
      row = { key, version: 0, changes: new Map() };
      this.rows.set(key, row);
    }
    return row;
  }

  private remember(row: RowQueue, saved: Anime) {
    this.updateSnapshot(saved);
    this.persisted.add(saved.id);
    if (saved.id !== row.key) {
      row.serverId = saved.id;
      this.localIds.set(saved.id, row.key);
    }
  }

  private async write(payload: MediaUpdatePayload) {
    const { ok, subject } = await this.transport.save(payload);
    if (
      ok !== true ||
      !subject ||
      !Number.isSafeInteger(subject.id) ||
      subject.id <= 0 ||
      (payload.id && subject.id !== payload.id)
    ) {
      throw new Error("服务器未确认保存结果，请核对收藏后重试。");
    }
    return normalizeLoadedAnime(subject);
  }

  private async create(row: RowQueue, full: MediaRecordPayload) {
    // An ambiguous failure can mean the server committed. Retry the original
    // payload under the same key before sending changes made since that attempt.
    if (!row.creation || row.creation.correctable) {
      row.creation = { key: row.creation?.key ?? crypto.randomUUID(), payload: full };
    }
    const creation = row.creation;
    let created: Anime;
    try {
      created = await this.write({ ...creation.payload, idempotencyKey: creation.key });
    } catch (error) {
      // This validation runs before the idempotency reservation.
      if (error instanceof ClientApiError && error.status === 400 && error.code === "media_input_invalid") {
        creation.correctable = true;
      }
      throw error;
    }
    this.remember(row, created);
    const edits = changedFields(full, creation.payload);
    if (!Object.keys(edits).length) return created;
    if (!created.revision) throw new Error("尚未读取到云端最新收藏，请刷新后重试。");
    return this.write({ ...edits, id: created.id, expectedRevision: created.revision });
  }

  save(draft: Draft, visible: Anime | undefined, ready: boolean, observer: SaveObserver): Promise<Anime> {
    const { item, original } = draft;
    const row = this.rowFor(item.id);
    if (row.removing) return Promise.reject(new Error("条目正在移除，请等待操作完成。"));
    const version = ++row.version;
    const full = mediaPayload(item);
    const base = original || visible || this.current(item.id);
    row.changes.set(version, changeFor(full, item, base, original));
    const requiresExisting = Boolean(original || item.revision || this.isPersisted(item.id) || row.serverId);
    const loadedAtEnqueue = !this.isPersisted(item.id) || this.confirmed.has(item.id);
    observer.status(row.key, "");

    const commit = async () => {
      if (!ready) throw new Error("请等待收藏读取成功后再保存");
      const id = row.serverId ?? (this.isPersisted(item.id) ? item.id : undefined);
      requireMediaTarget(id, requiresExisting, original?.id);
      if (!id) return this.create(row, full);
      const confirmed = this.current(id);
      if (!loadedAtEnqueue || !confirmed?.revision) throw new Error("尚未读取到云端最新收藏，请刷新后重试。");
      const pending = [...row.changes.entries()].filter(([key]) => key <= version).map(([, change]) => change);
      if (
        pending.some(
          (change) => change.originalRevision !== undefined && change.originalRevision !== confirmed.revision,
        )
      ) {
        throw new ClientApiError(
          "编辑期间收藏已更新，请保留草稿并重新打开最新收藏核对，不能直接覆盖。",
          409,
          "media_conflict",
        );
      }
      const patch = mergePendingChanges(pending.map((change) => change.patch));
      return this.write({ ...patch, id, expectedRevision: confirmed.revision });
    };

    // A failed edit stays in the pending patch set. Only a successful write
    // at or after its version can acknowledge it, even if more edits arrived.
    const previous = row.tail || Promise.resolve();
    const task = previous
      .catch(() => undefined)
      .then(commit)
      .then((saved) => {
        this.remember(row, saved);
        for (const key of row.changes.keys()) if (key <= version) row.changes.delete(key);
        const latest = row.version === version;
        observer.committed(row.key, saved, latest);
        if (latest) {
          row.failed = undefined;
          row.creation = undefined;
          observer.status(row.key, undefined);
        }
        return saved;
      })
      .catch((error) => {
        if (row.version === version || (row.removing && row.version === version + 1)) {
          row.failed = draft;
          observer.status(row.key, error instanceof Error ? error.message : "媒体保存失败");
        }
        throw error;
      })
      .finally(() => {
        if (row.tail === task) row.tail = undefined;
      });
    row.tail = task;
    return task;
  }

  discardDetail(id: number, visible: Anime | undefined, status: SaveObserver["status"]) {
    const row = this.rows.get(this.keyFor(id));
    if (!row?.changes.size) return;
    for (const [version, change] of row.changes) {
      if (change.originalRevision !== undefined) row.changes.delete(version);
    }
    if (row.changes.size) {
      if (visible) row.failed = { item: visible };
      return;
    }
    row.failed = undefined;
    row.creation = undefined;
    status(row.key, undefined);
  }

  private async recoverCreation(row: RowQueue) {
    const creation = row.creation;
    if (!creation || creation.correctable) return;
    try {
      const saved = await this.write({ ...creation.payload, idempotencyKey: creation.key });
      this.remember(row, saved);
      return saved.id;
    } catch (error) {
      if (error instanceof ClientApiError && error.code === "operation_resource_missing") return;
      throw error;
    }
  }

  /** Single and bulk deletion use the same ordering and id recovery rules.
   * Invalidate the last edit before waiting so it cannot append a removed row. */
  async remove(id: number, status: SaveObserver["status"]) {
    const row = this.rowFor(id);
    if (row.removing) throw new Error("条目正在移除，请等待操作完成。");
    row.removing = true;
    row.version++;
    try {
      if (row.tail) await row.tail.catch(() => undefined);
      const persistedId =
        row.serverId ??
        (this.isPersisted(id) ? id : this.isPersisted(row.key) ? row.key : undefined) ??
        (await this.recoverCreation(row));
      if (persistedId) {
        const receipt = await this.transport.remove(persistedId);
        if (receipt.ok !== true) throw new Error("服务器未确认删除结果，请刷新核对收藏。");
        this.confirmed.delete(persistedId);
      }
      const ids = new Set([id, row.key]);
      if (persistedId) ids.add(persistedId);
      for (const alias of ids) {
        this.persisted.delete(alias);
        this.localIds.delete(alias);
      }
      this.rows.delete(row.key);
      status(row.key, undefined);
      return ids;
    } catch (error) {
      // An in-flight save may have finished while the deletion was rejected.
      // Its response must not leave a permanent "saving" notice.
      if (!row.changes.size) status(row.key, undefined);
      throw error;
    } finally {
      row.removing = false;
    }
  }
}
