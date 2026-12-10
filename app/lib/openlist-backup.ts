import { timingSafeEqual } from "node:crypto";
import {
  backupSha256, backupUser, getBackupSettings, listBackupArchives, prepareNetdiskZip,
  readNetdiskZipBlock, withBackupLock, type BackupEnv,
} from "./backup-archive";
import { isBackupComponentEnabledValue } from "./backup-providers";

export type OpenListBackupEnv = BackupEnv & { YUEXIAJI_OPENLIST_BACKUP_TOKEN?: string };
type PendingBackup = { id: string; prefix: string; size: number };
type BackupReceipt = { id: string; size: number; sha256: string; name: string };
type BackupState = { pending?: PendingBackup; receipt?: BackupReceipt; requested?: boolean; lastPollAt?: number; error?: string };

const archiveId = /^daily-\d{4}-\d{2}-\d{2}$/;
const errors: Record<string, string> = {
  download: "无法完整下载站内备份，将自动重试",
  verify: "ZIP 完整性校验失败，将重新下载",
  login: "OpenList 登录失败，请检查备份账户",
  upload: "OpenList 未确认备份文件的名称和大小，将自动重试",
};
const headers = { "cache-control": "no-store" };
const reply = (value: unknown, status = 200) => Response.json(value, { status, headers });
const date = (id: string) => id.slice("daily-".length);
const fileName = (id: string, sha256: string) => `月下集-${date(id)}-${sha256.slice(0, 16)}.zip`;
const timeOfArchive = (id: string) => Date.parse(date(id) + "T04:00:00+08:00");
const keyFor = async (user: string) => `backups-v2/${await backupSha256(user)}/netdisk/openlist/state.json`;

function token(env: OpenListBackupEnv) {
  const value = env.YUEXIAJI_OPENLIST_BACKUP_TOKEN?.trim();
  return value && /^[A-Za-z0-9_-]{43,128}$/.test(value) ? value : undefined;
}

async function loadState(env: OpenListBackupEnv, user: string) {
  const key = await keyFor(user);
  const object = await env.BUCKET.get(key);
  const state = object ? await object.json<BackupState>() : {};
  return { key, object, state };
}

async function updateState<T>(env: OpenListBackupEnv, user: string, update: (state: BackupState) => Promise<T>) {
  return withBackupLock(env.BUCKET, user, async (lease) => {
    const { key, object, state } = await loadState(env, user);
    const oldPending = state.pending;
    const result = await update(state);
    await lease();
    const stored = await env.BUCKET.put(key, JSON.stringify(state), {
      onlyIf: object ? { etagMatches: object.etag } : { etagDoesNotMatch: "*" },
    });
    if (!stored) throw new Error("OpenList backup state changed");
    if (oldPending && oldPending.prefix !== state.pending?.prefix) {
      await env.BUCKET.delete([oldPending.prefix + "fixed", oldPending.prefix + "index"]).catch(() => {});
    }
    return result;
  });
}

export async function getOpenListBackupStatus(env: OpenListBackupEnv) {
  const configured = Boolean(token(env));
  const { state } = await loadState(env, backupUser(env));
  const ready = configured && Boolean(state.lastPollAt && Date.now() - state.lastPollAt < 20 * 60000);
  const backupStatus = state.error ?? (state.pending ? "正在向 OpenList 传输完整 ZIP"
    : state.requested ? "已安排备份，等待 OpenList 备份服务接收"
      : state.receipt ? `已保存 ${state.receipt.name}` : "等待首次网盘备份");
  return {
    configured, ready, backupStatus, lastBackup: state.receipt?.name ?? null,
    lastVerifiedAt: state.lastPollAt ? new Date(state.lastPollAt).toISOString() : null,
  };
}

export async function requestOpenListBackup(env: OpenListBackupEnv) {
  const user = backupUser(env);
  if (!token(env) || !(await getBackupSettings(env.BUCKET, user)).enabled) return null;
  return updateState(env, user, async (state) => {
    const latest = (await listBackupArchives(env.BUCKET, user))
      .find((item) => item.kind === "scheduled" && item.status === "complete" && archiveId.test(item.id));
    if (latest && latest.id === state.receipt?.id) return "最近的完整快照已保存到百度网盘。";
    state.requested = true;
    return "已安排网盘备份，OpenList 备份服务将在下次检查时开始。";
  });
}

async function poll(env: OpenListBackupEnv, user: string, now: number) {
  return updateState(env, user, async (state) => {
    state.lastPollAt = now;
    const archives = (await listBackupArchives(env.BUCKET, user))
      .filter((item) => item.kind === "scheduled" && item.status === "complete" && archiveId.test(item.id));
    if (state.pending && !archives.some((item) => item.id === state.pending?.id)) {
      delete state.pending;
      delete state.error;
    }
    const nextDue = state.receipt ? timeOfArchive(state.receipt.id) + 5 * 86400000 : 0;
    if (!state.pending) {
      const next = archives.find((item) => item.id > (state.receipt?.id ?? "")
        && (state.requested || timeOfArchive(item.id) >= nextDue));
      if (next) {
        state.pending = { id: next.id, ...await prepareNetdiskZip(env.BUCKET, user, next.id) };
        delete state.error;
        delete state.requested;
      }
    }
    return state.pending ? { id: state.pending.id, size: state.pending.size } : null;
  });
}

export async function handleOpenListBackup(request: Request, env: OpenListBackupEnv, now = Date.now()) {
  const expected = token(env);
  if (!expected || !isBackupComponentEnabledValue(env.BACKUP_COMPONENT_ENABLED)) return reply({ error: "not_available" }, 404);
  const provided = request.headers.get("authorization") ?? "";
  const authorization = "Bearer " + expected;
  if (provided.length !== authorization.length || !/^[\x20-\x7e]+$/.test(provided)
      || !timingSafeEqual(Buffer.from(provided), Buffer.from(authorization))) {
    return reply({ error: "unauthorized" }, 401);
  }
  const user = backupUser(env);
  try {
    const url = new URL(request.url);
    const enabled = (await getBackupSettings(env.BUCKET, user)).enabled;
    if (request.method === "GET") {
      const { state } = await loadState(env, user);
      const offset = url.searchParams.get("offset");
      const position = Number(offset);
      if (!enabled || !state.pending || url.searchParams.get("id") !== state.pending.id) return reply({ error: "no_pending_backup" }, 409);
      if (offset === null || !/^\d+$/.test(offset) || !Number.isSafeInteger(position) || position >= state.pending.size) {
        return reply({ error: "invalid_offset" }, 400);
      }
      const bytes = await readNetdiskZipBlock(env.BUCKET, user, state.pending.prefix, position, Math.min(4 * 1024 * 1024, state.pending.size - position));
      return new Response(bytes, { headers: { ...headers, "content-type": "application/octet-stream", "content-length": String(bytes.byteLength) } });
    }
    if (request.method !== "POST") return reply({ error: "method_not_allowed" }, 405);
    const action = url.searchParams.get("action");
    if (action === "poll") return reply({ job: enabled ? await poll(env, user, now) : null });
    if (action !== "complete" && action !== "fail") return reply({ error: "unknown_action" }, 400);
    const body = await request.json().catch(() => null) as Record<string, unknown> | null;
    if (!body || typeof body.id !== "string" || !archiveId.test(body.id)) return reply({ error: "invalid_backup" }, 400);
    const { id, size, sha256, stage } = body;
    if (action === "complete" && (!Number.isSafeInteger(size) || typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256))) {
      return reply({ error: "invalid_receipt" }, 400);
    }
    if (action === "fail" && (typeof stage !== "string" || !Object.hasOwn(errors, stage))) return reply({ error: "invalid_stage" }, 400);
    return await updateState(env, user, async (state) => {
      if (state.receipt?.id === id && action === "complete" && state.receipt.sha256 === sha256 && state.receipt.size === size) {
        return reply({ ok: true });
      }
      if (state.pending?.id !== id) return reply({ error: "no_pending_backup" }, 409);
      if (action === "fail" && typeof stage === "string") {
        state.error = errors[stage];
      } else {
        if (typeof sha256 !== "string" || size !== state.pending.size) return reply({ error: "invalid_receipt" }, 400);
        state.receipt = { id, size, sha256, name: fileName(id, sha256) };
        delete state.pending;
        delete state.requested;
        delete state.error;
      }
      return reply({ ok: true });
    });
  } catch (error) {
    const busy = error instanceof Error && "code" in error && error.code === "backup_busy";
    return reply({ error: busy ? "backup_busy" : "backup_unavailable" }, busy ? 409 : 503);
  }
}
