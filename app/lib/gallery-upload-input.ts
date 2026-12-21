import { gallerySizesFit, staticWebP, type Dimensions } from "./gallery-webp";

export const uploadModes = ["legacy", "prepared-v1"] as const;
const MiB = 1024 * 1024;
export const maxDisplayBytes = 5 * MiB;
export class UploadProblem extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

type Pair = {
  mode: "prepared-v1";
  display: ArrayBuffer;
  preview: ArrayBuffer;
  size: Dimensions;
  fingerprint: { uploadMode: "prepared-v1"; displaySha256: string; previewSha256: string };
};
type Original = {
  mode: "legacy";
  file: File;
  fingerprint: { contentType: string; size: number };
};
type Target = {
  galleryId: number | null;
  idempotencyKey: string;
  isCover: boolean;
  sourceUrl: string;
  imageHash: string;
};
export type GalleryUpload = Target & (Pair | Original);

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
  if (key !== "image" && part.type !== "image/webp") throw new UploadProblem(415, key + " 必须是 image/webp");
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

async function originalType(image: File) {
  const prefix = new Uint8Array(await image.slice(0, 12).arrayBuffer());
  const starts = (...bytes: number[]) => bytes.every((n, i) => n === prefix[i]);
  let mime = "";
  if (starts(255, 216, 255)) mime = "image/jpeg";
  if (starts(137, 80, 78, 71, 13, 10, 26, 10)) mime = "image/png";
  if (starts(82, 73, 70, 70) && String.fromCharCode(...prefix.subarray(8)) === "WEBP") mime = "image/webp";
  const declared = image.type.replace(/^image\/(jpg|pjpeg)$/, "image/jpeg").replace(/^image\/x-png$/, "image/png");
  if (!mime || (declared && declared !== "application/octet-stream" && mime !== declared)) {
    throw new UploadProblem(415, "请上传类型匹配的 JPEG、PNG 或 WebP 原图");
  }
  return mime;
}

export async function parseGalleryUpload(request: Request): Promise<GalleryUpload> {
  if (!/^multipart\/form-data(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) {
    throw new UploadProblem(415, "画廊上传需要 multipart/form-data");
  }
  const form = await request.formData().catch(() => { throw new UploadProblem(400, "无法读取上传表单"); });
  const target = destination(request, form);
  const mode = text(form, "uploadMode") ?? "legacy";
  if (mode === "legacy") {
    if (["display", "wallPreview", "sourceSha256"].some(name => form.has(name))) {
      throw new UploadProblem(400, "双图上传必须使用 prepared-v1");
    }
    const image = file(form, "image", 20 * MiB);
    const contentType = await originalType(image);
    return { ...target, mode, file: image, imageHash: await sha256(await image.arrayBuffer()), fingerprint: { contentType, size: image.size } };
  }
  if (mode !== "prepared-v1" || form.has("image")) throw new UploadProblem(400, "不支持的上传模式或文件组合");
  const imageHash = text(form, "sourceSha256")?.toLowerCase();
  if (!imageHash || !/^[0-9a-f]{64}$/.test(imageHash)) throw new UploadProblem(400, "原图摘要必须为 64 位十六进制");
  const main = file(form, "display", maxDisplayBytes);
  const wall = file(form, "wallPreview", MiB);
  const [display, preview] = await Promise.all([main.arrayBuffer(), wall.arrayBuffer()]);
  const size = staticWebP(display);
  const reduced = staticWebP(preview);
  if (!size || !reduced || !gallerySizesFit(size, reduced)) throw new UploadProblem(422, "请检查静态 WebP 的结构、尺寸和宽高比");
  const [displaySha256, previewSha256] = await Promise.all([sha256(display), sha256(preview)]);
  return { ...target, mode, imageHash, display, preview, size, fingerprint: { uploadMode: mode, displaySha256, previewSha256 } };
}
