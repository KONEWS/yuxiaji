import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { getDb } from "../../../../../db";
import { userSubjectImages, userSubjects } from "../../../../../db/schema";
import { authenticateAgent, isAgentIdentity, requireAgentPermission } from "../../../../lib/agent-auth";
import { agentJson, finishAgentOperation, reserveAgentOperation } from "../../../../lib/agent-operations";
import { appendGalleryImage, presentGalleryImage } from "../../../../lib/gallery-images";
import { duplicateUploadWarning, findUploadDuplicate } from "../../../../lib/upload-duplicates";
import { mediaAssetObjectKey, storeUploadedWallPreview, wallPreviewKey } from "../../../../lib/media-storage";
import { PREPARED_GALLERY_MODE, readPreparedGallery } from "../../../../lib/prepared-gallery";

const MAX_INPUT_BYTES = 20 * 1024 * 1024;
const MAX_THUMBNAIL_BYTES = 5 * 1024 * 1024;
const ALLOWED_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const MIME_ALIASES: Record<string, string> = {
  "image/jpg": "image/jpeg",
  "image/pjpeg": "image/jpeg",
  "image/x-png": "image/png",
};

function bytesStartWith(bytes: Uint8Array, signature: number[]) {
  return signature.every((value, index) => bytes[index] === value);
}

function detectImageType(bytes: Uint8Array) {
  if (bytesStartWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (bytesStartWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (bytesStartWith(bytes, [0x52, 0x49, 0x46, 0x46]) && bytesStartWith(bytes.subarray(8), [0x57, 0x45, 0x42, 0x50])) return "image/webp";
  return null;
}

function normalizeDeclaredType(value: string) {
  const type = value.split(";", 1)[0].trim().toLowerCase();
  if (!type || type === "application/octet-stream" || type === "binary/octet-stream") return "";
  return MIME_ALIASES[type] || type;
}

function parsePositiveId(value: FormDataEntryValue | string | null) {
  const id = Number(typeof value === "string" ? value : "");
  return Number.isInteger(id) && id > 0 ? id : null;
}

async function userHash(userKey: string) {
  const bytes = new TextEncoder().encode(userKey);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest)).map((item) => item.toString(16).padStart(2, "0")).join("");
}

async function imageHash(source: ArrayBuffer) {
  const digest = await crypto.subtle.digest("SHA-256", source);
  return Array.from(new Uint8Array(digest)).map((item) => item.toString(16).padStart(2, "0")).join("");
}

async function readLegacyImage(file: FormDataEntryValue | null) {
  if (!(file instanceof File)) return agentJson({ error: "请选择图片文件" }, 400);
  if (file.size <= 0 || file.size > MAX_INPUT_BYTES) return agentJson({ error: "原始图片不能超过 20 MB" }, 413);
  const bytes = await file.arrayBuffer();
  const detectedType = detectImageType(new Uint8Array(bytes));
  const declaredType = normalizeDeclaredType(file.type || "");
  if (!detectedType || !ALLOWED_TYPES.has(detectedType)) return agentJson({ error: "图片必须是有效的 JPEG、PNG 或 WebP" }, 415);
  if (declaredType && (!ALLOWED_TYPES.has(declaredType) || declaredType !== detectedType)) {
    return agentJson({ error: "图片内容与 MIME 类型不匹配", details: `声明为 ${declaredType || file.type}，实际为 ${detectedType}` }, 415);
  }
  return { bytes, detectedType };
}

async function storeDisplay(key: string, bytes: ArrayBuffer, preview?: ArrayBuffer) {
  const httpMetadata = { contentType: "image/webp" };
  await env.BUCKET.put(key, bytes, { httpMetadata, ...(preview ? { customMetadata: { wallPreview: "provided" } } : {}) });
  if (preview) await env.BUCKET.put(wallPreviewKey(key), preview, { httpMetadata });
}

async function repairPreview(key: string, preview: ArrayBuffer) {
  const previewKey = wallPreviewKey(key);
  if (!await env.BUCKET.head(previewKey)) {
    await env.BUCKET.put(previewKey, preview, { httpMetadata: { contentType: "image/webp" } });
  }
}

function responsePayload(identity: { agent: string }, assetId: number | null, objectKey: string, galleryId: number | null, thumbnailUrl: string, hash: string) {
  const asset = { assetId, ...(galleryId ? { galleryId } : {}), thumbnailUrl, thumbnail: thumbnailUrl, objectKey, imageHash: hash, contentType: "image/webp" };
  return { ok: true, source: "openclaw", agent: identity.agent, assetId, ...(galleryId ? { galleryId } : {}), thumbnailUrl, objectKey, imageHash: hash, asset };
}

function assetIdFromUrl(url: string) {
  const version = new URL(url, "https://local.invalid").searchParams.get("v");
  return version && /^\d+$/.test(version) ? Number(version) : null;
}

export async function uploadGalleryImage(request: Request, images = env.IMAGES) {
  const identity = authenticateAgent(request);
  if (!isAgentIdentity(identity)) return identity;

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return agentJson({ error: "请求必须是 multipart/form-data" }, 400);
  }
  const idempotencyKey = String(form.get("idempotencyKey") || request.headers.get("idempotency-key") || request.headers.get("x-idempotency-key") || "").trim();
  if (!idempotencyKey) return agentJson({ error: "上传需要 idempotencyKey" }, 400);
  const url = new URL(request.url);
  const galleryId = parsePositiveId(form.get("galleryId") || form.get("id") || url.searchParams.get("galleryId") || url.searchParams.get("id"));
  // Attaching an image to an existing gallery is an update operation. Keep
  // create permission for standalone uploads so agents can be least-privilege
  // configured without granting both capabilities.
  const denied = requireAgentPermission(identity, galleryId ? "gallery:update" : "gallery:create");
  if (denied) return denied;
  const upload = await readPreparedGallery(form) ?? await readLegacyImage(form.get("image"));
  if (upload instanceof Response) return upload;
  const prepared = "displayBytes" in upload ? upload : null;
  const mode = prepared ? { uploadMode: PREPARED_GALLERY_MODE } : {};

  if (galleryId) {
    let galleryExists: { id: number }[];
    try {
      galleryExists = await getDb().select({ id: userSubjects.id }).from(userSubjects).where(and(
        eq(userSubjects.id, galleryId),
        eq(userSubjects.userKey, identity.userKey),
        eq(userSubjects.type, "visual"),
      )).limit(1);
    } catch (error) {
      return agentJson({ error: "读取画廊记录失败", details: error instanceof Error ? error.message : String(error) }, 500);
    }
    if (!galleryExists.length) return agentJson({ error: "画廊记录不存在或无权修改", details: `galleryId=${galleryId}` }, 404);
  }

  let hash: string;
  let fingerprint;
  try {
    // A prepared upload never sends the original. Keep its Agent-supplied
    // digest for cross-version deduplication, but bind retries to BOTH files.
    if ("displayBytes" in upload) {
      hash = upload.sourceHash;
      fingerprint = { ...mode, displaySha256: await imageHash(upload.displayBytes), previewSha256: await imageHash(upload.previewBytes) };
    } else {
      hash = await imageHash(upload.bytes);
      fingerprint = { contentType: upload.detectedType, size: upload.bytes.byteLength };
    }
  } catch (error) {
    return agentJson({ error: "图片 hash 计算失败", details: error instanceof Error ? error.message : String(error) }, 500);
  }

  let reservation: Awaited<ReturnType<typeof reserveAgentOperation>>;
  try {
    reservation = await reserveAgentOperation(identity, {
      request,
      body: { idempotencyKey, ...(galleryId ? { galleryId } : {}), ...fingerprint, imageHash: hash, sourceUrl: String(form.get("sourceUrl") || ""), isCover: String(form.get("isCover") || "").toLowerCase() === "true" },
      resource: "gallery_asset",
      action: "upload",
      resourceId: galleryId,
    });
  } catch (error) {
    return agentJson({ error: "上传操作记录失败", details: error instanceof Error ? error.message : String(error) }, 500);
  }
  if (reservation.kind !== "reserved") return reservation.response;

  let objectKey = "";
  const thumbnailUrl = `/api/media-assets?v=${reservation.id}`;
  try {
    const match = await findUploadDuplicate(identity.userKey, hash, galleryId);
    if (galleryId && match?.existingId === galleryId && match.existingImageId) {
      if (prepared) {
        const key = await mediaAssetObjectKey(match.image, identity.userKey);
        if (key) await repairPreview(key, prepared.previewBytes);
      }
      const attached = await appendGalleryImage(getDb(), identity.userKey, galleryId, {
        thumbnail: match.image, imageHash: hash,
        isCover: String(form.get("isCover") || "").toLowerCase() === "true",
      });
      const payload = {
        ...mode,
        ...responsePayload(identity, assetIdFromUrl(attached.image.thumbnail), "", galleryId, attached.image.thumbnail, hash),
        ...duplicateUploadWarning(match, true),
        galleryImage: presentGalleryImage(attached.image), images: attached.images.map(presentGalleryImage),
      };
      await finishAgentOperation(reservation.id, 200, payload);
      return agentJson(payload);
    }
    let thumbnailBytes: ArrayBuffer;
    if ("displayBytes" in upload) {
      thumbnailBytes = upload.displayBytes;
    } else {
      if (!images) {
        const payload = { error: "Cloudflare Images 绑定不可用，暂时无法生成缩略图", retryable: true, retryAfterSeconds: 5 };
        await finishAgentOperation(reservation.id, 503, payload, { retrySafe: true });
        return agentJson(payload, 503);
      }
      const transformed = await images.input(new Blob([upload.bytes], { type: upload.detectedType }).stream())
        .transform({ width: 1600, fit: "scale-down" })
        .output({ format: "image/webp", quality: 82 });
      const thumbnail = await transformed.response();
      if (!thumbnail.ok || !thumbnail.body) throw new Error("缩略图生成失败");
      thumbnailBytes = await thumbnail.arrayBuffer();
      if (thumbnailBytes.byteLength > MAX_THUMBNAIL_BYTES) throw new Error("生成的缩略图不能超过 5 MB");
    }
    objectKey = `media-assets/${await userHash(identity.userKey)}/gallery/${reservation.id}`;
    await storeDisplay(objectKey, thumbnailBytes, prepared?.previewBytes);
    const attached = galleryId
      ? await appendGalleryImage(getDb(), identity.userKey, galleryId, {
        thumbnail: thumbnailUrl,
        imageHash: hash,
        mime: "image/webp",
        width: prepared?.width,
        height: prepared?.height,
        sourceUrl: String(form.get("sourceUrl") || ""),
        isCover: String(form.get("isCover") || "").toLowerCase() === "true",
      })
      : null;
    const duplicate = Boolean(attached?.duplicate);
    let restoredKey = "";
    if (duplicate) {
      const previousKey = await mediaAssetObjectKey(attached!.image.thumbnail, identity.userKey);
      if (previousKey && !await env.BUCKET.head(previousKey)) {
        // A historical image row can outlive its R2 object. Repair that URL
        // instead of deleting the fresh upload and returning a broken image.
        await storeDisplay(previousKey, thumbnailBytes, prepared?.previewBytes);
        restoredKey = previousKey;
      } else if (previousKey && prepared) {
        await repairPreview(previousKey, prepared.previewBytes);
      }
      await env.BUCKET.delete([objectKey, wallPreviewKey(objectKey)]);
      objectKey = "";
    }
    const restored = Boolean(restoredKey);
    const savedKey = objectKey || restoredKey;
    if (savedKey && !prepared) await storeUploadedWallPreview(env.BUCKET, images, savedKey, thumbnailBytes);
    const responseUrl = attached?.image.thumbnail || thumbnailUrl;
    const payload = {
      ...mode,
      ...responsePayload(identity, assetIdFromUrl(responseUrl), objectKey, galleryId, responseUrl, hash),
      ...(duplicate && attached ? duplicateUploadWarning({ existingId: galleryId, existingImageId: attached.image.id, image: attached.image.thumbnail }, !restored)
        : match ? duplicateUploadWarning(match, false) : {}),
      ...(restored ? { restored: true, warnings: [{ code: "duplicate_file", match: "sha256", existingId: galleryId, message: "检测到相同文件，但原展示文件缺失，已恢复原图片地址。" }] } : {}),
      ...(attached ? { galleryImage: presentGalleryImage(attached.image), images: attached.images.map(presentGalleryImage) } : {}),
    };
    await finishAgentOperation(reservation.id, 201, payload);
    return agentJson(payload, 201);
  } catch (error) {
    if (objectKey) {
      try {
        const db = getDb();
        const [imageReferences, subjectReferences] = await Promise.all([
          db.select({ id: userSubjectImages.id }).from(userSubjectImages).where(and(
            eq(userSubjectImages.userKey, identity.userKey),
            eq(userSubjectImages.thumbnail, thumbnailUrl),
          )).limit(1),
          db.select({ id: userSubjects.id }).from(userSubjects).where(and(
            eq(userSubjects.userKey, identity.userKey),
            eq(userSubjects.thumbnail, thumbnailUrl),
          )).limit(1),
        ]);
        if (!imageReferences.length && !subjectReferences.length) await env.BUCKET.delete([objectKey, wallPreviewKey(objectKey)]);
      } catch { /* Keep the object when reference status is uncertain. */ }
    }
    const payload = { error: "图片上传失败", details: error instanceof Error ? error.message : String(error) };
    await finishAgentOperation(reservation.id, 500, payload).catch(() => undefined);
    return agentJson(payload, 500);
  }
}

export function GET() {
  return agentJson({ error: "请使用 POST 上传画廊图片", uploadModes: ["legacy", PREPARED_GALLERY_MODE] }, 405, { allow: "POST" });
}

export function POST(request: Request) {
  return uploadGalleryImage(request);
}
