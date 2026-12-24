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

  async save(requested: DevicePayload, write: (payload: DeviceWritePayload) => Promise<{ device: SavedDevice }>) {
    const requireDevice = ({ device }: { device: SavedDevice }) => {
      if (!Number.isSafeInteger(device?.id) || device.id <= 0) {
        throw new Error("服务器未确认保存结果，草稿已保留，请核对云端藏品。");
      }
      return device;
    };
    if (requested.id) return requireDevice(await write(requested));
    this.creation ||= { key: crypto.randomUUID(), payload: structuredClone(requested) };
    const { key, payload } = this.creation;
    this.confirmed ||= requireDevice(await write({ ...payload, idempotencyKey: key }));
    const delta = changedFields(requested, payload);
    if (!Object.keys(delta).length) return this.confirmed;
    // Historical receipts encode Date as ISO, newer responses may use milliseconds.
    const { id, updatedAt } = this.confirmed;
    const expectedUpdatedAt = typeof updatedAt === "string" ? Date.parse(updatedAt) : updatedAt;
    if (expectedUpdatedAt === undefined || !Number.isSafeInteger(expectedUpdatedAt)) {
      throw new Error("服务器未确认藏品版本，请核对云端藏品。");
    }
    const saved = requireDevice(await write({ ...delta, id, expectedUpdatedAt }));
    this.confirmed = saved;
    this.creation.payload = structuredClone(requested);
    return saved;
  }
}
