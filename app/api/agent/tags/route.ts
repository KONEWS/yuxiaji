import { saveDeletion } from "../../../lib/deletion-snapshot";
import { and, desc, eq, sql } from "drizzle-orm";
import { getDb } from "../../../../db";
import { userSubjects } from "../../../../db/schema";
import { authenticateAgent, isAgentIdentity, requireAgentPermission } from "../../../lib/agent-auth";
import { agentJson, finishAgentOperation, reserveAgentOperation } from "../../../lib/agent-operations";
import { mediaRevision, mediaSnapshotSelection, MediaConflictError, writeMediaSnapshot } from "../../../lib/media-revisions";
import { TagInputError, validateTagList } from "../../../lib/media-write";
import { mergeTags, parseTags } from "../../media/route";

export async function GET(request: Request) {
  const identity = authenticateAgent(request);
  if (!isAgentIdentity(identity)) return identity;
  const denied = requireAgentPermission(identity, "tags:read");
  if (denied) return denied;
  try {
    const rows = await getDb().select({ tags: userSubjects.tags, characterTags: userSubjects.characterTags }).from(userSubjects).where(eq(userSubjects.userKey, identity.userKey)).orderBy(desc(userSubjects.updatedAt));
    const counts = new Map<string, number>();
    rows.flatMap((row) => mergeTags(row.tags, row.characterTags)).forEach((tag) => counts.set(tag, (counts.get(tag) || 0) + 1));
    const tags = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh-CN")).map(([tag, count]) => ({ tag, count }));
    return agentJson({ tags, source: "openclaw", agent: identity.agent });
  } catch (error) {
    return agentJson({ error: error instanceof Error ? error.message : "读取标签失败" }, 500);
  }
}

export async function POST(request: Request) {
  const identity = authenticateAgent(request);
  if (!isAgentIdentity(identity)) return identity;
  const denied = requireAgentPermission(identity, "tags:manage");
  if (denied) return denied;
  let body: Record<string, unknown>;
  try { body = await request.json() as Record<string, unknown>; } catch { return agentJson({ error: "请求体必须是 JSON" }, 400); }
  const id = Number(body?.id);
  if (!Number.isInteger(id) || id <= 0) return agentJson({ error: "缺少媒体记录 id" }, 400);
  if (!Array.isArray(body.tags)) return agentJson({ error: "请明确提供标签列表" }, 400);
  let tags: string[];
  try { tags = validateTagList(parseTags(body.tags)); }
  catch (error) { if (error instanceof TagInputError) return agentJson({ error: error.message }, 400); throw error; }
  const reservation = await reserveAgentOperation(identity, { request, body, resource: "tags", action: "replace", resourceId: id });
  if (reservation.kind !== "reserved") return reservation.response;
  try {
    const db = getDb();
    const [existing] = await db.select(mediaSnapshotSelection).from(userSubjects).where(and(eq(userSubjects.id, id), eq(userSubjects.userKey, identity.userKey))).limit(1);
    if (!existing) {
      const payload = { error: "媒体记录不存在或无权修改标签" };
      await finishAgentOperation(reservation.id, 404, payload);
      return agentJson(payload, 404);
    }
    if (body.expectedRevision !== undefined && body.expectedRevision !== await mediaRevision(existing.snapshot)) throw new MediaConflictError();
    await writeMediaSnapshot(db, identity.userKey, id, existing.snapshot, [
      db.update(userSubjects).set({ characterTags: "[]", tags: JSON.stringify(tags), updatedAt: new Date() })
        .where(and(eq(userSubjects.id, id), eq(userSubjects.userKey, identity.userKey))),
    ]);
    const payload = { ok: true, source: "openclaw", agent: identity.agent, idempotencyKey: reservation.idempotencyKey, mediaId: id, tags };
    await finishAgentOperation(reservation.id, 200, payload);
    return agentJson(payload);
  } catch (error) {
    if (error instanceof MediaConflictError) {
      const payload = { error: error.message, code: "media_conflict" };
      await finishAgentOperation(reservation.id, 409, payload);
      return agentJson(payload, 409);
    }
    const payload = { error: error instanceof Error ? error.message : "保存标签失败" };
    await finishAgentOperation(reservation.id, 500, payload);
    return agentJson(payload, 500);
  }
}

export async function DELETE(request: Request) {
  const identity = authenticateAgent(request);
  if (!isAgentIdentity(identity)) return identity;
  const denied = requireAgentPermission(identity, "tags:manage");
  if (denied) return denied;
  const tag = new URL(request.url).searchParams.get("tag")?.trim();
  if (!tag) return agentJson({ error: "缺少 tag" }, 400);
  const reservation = await reserveAgentOperation(identity, { request, resource: "tags", action: "remove", requireKey: true });
  if (reservation.kind !== "reserved") return reservation.response;
  try {
    const db = getDb();
    const rows = await db.select().from(userSubjects).where(eq(userSubjects.userKey, identity.userKey));
    const affected = rows.flatMap(row => {
      const tags = mergeTags(row.tags, row.characterTags);
      return tags.includes(tag) ? [{ id: row.id, tags: row.tags, characterTags: row.characterTags,
        next: tags.filter(value => value !== tag) }] : [];
    });
    const changed = affected.length;
    if (changed) {
      const writes = affected.map(row => db.update(userSubjects).set({
        // Preserve both historical columns when their remaining union cannot fit.
        tags: JSON.stringify(row.next.length <= 30 ? row.next : parseTags(row.tags).filter(value => value !== tag)),
        characterTags: JSON.stringify(row.next.length <= 30 ? [] : parseTags(row.characterTags).filter(value => value !== tag)),
        updatedAt: new Date(),
      }).where(and(eq(userSubjects.id, row.id), eq(userSubjects.userKey, identity.userKey),
        sql`CASE WHEN tags=${row.tags} AND character_tags=${row.characterTags} THEN 1 ELSE json('tags_changed') END`)));
      await db.batch([saveDeletion(db, reservation.id, identity.userKey, JSON.stringify(affected)), ...writes]);
    }
    const payload = { ok: true, source: "openclaw", agent: identity.agent, idempotencyKey: reservation.idempotencyKey, tag, changed };
    await finishAgentOperation(reservation.id, 200, payload);
    return agentJson(payload);
  } catch (error) {
    const payload = { error: error instanceof Error ? error.message : "删除标签失败" };
    await finishAgentOperation(reservation.id, 500, payload);
    return agentJson(payload, 500);
  }
}
