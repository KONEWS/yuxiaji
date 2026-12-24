import { env } from "cloudflare:workers";
import { and, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "../../db";
import { bangumiAccount, userState, userSubjects } from "../../db/schema";
import type { AgentIdentity } from "./agent-auth";
import { decryptBangumiToken } from "./bangumi-account";
import { readBangumiProgress } from "./bangumi-progress";
import {
  bangumiRequestOptions, getAllBangumiUserCollections, getBangumiSubject, subjectImage, subjectScore, subjectTags,
  type BangumiSubjectDetail,
} from "./bangumi-api";
import { getCurrentUser } from "./current-user";
import { normalizeSyncSettings, type SourceSyncSettings } from "./constants";
import { mediaSnapshotSelection, MediaConflictError, writeMediaSnapshot } from "./media-revisions";

export const MEDIA_TYPES = ["anime", "game", "light_novel", "manga", "music"] as const;
type MediaType = (typeof MEDIA_TYPES)[number];

function normalizeTypes(value: unknown): MediaType[] {
  const values = Array.isArray(value) ? value : MEDIA_TYPES;
  return Array.from(new Set(values.map((item) => item === "novel" || item === "book" ? "light_novel" : String(item)).filter((item): item is MediaType => MEDIA_TYPES.includes(item as MediaType))));
}

function mediaTypeForBangumiId(value: unknown, platform = "", tags: string[] = []) {
  if (value === 1) {
    const descriptor = `${platform} ${tags.join(" ")}`.toLowerCase();
    return /漫画|コミック|manga|manhwa|manhua|webtoon/.test(descriptor) ? "manga" : "light_novel";
  }
  return value === 2 ? "anime" : value === 4 ? "game" : value === 3 ? "music" : null;
}

function canContainSelectedType(subjectType: unknown, selectedTypes: Set<MediaType>) {
  if (subjectType === 1) return selectedTypes.has("light_novel") || selectedTypes.has("manga");
  const type = mediaTypeForBangumiId(subjectType);
  return Boolean(type && selectedTypes.has(type));
}

function statusForCollectionType(value: unknown) {
  return value === 1 ? "wish" : value === 2 ? "finished" : value === 3 ? "watching" : value === 4 ? "library" : value === 5 ? "dropped" : "watching";
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

async function allowedFields(key: string, request: unknown) {
  const [saved] = await getDb().select({ settings: userState.syncSettingsJson }).from(userState)
    .where(eq(userState.userKey, key)).limit(1);
  const fields = normalizeSyncSettings(JSON.parse(saved?.settings || "{}")).bangumi;
  // Omitted switches inherit the server setting. A caller can only opt out.
  const requested = record(record(request).bangumi);
  for (const name of Object.keys(fields) as (keyof SourceSyncSettings)[]) {
    if (requested[name] === false) fields[name] = false;
  }
  return fields;
}

type Subject = typeof userSubjects.$inferSelect;
type Snapshot = Subject & { snapshot: string };

function refreshPatch(row: Subject, subject: BangumiSubjectDetail, fields: SourceSyncSettings, fillOnly: boolean) {
  const patch: Partial<Subject> = {};
  const image = subjectImage(subject);
  const score = subjectScore(subject);
  const title = subject.name_cn || subject.name;
  if (fields.title && title && (!fillOnly || !row.title)) patch.title = title;
  if (fields.title && subject.name && (!fillOnly || !row.jp)) patch.jp = subject.name;
  if (fields.cover && image && (!fillOnly || !row.image)) patch.image = image;
  if (fields.score && score && (!fillOnly || row.globalScore == null)) patch.globalScore = score;
  const total = row.type === "light_novel" || row.type === "music" ? subject.volumes : subject.eps;
  if (total && total > 0 && (!fillOnly || !row.total)) patch.total = total;
  if (fields.overview && subject.summary) {
    const metadata = record(JSON.parse(row.metadata || "{}"));
    if (!fillOnly || (!metadata.overview && !metadata.overviewOverride)) {
      patch.metadata = JSON.stringify({ ...metadata, overview: subject.summary, overviewOverride: false });
    }
  }
  return patch;
}

export async function updateFromBangumi(key: string, row: Snapshot, fields: Partial<Subject>) {
  const db = getDb();
  const updatedAt = new Date();
  await writeMediaSnapshot(db, key, row.id, row.snapshot, [
    db.update(userSubjects).set({ ...fields, updatedAt })
      .where(and(eq(userSubjects.id, row.id), eq(userSubjects.userKey, key))),
  ]);
  return updatedAt.getTime();
}

// A missing row can be added in another tab while Bangumi is answering.
// Keep the existence check and insert in a single transaction.
function bySource(key: string, subjectId: number) {
  return and(eq(userSubjects.userKey, key), sql`(
    (${userSubjects.source}='bangumi' AND ${userSubjects.subjectId}=${subjectId})
    OR (CASE WHEN json_valid(${userSubjects.metadata}) THEN
      CAST(json_extract(${userSubjects.metadata}, '$.sources.bangumi') AS TEXT) END)=${String(subjectId)}
  )`);
}

export async function createFromBangumi(data: typeof userSubjects.$inferInsert & { subjectId: number }) {
  const db = getDb();
  const found = db.select({ id: userSubjects.id }).from(userSubjects).where(bySource(data.userKey, data.subjectId)).toSQL();
  const insert = db.insert(userSubjects).values(data).returning({ id: userSubjects.id }).toSQL();
  const [, created] = await env.DB.batch<{ id: number }>([
    env.DB.prepare(`SELECT CASE WHEN EXISTS(${found.sql}) THEN json('duplicate_bangumi') ELSE 1 END`).bind(...found.params),
    env.DB.prepare(insert.sql).bind(...insert.params),
  ]);
  return created.results[0].id;
}

const headers = { "cache-control": "no-store" };
function failure(error: string, status = 400) {
  return Response.json({ error }, { status, headers });
}
type Target = { subjectId: number; mediaId?: number; run: () => Promise<Record<string, unknown> | null> };

async function execute(targets: Target[], mode: string, authenticated: boolean) {
  const updates: Record<string, unknown>[] = [], errors: Record<string, unknown>[] = [];
  for (let start = 0; start < targets.length; start += 5) {
    const batch = targets.slice(start, start + 5);
    const results = await Promise.allSettled(batch.map(item => item.run()));
    results.forEach((result, index) => {
      if (result.status === "fulfilled") {
        if (result.value) updates.push(result.value);
      } else {
        const { mediaId, subjectId } = batch[index];
        errors.push({ mediaId, subjectId, error: result.reason instanceof MediaConflictError
          ? result.reason.message : "同步失败，请重新读取该条目后重试。" });
      }
    });
  }
  return Response.json({ ok: true, provider: "bangumi", authMode: authenticated ? "user_token" : "public",
    mode, requested: targets.length, synced: updates.length, failed: errors.length,
    skipped: targets.length - updates.length - errors.length, updates, errors }, { headers });
}

// This identity comes only from the authenticated Agent handler, never from
// request headers or fields of a browser request.
export async function syncBangumiLibrary(request: Request, identity?: AgentIdentity) {
  const key = identity?.userKey ?? getCurrentUser(request);
  const input = await request.json().catch(() => null);
  if (!input || typeof input !== "object" || Array.isArray(input)) return failure("请求体必须是 JSON 对象");
  const body = record(input);
  const types = normalizeTypes(body.types ?? body.syncTypes);
  if (!types.length || (identity && !Array.isArray(body.types ?? body.syncTypes))) return failure("请选择同步的媒体类型");
  const mode = body.mode ?? "refresh";
  if ((mode !== "refresh" && mode !== "import") || body.direction !== undefined) return failure("仅支持导入或刷新");
  if (mode === "import" && (body.subjectIds !== undefined || body.syncSettings !== undefined)) {
    return failure("请在导入后使用刷新命令指定条目和同步字段");
  }
  const ids = body.subjectIds;
  if (ids !== undefined && (!Array.isArray(ids) || !ids.length || ids.length > 100 ||
    !ids.every(id => Number.isSafeInteger(id) && id > 0))) return failure("请选择 1 至 100 个有效的 Bangumi 条目编号");
  const db = getDb();
  let username = typeof body.username === "string" ? body.username.trim() : "";
  if (mode === "import" && !username) return failure("导入需要 Bangumi 用户名");
  try {
    let userToken: string | undefined;
    if (identity) {
      const [binding] = await db.select().from(bangumiAccount).where(eq(bangumiAccount.adminId, 1)).limit(1);
      if (!binding) return failure("请先在网站绑定 Bangumi 账号", 403);
      if ((body.username !== undefined && username !== binding.username && username !== String(binding.bangumiUserId))
        || body.userToken !== undefined) return failure("Agent 只能使用网站绑定的 Bangumi 账号", 403);
      username = binding.username;
      // Older Hermes clients can attach an optional header. Never forward it.
      userToken = await decryptBangumiToken(binding.tokenCiphertext);
    } else {
      userToken = typeof body.userToken === "string" ? body.userToken : bangumiRequestOptions(request).userToken;
    }
    const options = { userToken };
    const fillOnly = identity?.agent === "hikari";
    const targets: Target[] = [];
    if (mode === "import") {
      const selected = new Set(types);
      const collections = await getAllBangumiUserCollections(username, options, 100);
      const seen = new Set<number>();
      for (const item of collections) {
        const subjectId = item.subject_id;
        if (!canContainSelectedType(item.subject_type, selected) || seen.has(subjectId)) continue;
        seen.add(subjectId);
        targets.push({ subjectId, run: async () => {
          const [existing] = await db.select(mediaSnapshotSelection).from(userSubjects).where(bySource(key, subjectId)).limit(1);
          if (existing) {
            if (fillOnly || existing.source !== "bangumi" || existing.subjectId !== subjectId ||
              !selected.has(existing.type as MediaType)) return null;
            await updateFromBangumi(key, existing, {
              progress: readBangumiProgress(existing.type, item),
              status: statusForCollectionType(item.type ?? item.collection_type),
            });
            return { mediaId: existing.id, subjectId, imported: true };
          }
          const subject = await getBangumiSubject(subjectId, options);
          const tags = subjectTags(subject);
          const type = mediaTypeForBangumiId(item.subject_type, subject.platform, tags);
          if (!type || !selected.has(type)) return null;
          const mediaId = await createFromBangumi({
            userKey: key, type, subjectId, source: "bangumi", title: subject.name_cn || subject.name,
            jp: subject.name, note: item.comment ?? "", progress: readBangumiProgress(type, item),
            total: type === "music" ? subject.volumes || 1 : type === "light_novel" ? subject.volumes || 12
              : type === "game" ? 100 : subject.eps || 12,
            status: statusForCollectionType(item.type ?? item.collection_type),
            score: Number.isInteger(item.rate) && item.rate! >= 1 && item.rate! <= 10 ? item.rate : null,
            image: subjectImage(subject) || null, globalScore: subjectScore(subject) || null,
            tags: JSON.stringify([...tags, ...(item.tags || item.tag || [])].filter(Boolean).slice(0, 30)),
            animeSong: type === "music" && tags.some(tag => /动画|原声|主题曲|片尾|片头/.test(tag)),
            metadata: JSON.stringify({ sources: { bangumi: String(subjectId) } }), updatedAt: new Date(),
          });
          return { mediaId, subjectId, imported: true };
        } });
      }
    } else {
      const fields = await allowedFields(key, body.syncSettings);
      const conditions = [eq(userSubjects.userKey, key), inArray(userSubjects.type, types), eq(userSubjects.source, "bangumi")];
      // Bind the entire list once to stay below the D1 parameter limit.
      if (Array.isArray(ids)) conditions.push(sql`${userSubjects.subjectId} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`);
      const rows = await db.select(mediaSnapshotSelection).from(userSubjects).where(and(...conditions)).limit(100);
      for (const row of rows) {
        const subjectId = row.subjectId;
        if (!subjectId) continue;
        targets.push({ mediaId: row.id, subjectId, run: async () => {
          if (!Object.values(fields).some(Boolean)) return null;
          const subject = await getBangumiSubject(subjectId, options);
          const patch = refreshPatch(row, subject, fields, fillOnly);
          if (!Object.keys(patch).length) return null;
          const updatedAt = await updateFromBangumi(key, row, patch);
          const { metadata, ...publicFields } = patch;
          return { mediaId: row.id, subjectId, ...publicFields, ...(metadata ? { overview: subject.summary } : {}), updatedAt };
        } });
      }
    }
    return await execute(targets, mode, Boolean(userToken));
  } catch {
    return failure("Bangumi 同步失败，请核对绑定账号及同步设置后重试。", 502);
  }
}
