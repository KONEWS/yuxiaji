import { asc, eq } from "drizzle-orm";
import { getDb } from "../../../../db";
import { userSubjects } from "../../../../db/schema";
import { guardBrowserApi } from "../../../lib/admin-auth";
import { getCurrentUser } from "../../../lib/current-user";
import { mergeTags } from "../../../lib/media-tags";

const headers = { "cache-control": "no-store" };

function reply(body: unknown, status = 200) {
  return Response.json(body, { status, headers });
}

function tag(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 80 && value === value.trim();
}

export async function POST(request: Request) {
  const denied = await guardBrowserApi(request);
  if (denied) return denied;
  const body = await request.json().catch(() => null);
  if (!body || !Array.isArray(body.rawTags) || !body.rawTags.length || body.rawTags.length > 300
    || !body.rawTags.every(tag) || !tag(body.label)
    || (body.revision !== undefined && (typeof body.revision !== "string" || !/^[a-f0-9]{64}$/.test(body.revision)))) {
    return reply({ error: "请选择有效的来源标签和目标名称" }, 400);
  }
  const rawTags = [...new Set<string>(body.rawTags)].sort();
  const wanted = new Set(rawTags);
  const userKey = getCurrentUser();
  try {
    const rows = await getDb().select({ id: userSubjects.id, tags: userSubjects.tags, characterTags: userSubjects.characterTags })
      .from(userSubjects).where(eq(userSubjects.userKey, userKey)).orderBy(asc(userSubjects.id));
    const found = new Set<string>();
    const affected = rows.flatMap((row) => {
      const matching = mergeTags(row.tags, row.characterTags).filter((value) => wanted.has(value)).sort();
      matching.forEach((value) => found.add(value));
      return matching.length ? [[row.id, matching]] : [];
    });
    if (found.size !== wanted.size) return reply({ error: "来源标签已变化，请刷新收藏后重新预览" }, 409);
    const bytes = new TextEncoder().encode(JSON.stringify([userKey, rawTags, body.label, affected]));
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    const revision = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
    if (body.revision !== undefined && body.revision !== revision) {
      return reply({ error: "使用这些标签的收藏已变化，请重新预览" }, 409);
    }
    return reply({ count: affected.length, revision });
  } catch {
    return reply({ error: "暂时无法核对标签影响范围，请稍后重试" }, 503);
  }
}
