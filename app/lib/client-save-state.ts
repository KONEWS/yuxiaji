// @ts-expect-error Node loads the source TypeScript directly.
import { deviceWriteFields } from "./device-fields.ts";
import type { DevicePayload, DeviceWritePayload, SavedDevice } from "./client-api";

/** Build a patch without resending untouched fields from an old browser view. */
export function changedFields<T extends object>(next: T, previous: T): Partial<T> {
  const patch: Partial<T> = {};
  for (const key of Object.keys(next) as Array<keyof T>) {
    if (JSON.stringify(next[key]) !== JSON.stringify(previous[key])) patch[key] = next[key];
  }
  return patch;
}

/** Retain failed edits when a later edit of the same item is queued. */
export function mergePendingChanges<T extends object>(patches: readonly T[]): T {
  const merged = {} as T & { metadata?: object };
  for (const patch of patches) {
    const fields = patch as T & { metadata?: object };
    const metadata = fields.metadata ? { ...merged.metadata, ...fields.metadata } : merged.metadata;
    Object.assign(merged, patch);
    if (metadata) merged.metadata = metadata;
  }
  return merged;
}

/** Serialize preference writes; a failed read must never initialize this writer. */
export class PreferenceWriter<T extends object> {
  private baseline: T | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  get ready() { return this.baseline !== null; }

  initialize(snapshot: T) { this.baseline = structuredClone(snapshot); }

  save(snapshot: T, write: (patch: Partial<T>) => Promise<unknown>): Promise<boolean> {
    if (!this.baseline) return Promise.resolve(false);
    const captured = structuredClone(snapshot);
    const task = this.queue.catch(() => undefined).then(async () => {
      if (!this.baseline) return false;
      const patch = changedFields(captured, this.baseline);
      if (!Object.keys(patch).length) return false;
      await write(patch);
      this.baseline = captured;
      return true;
    });
    this.queue = task;
    return task;
  }
}

/** An edit must never become a creation just because its ID disappeared from a queue. */
export function requireMediaTarget(existingId: number | undefined, requiresExisting: boolean, originalId?: number) {
  if ((requiresExisting && !existingId) || (originalId !== undefined && originalId !== existingId)) {
    throw new Error("原收藏已移除或编号已变化，请刷新后核对。");
  }
}

/** Recover an uncertain creation before applying edits to the same device draft. */
export class DeviceDraftWriter {
  private creation: { key: string; payload: DevicePayload } | null = null;
  private confirmed: SavedDevice | null = null;
  private pending: DevicePayload | null = null;

  async save(requested: DevicePayload, write: (payload: DeviceWritePayload) => Promise<{ device: SavedDevice }>,
    read?: (id: number) => Promise<SavedDevice | undefined>) {
    const requireDevice = ({ device }: { device: SavedDevice }) => {
      if (!Number.isSafeInteger(device?.id) || device.id <= 0) {
        throw new Error("服务器未确认保存结果，草稿已保留，请核对云端藏品。");
      }
      return device;
    };
    if (requested.id) return requireDevice(await write(requested));
    const replay = Boolean(this.creation);
    this.creation ||= { key: crypto.randomUUID(), payload: structuredClone(requested) };
    const { key, payload } = this.creation;
    this.confirmed ||= requireDevice(await write({ ...payload, idempotencyKey: key }));
    const id = this.confirmed.id;
    const version = (saved: SavedDevice) => {
      const value = typeof saved.updatedAt === "string" ? Date.parse(saved.updatedAt) : saved.updatedAt;
      if (value === undefined || !Number.isSafeInteger(value)) throw new Error("服务器未确认藏品版本，请核对云端藏品。");
      return value;
    };

    if (this.pending || (replay && !Object.keys(changedFields(requested, payload)).length)) {
      // A lost update response may hide a commit. The creation receipt alone cannot
      // confirm a reverted draft. Only adopt a newer version if the entire row
      // matches the attempted write, including all independently editable fields.
      const current = await read?.(id);
      if (!current || current.id !== id) throw new Error("无法确认原藏品，草稿已保留，请核对云端藏品。");
      const previous = version(this.confirmed);
      const latest = version(current);
      const advanced = latest !== previous;
      const attempted = this.pending && changedFields(this.pending, payload);
      if (advanced && (latest < previous || !attempted)) throw new Error("藏品已变更，请重新读取后保存。");
      // Mirror the API's field limits and rounding only for the submitted patch.
      const persisted = advanced && this.pending && attempted
        ? Object.fromEntries(Object.entries(deviceWriteFields(this.pending)).filter(([key]) => Object.hasOwn(attempted, key)))
        : {};
      const expected = { ...this.confirmed, ...persisted, updatedAt: current.updatedAt };
      if (Object.keys(changedFields(expected, current)).length) throw new Error("藏品已变更，请重新读取后保存。");
      if (advanced && this.pending) {
        // A completed replacement may already have retired the old object.
        for (const field of ["coverImage", "receiptImage"] as const) {
          if (attempted?.[field] !== undefined && requested[field] === payload[field] &&
              payload[field]?.startsWith("/api/device-assets?")) {
            throw new Error("原图片可能已被替换，请核对云端藏品并重新选择图片。");
          }
        }
        this.creation.payload = this.pending;
      }
      this.confirmed = current;
      this.pending = null;
    }
    const delta = changedFields(requested, this.creation.payload);
    if (!Object.keys(delta).length) return this.confirmed;
    const expectedUpdatedAt = version(this.confirmed);
    this.pending = structuredClone(requested);
    const saved = requireDevice(await write({ ...delta, id, expectedUpdatedAt }).catch(error => {
      // A rejected edit must not be mistaken for our commit on a later read.
      if (error?.status >= 400 && error.status < 500) this.pending = null;
      throw error;
    }));
    if (saved.id !== id) throw new Error("藏品编号不符，草稿已保留，请核对云端藏品。");
    this.confirmed = saved;
    this.creation.payload = this.pending;
    this.pending = null;
    return saved;
  }
}
