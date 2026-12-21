import { gallerySizesFit, staticWebP, type Dimensions } from "./gallery-webp";

export const galleryUploadMode = "prepared-v1";
const MiB = 1024 * 1024;
export class UploadProblem extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export type GalleryUpload = {
  display: ArrayBuffer;
  preview: ArrayBuffer;
  size: Dimensions;
  fingerprint: { uploadMode: typeof galleryUploadMode; displaySha256: string; previewSha256: string };
  galleryId: number | null;
  idempotencyKey: string;
  isCover: boolean;
  sourceUrl: string;
  imageHash: string;
};

async function sha256(bytes: ArrayBuffer) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, n => n.toString(16).padStart(2, "0")).join("");
}

function field(data: FormData, key: string) {
  const values = data.getAll(key);
  if (values.length > 1) throw new UploadProblem(400, key + " 不能重复");
  return values[0];
}

function text(data: FormData, key: string, trim = true): string | undefined {
  const value = field(data, key);
  if (value === undefined) return;
  if (typeof value !== "string") throw new UploadProblem(400, key + " 必须是文本");
  return trim ? value.trim() : value;
}

function file(data: FormData, key: string, limit: number) {
  const part = field(data, key);
  if (!part || typeof part === "string" || !part.size) throw new UploadProblem(400, "缺少文件 " + key);
  if (part.size > limit) throw new UploadProblem(413, key + " 文件过大");
  if (part.type !== "image/webp") throw new UploadProblem(415, key + " 必须是 image/webp");
  return part;
}

function destination(request: Request, form: FormData) {
  const params = new URL(request.url).searchParams;
  const ids = ["galleryId", "id"].flatMap(key => [text(form, key), ...params.getAll(key)])
    .filter(value => value !== undefined);
  const id = Number(ids[0]);
  if (ids.length && (new Set(ids).size > 1 || !/^[1-9]\d*$/.test(ids[0]) || !Number.isSafeInteger(id))) {
    throw new UploadProblem(400, "画廊编号无效或不一致");
  }
  const keys = [text(form, "idempotencyKey"), request.headers.get("idempotency-key"), request.headers.get("x-idempotency-key")]
    .filter(value => value != null);
  if (new Set(keys).size !== 1 || !keys[0] || keys[0].length > 160) {
    throw new UploadProblem(400, "请提供唯一且长度为 1 到 160 个字符的幂等键");
  }
  // These two fields participate in historical operation fingerprints.
  const cover = text(form, "isCover", false)?.toLowerCase();
  return {
    galleryId: ids.length ? id : null,
    idempotencyKey: keys[0],
    isCover: cover === "true",
    sourceUrl: text(form, "sourceUrl", false) ?? "",
  };
}

export async function parseGalleryUpload(request: Request): Promise<GalleryUpload> {
  if (!/^multipart\/form-data(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) {
    throw new UploadProblem(415, "画廊上传需要 multipart/form-data");
  }
  const form = await request.formData().catch(() => { throw new UploadProblem(400, "无法读取上传表单"); });
  const target = destination(request, form);
  const mode = text(form, "uploadMode");
  if (mode !== galleryUploadMode || form.has("image")) {
    throw new UploadProblem(400, "画廊仅支持 prepared-v1，请提交 display、wallPreview 和 sourceSha256，不传 image");
  }
  const imageHash = text(form, "sourceSha256")?.toLowerCase();
  if (!imageHash || !/^[0-9a-f]{64}$/.test(imageHash)) throw new UploadProblem(400, "原图摘要必须为 64 位十六进制");
  const main = file(form, "display", 5 * MiB);
  const wall = file(form, "wallPreview", MiB);
  const [display, preview] = await Promise.all([main.arrayBuffer(), wall.arrayBuffer()]);
  const size = staticWebP(display);
  const reduced = staticWebP(preview);
  if (!size || !reduced || !gallerySizesFit(size, reduced)) throw new UploadProblem(422, "请检查静态 WebP 的结构、尺寸和宽高比");
  const [displaySha256, previewSha256] = await Promise.all([sha256(display), sha256(preview)]);
  return { ...target, imageHash, display, preview, size, fingerprint: { uploadMode: mode, displaySha256, previewSha256 } };
}
