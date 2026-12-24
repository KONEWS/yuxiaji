import { and, eq, getTableColumns, isNull } from "drizzle-orm";
import { getDb } from "../../../db";
import { userState } from "../../../db/schema";
import { getCurrentUser } from "../../lib/current-user";
import { csrfFailure, requireAdminSession } from "../../lib/admin-auth";
import { normalizeSyncSettings, normalizeVideoSubtypeLabels, normalizeVisualSubtypeLabels } from "../../lib/constants";
import { normalizeBackgroundTransform } from "../../lib/cover-framing";
import { parseTagAliases, readStoredTagAliases } from "../../lib/tag-aliases";

const fields = {
  collections: "collectionsJson", bangumiSyncTypes: "bangumiSyncTypesJson",
  syncSettings: "syncSettingsJson", mediaOrder: "mediaOrderJson",
  deviceSubCategories: "deviceSubcategoriesJson", deviceCategoryLabels: "deviceCategoryLabelsJson",
  visualSubtypeLabels: "visualSubtypeLabelsJson", videoSubtypeLabels: "videoSubtypeLabelsJson",
  tagAliases: "tagAliasesJson",
  avatarImage: "avatarImage", font: "font", softness: "softness", backgroundVersion: "backgroundVersion", backgroundTransform: "backgroundTransformJson",
  primaryColor: "primaryColor", accentColor: "accentColor", titleMode: "titleMode",
} as const;

// Only project preferences. Some old rows still contain a complete library in anime_json.
const columns = getTableColumns(userState);
const preferences = Object.fromEntries(Object.values(fields).map(name => [name, columns[name]])) as Pick<typeof columns, (typeof fields)[keyof typeof fields]>;

function parseArray(value: string, fallback: unknown[] = []) {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function parseObject(value: string) {
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

// Bind only this preference to the authenticated session. Another tab's
// font or background edits should not invalidate an alias preview.
async function aliasRevision(key: string, sessionHash: string, stored: string | null) {
  const bytes = new TextEncoder().encode(JSON.stringify(["tag-aliases-v1", key, sessionHash, stored]));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
}

function aliasConflict() {
  return Response.json({ code: "tag_aliases_conflict", error: "标签别名或登录状态已变化，请刷新后重新核对。" },
    { status: 409, headers: { "cache-control": "no-store" } });
}

export async function GET(request: Request) {
  const current = await requireAdminSession(request);
  if (current instanceof Response) return current;
  const key = getCurrentUser();
  try {
    const db = getDb();
    const [row] = await db.select(preferences).from(userState).where(eq(userState.userKey, key)).limit(1);
    const tagAliasesRevision = await aliasRevision(key, current.session.sessionTokenHash, row?.tagAliasesJson ?? null);
    if (!row) return Response.json({ state: null, tagAliasesRevision }, { headers: { "cache-control": "no-store" } });
    const tagAliases = readStoredTagAliases(row.tagAliasesJson);
    if (tagAliases === undefined) return Response.json({ error: "标签别名数据异常，已暂停偏好保存" }, { status: 500 });
    return Response.json({
      tagAliasesRevision,
      state: {
        tagAliases,
        collections: parseArray(row.collectionsJson),
        bangumiSyncTypes: parseArray(row.bangumiSyncTypesJson),
        syncSettings: normalizeSyncSettings(parseObject(row.syncSettingsJson)),
        mediaOrder: parseArray(row.mediaOrderJson),
        deviceSubCategories: parseObject(row.deviceSubcategoriesJson),
        deviceCategoryLabels: parseObject(row.deviceCategoryLabelsJson),
        visualSubtypeLabels: normalizeVisualSubtypeLabels(parseObject(row.visualSubtypeLabelsJson)),
        videoSubtypeLabels: normalizeVideoSubtypeLabels(parseObject(row.videoSubtypeLabelsJson)),
        avatarImage: row.avatarImage,
        font: row.font,
        softness: row.softness,
        backgroundVersion: row.backgroundVersion,
        backgroundTransform: normalizeBackgroundTransform(parseObject(row.backgroundTransformJson)),
        primaryColor: row.primaryColor,
        accentColor: row.accentColor,
        titleMode: row.titleMode,
      },
    }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "读取失败";
    return Response.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const current = csrfFailure(request) ?? await requireAdminSession(request);
  if (current instanceof Response) return current;
  const key = getCurrentUser();
  try {
    let parsed: unknown;
    try {
      parsed = await request.json();
    } catch {
      return Response.json({ error: "请求体必须是有效 JSON 对象" }, { status: 400 });
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return Response.json({ error: "请求体必须是 JSON 对象" }, { status: 400 });
    }
    const payload = parsed as {
      collections?: unknown[];
      bangumiSyncTypes?: unknown[];
      syncSettings?: unknown;
      mediaOrder?: unknown[];
      deviceSubCategories?: Record<string, unknown>;
      deviceCategoryLabels?: Record<string, unknown>;
      visualSubtypeLabels?: Record<string, unknown>;
      videoSubtypeLabels?: Record<string, unknown>;
      tagAliases?: unknown;
      expectedTagAliasesRevision?: unknown;
      clearTagAliases?: unknown;
      avatarImage?: string;
      font?: string;
      softness?: number;
      backgroundVersion?: number;
      backgroundTransform?: unknown;
      primaryColor?: string;
      accentColor?: string;
      titleMode?: string;
    };
    let tagAliasesJson: string | null = null;
    if (Object.hasOwn(payload, "tagAliases") || Object.hasOwn(payload, "expectedTagAliasesRevision") || Object.hasOwn(payload, "clearTagAliases")) {
      const aliases = parseTagAliases(payload.tagAliases);
      if (!aliases || (Object.keys(aliases).length === 0 ? payload.clearTagAliases !== true : payload.clearTagAliases !== undefined)) {
        return Response.json({ error: "请提供有效的标签别名，清空时须明确确认。" }, { status: 400 });
      }
      if (typeof payload.expectedTagAliasesRevision !== "string") return aliasConflict();
      tagAliasesJson = JSON.stringify(Object.entries(aliases));
    }
    const color = (value: unknown, fallback: string) => typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value.toUpperCase() : fallback;
    const next = {
      userKey: key,
      // `anime_json` is a legacy NOT NULL compatibility column. Media is now
      // owned by `user_subjects` and is never read from or written to state.
      animeJson: "[]",
      collectionsJson: JSON.stringify(Array.isArray(payload.collections) ? payload.collections.slice(0, 100) : []),
      bangumiSyncTypesJson: JSON.stringify(Array.isArray(payload.bangumiSyncTypes) ? payload.bangumiSyncTypes.map(String).filter((type) => ["anime", "game", "light_novel", "manga", "music"].includes(type)).slice(0, 5) : []),
      syncSettingsJson: JSON.stringify(normalizeSyncSettings(payload.syncSettings)),
      mediaOrderJson: JSON.stringify(Array.isArray(payload.mediaOrder) ? payload.mediaOrder.slice(0, 12) : []),
      deviceSubcategoriesJson: JSON.stringify(payload.deviceSubCategories && typeof payload.deviceSubCategories === "object" ? payload.deviceSubCategories : {}),
      deviceCategoryLabelsJson: JSON.stringify(payload.deviceCategoryLabels && typeof payload.deviceCategoryLabels === "object" ? payload.deviceCategoryLabels : {}),
      visualSubtypeLabelsJson: JSON.stringify(normalizeVisualSubtypeLabels(payload.visualSubtypeLabels)),
      videoSubtypeLabelsJson: JSON.stringify(normalizeVideoSubtypeLabels(payload.videoSubtypeLabels)),
      tagAliasesJson,
      avatarImage: typeof payload.avatarImage === "string" && payload.avatarImage.trim().startsWith("/api/avatar") ? payload.avatarImage.trim().slice(0, 600) : "",
      font: ["modern", "round", "serif"].includes(payload.font || "") ? payload.font! : "modern",
      softness: Math.min(94, Math.max(35, Number(payload.softness) || 72)),
      backgroundTransformJson: JSON.stringify(normalizeBackgroundTransform(payload.backgroundTransform)),
      backgroundVersion: Math.max(0, Number(payload.backgroundVersion) || 0),
      primaryColor: color(payload.primaryColor, "#66CCFF"),
      accentColor: color(payload.accentColor, "#8B8CD8"),
      titleMode: payload.titleMode === "jp" ? "jp" : "cn",
      updatedAt: new Date(),
    };
    // Update only supplied preferences, in one upsert. Reading and merging the
    // entire row first would let another tab's unrelated changes be overwritten.
    const changes = Object.fromEntries(Object.entries(fields)
      .filter(([field]) => Object.hasOwn(payload, field))
      .map(([, column]) => [column, next[column]]));
    if (!Object.keys(changes).length) return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
    const db = getDb();
    const set = { ...changes, updatedAt: next.updatedAt };
    if (tagAliasesJson === null) {
      await db.insert(userState).values(next).onConflictDoUpdate({ target: userState.userKey, set });
      return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
    }
    const [row] = await db.select({ stored: userState.tagAliasesJson }).from(userState).where(eq(userState.userKey, key)).limit(1);
    const stored = row?.stored ?? null;
    const sessionHash = current.session.sessionTokenHash;
    if (payload.expectedTagAliasesRevision !== await aliasRevision(key, sessionHash, stored)) return aliasConflict();
    // Only an uninitialized baseline may insert. Never recreate a preference
    // row removed by a concurrent restore or overwrite a newer alias list.
    const target = userState.userKey;
    const [saved] = stored === null
      ? await db.insert(userState).values(next).onConflictDoUpdate({
        target, set, setWhere: isNull(userState.tagAliasesJson),
      }).returning({ key: target })
      : await db.update(userState).set(set).where(and(eq(target, key), eq(userState.tagAliasesJson, stored))).returning({ key: target });
    if (!saved) return aliasConflict();
    return Response.json({ ok: true, tagAliasesRevision: await aliasRevision(key, sessionHash, tagAliasesJson) },
      { headers: { "cache-control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "保存失败";
    return Response.json({ error: message }, { status: 500 });
  }
}
