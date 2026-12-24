import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { getDb } from "../../../../../db";
import { userSubjects } from "../../../../../db/schema";
import { authenticateAgent, isAgentIdentity, requireAgentPermission, type AgentIdentity } from "../../../../lib/agent-auth";
import { agentJson, finishAgentOperation, reserveAgentOperation } from "../../../../lib/agent-operations";
import {
  cleanupDeletedGalleryAssets, galleryImagesForSubject, MAX_GALLERY_IMAGES, presentGalleryImage,
} from "../../../../lib/gallery-images";
import { attachUpload } from "../../../../lib/gallery-upload-attachment";
import { galleryUploadMode, parseGalleryUpload, UploadProblem, type GalleryUpload } from "../../../../lib/gallery-upload-input";
import { fillMissingPreview, saveGalleryFiles } from "../../../../lib/gallery-upload-storage";
import { mediaAssetObjectKey } from "../../../../lib/media-storage";
import { duplicateUploadWarning, findUploadDuplicate, type UploadDuplicate } from "../../../../lib/upload-duplicates";

export function GET() {
  return agentJson({ error: "请使用 POST 上传画廊图片", uploadModes: [galleryUploadMode] }, 405, { Allow: "POST" });
}

function isExternalImage(url: string) {
  return /^(?:https?:)?\/\//i.test(url) && URL.canParse(url, "https://local.invalid");
}

async function persist(identity: AgentIdentity, input: GalleryUpload, operation: number) {
  const db = getDb();
  const { userKey, agent, source } = identity;
  const { galleryId, imageHash } = input;
  const rows = galleryId ? await galleryImagesForSubject(db, userKey, galleryId) : [];
  const prior = rows.find(row => row.imageHash === imageHash);
  if (!prior && rows.length >= MAX_GALLERY_IMAGES) throw new UploadProblem(409, "画廊已达到图片数量上限");
  const url = prior?.thumbnail ?? "/api/media-assets?v=" + operation;
  const key = await mediaAssetObjectKey(url, userKey);
  if (!key && !(prior && isExternalImage(url))) throw new UploadProblem(409, "无法确认已有图片的存储位置");
  let duplicate: UploadDuplicate | null = prior
    ? { image: url, existingId: galleryId, existingImageId: prior.id }
    : await findUploadDuplicate(userKey, imageHash, galleryId);

  // A matching external row is sufficient evidence. Never probe or repair its URL.
  const reuse = Boolean(prior && (!key || await env.BUCKET.head(key)));
  const newUpload = prior ? undefined : { displayBytes: input.display.byteLength, previewBytes: input.preview.byteLength };
  if (key) {
    if (reuse) await fillMissingPreview(env.BUCKET, key, input);
    else await saveGalleryFiles(env.BUCKET, key, input, Boolean(prior));
  }

  let attachment: Awaited<ReturnType<typeof attachUpload>> | undefined;
  if (galleryId) {
    try {
      attachment = await attachUpload(userKey, galleryId, key ? url : null, input);
    } finally {
      // A concurrent request may have attached the same original first. Check
      // D1 references before discarding any new object, even on a failed write.
      if (!prior && attachment?.image.thumbnail !== url) await cleanupDeletedGalleryAssets(db, userKey, [url]);
    }
  }
  const thumbnailUrl = attachment?.image.thumbnail ?? url;
  const skipped = reuse || thumbnailUrl !== url;
  if (thumbnailUrl !== url) {
    duplicate = { existingId: galleryId, existingImageId: attachment?.image.id, image: thumbnailUrl };
  }
  const external = isExternalImage(thumbnailUrl);
  const version = external ? null : new URL(thumbnailUrl, "https://local.invalid").searchParams.get("v");
  const contentType = external ? attachment?.image.mime || undefined : "image/webp";
  const asset = {
    assetId: version && /^\d+$/.test(version) ? Number(version) : null,
    ...(galleryId ? { galleryId } : {}),
    thumbnailUrl, imageHash,
  };
  return {
    status: skipped ? 200 : 201,
    // A different writer may have won attachment and discarded this pair.
    newUpload: skipped ? undefined : newUpload,
    body: {
      ok: true, source, agent, ...asset,
      asset: { ...asset, thumbnail: thumbnailUrl, contentType },
      uploadMode: input.fingerprint.uploadMode,
      ...(duplicate ? duplicateUploadWarning(duplicate, skipped) : {}),
      ...(prior && !skipped ? { restored: true, warnings: [{
        code: "duplicate_file", match: "sha256", existingId: galleryId, existingImageId: prior.id,
        message: "已在原地址补齐缺失的图片，画廊条目数量不变。",
      }] } : {}),
      ...(attachment ? { galleryImage: presentGalleryImage(attachment.image), images: attachment.images.map(presentGalleryImage) } : {}),
    },
  };
}

export async function POST(request: Request) {
  const identity = authenticateAgent(request);
  if (!isAgentIdentity(identity)) return identity;
  let input: GalleryUpload;
  try {
    input = await parseGalleryUpload(request);
  } catch (error) {
    if (error instanceof UploadProblem) return agentJson({ error: error.message }, error.status);
    return agentJson({ error: "读取图片失败" }, 500);
  }
  const { galleryId, idempotencyKey, sourceUrl, isCover, imageHash, fingerprint } = input;
  const denied = requireAgentPermission(identity, galleryId ? "gallery:update" : "gallery:create");
  if (denied) return denied;
  if (galleryId) {
    const [target] = await getDb().select({ id: userSubjects.id }).from(userSubjects).where(and(
      eq(userSubjects.userKey, identity.userKey), eq(userSubjects.id, galleryId), eq(userSubjects.type, "visual"),
    )).limit(1);
    if (!target) return agentJson({ error: "未找到画廊" }, 404);
  }
  const operation = await reserveAgentOperation(identity, {
    request, resource: "gallery_asset", action: "upload", resourceId: galleryId,
    body: { idempotencyKey, ...(galleryId ? { galleryId } : {}), sourceUrl, isCover, imageHash, ...fingerprint },
  });
  if (operation.kind !== "reserved") return operation.response;

  let outcome;
  try {
    outcome = await persist(identity, input, operation.id);
  } catch (error) {
    const problem = error instanceof UploadProblem ? error : new UploadProblem(500, "保存状态未确认，请先查询操作记录");
    const payload = { error: problem.message, retryable: false };
    await finishAgentOperation(operation.id, problem.status, payload);
    return agentJson(payload, problem.status);
  }
  try {
    const receipt = await finishAgentOperation(operation.id, outcome.status, outcome.body, {
      newUpload: outcome.newUpload, omitGalleryImagesOnOverflow: true,
    });
    return agentJson(receipt.body, receipt.status);
  } catch {
    // Persistence may already have succeeded. Keep the original lock intact.
    return agentJson({ error: "上传回执未确认，请先查询操作记录", retryable: false }, 500);
  }
}
