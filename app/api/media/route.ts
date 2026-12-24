import { and, eq, like, or, type SQL } from "drizzle-orm";
import { getDb } from "../../../db";
import { userSubjects } from "../../../db/schema";
import { getCurrentUser } from "../../lib/current-user";
import { normalizeMediaType } from "../../lib/constants";
import {
  createWithGallery,
  initialGalleryImages,
  GalleryInputError,
  galleryDeletionCandidates,
  cleanupDeletedGalleryAssets,
} from "../../lib/gallery-images";
import { MediaConflictError } from "../../lib/media-revisions";
import { finishAgentOperation, reserveAgentOperation } from "../../lib/agent-operations";
import { guardBrowserApi } from "../../lib/admin-auth";
import { librarySubject, sanitizeSubject, MEDIA_STATUSES } from "../../lib/media-subject";
import { TagInputError } from "../../lib/media-tags";
import { readBrowserSubjects, readSavedSubject, updateBrowserSubject } from "../../lib/browser-media-store";

export async function GET(request: Request) {
  const guard = await guardBrowserApi(request);
  if (guard) return guard;
  const key = getCurrentUser();
  const url = new URL(request.url);
  const id = url.searchParams.get("id");
  if (id !== null && (!Number.isSafeInteger(Number(id)) || Number(id) <= 0))
    return Response.json({ error: "无效的媒体记录 id" }, { status: 400 });
  const type = url.searchParams.get("type");
  const status = url.searchParams.get("status");
  const collection = url.searchParams.get("collection");
  const tag = url.searchParams.get("tag")?.trim();
  const query = url.searchParams.get("q")?.trim();
  try {
    const conditions: SQL[] = [];
    if (type) conditions.push(eq(userSubjects.type, normalizeMediaType(type)));
    if (status && MEDIA_STATUSES.includes(status as (typeof MEDIA_STATUSES)[number]))
      conditions.push(eq(userSubjects.status, status));
    if (collection) conditions.push(eq(userSubjects.collection, collection));
    if (tag)
      conditions.push(
        or(
          like(userSubjects.tags, `%${tag.slice(0, 80)}%`),
          like(userSubjects.characterTags, `%${tag.slice(0, 80)}%`),
        )!,
      );
    if (query) {
      conditions.push(
        or(
          like(userSubjects.title, `%${query.slice(0, 80)}%`),
          like(userSubjects.jp, `%${query.slice(0, 80)}%`),
          like(userSubjects.tags, `%${query.slice(0, 80)}%`),
          like(userSubjects.characterTags, `%${query.slice(0, 80)}%`),
          like(userSubjects.author, `%${query.slice(0, 80)}%`),
          like(userSubjects.pixivPid, `%${query.slice(0, 80)}%`),
          like(userSubjects.musicAlbum, `%${query.slice(0, 80)}%`),
          like(userSubjects.musicArtist, `%${query.slice(0, 80)}%`),
          like(userSubjects.lyricist, `%${query.slice(0, 80)}%`),
          like(userSubjects.composer, `%${query.slice(0, 80)}%`),
        )!,
      );
    }
    const { subjects, d1Ms } = await readBrowserSubjects(
      getDb(),
      key,
      id === null ? undefined : Number(id),
      conditions,
    );
    const headers = new Headers({ "cache-control": "no-store" });
    if (d1Ms !== null) headers.set("Server-Timing", `d1;dur=${d1Ms.toFixed(1)}`);
    return Response.json(
      {
        subjects: id === null && !conditions.length && url.searchParams.get("view") === "library"
          ? subjects.map(librarySubject)
          : subjects,
        stats: { count: subjects.length, active: subjects.filter((item) => item.status === "watching").length },
      },
      { headers },
    );
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "读取媒体记录失败" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const guard = await guardBrowserApi(request);
  if (guard) return guard;
  const key = getCurrentUser();
  let createOperationId: number | null = null;
  try {
    let body: Record<string, unknown>;
    try {
      const parsed = await request.json();
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
        return Response.json({ error: "请求体必须是 JSON 对象" }, { status: 400 });
      body = parsed as Record<string, unknown>;
    } catch {
      return Response.json({ error: "请求体必须是有效 JSON" }, { status: 400 });
    }
    const requestedId = Number(body.id);
    const db = getDb();
    if (Number.isInteger(requestedId) && requestedId > 0) {
      const subject = await updateBrowserSubject(db, key, requestedId, body);
      if (!subject) return Response.json({ error: "媒体记录不存在或无权修改" }, { status: 404 });
      return Response.json({ ok: true, subject }, { headers: { "cache-control": "no-store" } });
    }
    if (body.expectedRevision !== undefined) throw new MediaConflictError();
    const next = sanitizeSubject(body);
    const images = initialGalleryImages({ ...next, userKey: key }, body.images);
    // A stable browser key makes a lost response safe to retry. Older clients
    // without a key remain compatible; a provided invalid key must fail closed.
    if (
      Object.prototype.hasOwnProperty.call(body, "idempotencyKey") ||
      request.headers.has("idempotency-key") ||
      request.headers.has("x-idempotency-key")
    ) {
      const reservation = await reserveAgentOperation(
        { agent: "browser", source: "browser", userKey: key },
        {
          request,
          body,
          resource: "media",
          action: "create",
        },
      );
      if (reservation.kind !== "reserved") {
        if (reservation.kind === "replayed" && reservation.response.status === 201) {
          const receipt = (await reservation.response.clone().json()) as { subject?: { id?: number } };
          const createdId = receipt.subject?.id;
          const [stillPresent] = createdId
            ? await db
                .select({ id: userSubjects.id })
                .from(userSubjects)
                .where(and(eq(userSubjects.id, createdId), eq(userSubjects.userKey, key)))
                .limit(1)
            : [];
          if (!stillPresent)
            return Response.json(
              {
                error: "原请求创建的收藏已被删除，重试不会重新创建。",
                code: "operation_resource_missing",
                retryable: false,
              },
              {
                status: 409,
                headers: { "cache-control": "no-store", "x-idempotent-replay": "true" },
              },
            );
        }
        return reservation.response;
      }
      createOperationId = reservation.id;
    }
    const created = await createWithGallery(db, { ...next, userKey: key }, images);
    const payload = { ok: true, subject: await readSavedSubject(db, key, created.id) };
    if (createOperationId !== null) await finishAgentOperation(createOperationId, 201, payload);
    return Response.json(payload, { status: 201, headers: { "cache-control": "no-store" } });
  } catch (error) {
    if (createOperationId !== null) {
      // Once a persistent write was attempted, failure is not proof that it
      // rolled back. Leave the reservation pending; never release it for a
      // second create or overwrite a success receipt that may have committed.
      return Response.json(
        {
          error: "收藏创建结果暂时无法确认，请保留原请求重试并核对收藏，不要重复新建。",
          code: "operation_outcome_unknown",
          retryable: false,
        },
        { status: 503, headers: { "cache-control": "no-store" } },
      );
    }
    if (error instanceof GalleryInputError || error instanceof TagInputError)
      return Response.json({ error: error.message, code: "media_input_invalid" }, { status: 400 });
    if (error instanceof MediaConflictError)
      return Response.json(
        { error: error.message, code: "media_conflict" },
        { status: 409, headers: { "cache-control": "no-store" } },
      );
    return Response.json({ error: error instanceof Error ? error.message : "保存媒体记录失败" }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const guard = await guardBrowserApi(request);
  if (guard) return guard;
  const key = getCurrentUser();
  const id = Number(new URL(request.url).searchParams.get("id"));
  if (!Number.isInteger(id) || id <= 0) return Response.json({ error: "缺少媒体记录 id" }, { status: 400 });
  try {
    const db = getDb();
    const [existing] = await db
      .select()
      .from(userSubjects)
      .where(and(eq(userSubjects.id, id), eq(userSubjects.userKey, key)))
      .limit(1);
    if (!existing) return Response.json({ error: "媒体记录不存在或无权删除" }, { status: 404 });
    const imageUrls = existing.type === "visual" ? await galleryDeletionCandidates(db, key, [id]) : [];
    const deleted = await db
      .delete(userSubjects)
      .where(and(eq(userSubjects.id, id), eq(userSubjects.userKey, key)))
      .returning({ id: userSubjects.id });
    if (!deleted.length) return Response.json({ error: "媒体记录不存在或无权删除" }, { status: 404 });
    if (existing.image) imageUrls.push(existing.image);
    if (existing.thumbnail) imageUrls.push(existing.thumbnail);
    if (imageUrls.length) await cleanupDeletedGalleryAssets(db, key, imageUrls);
    return Response.json({ ok: true });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "删除媒体记录失败" }, { status: 500 });
  }
}
