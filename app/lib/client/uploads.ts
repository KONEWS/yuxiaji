import type { MediaImage } from "../tracker-types";
import type { UploadUsage } from "../upload-usage";
import { readJson } from "./http";

export async function loadUploadUsage(signal: AbortSignal) {
  const response = await fetch("/api/upload-usage", { signal, cache: "no-store" });
  return readJson<UploadUsage>(response);
}

async function browserWallPreview(display: HTMLCanvasElement) {
  const scale = Math.min(1, 512 / display.width, 640 / display.height);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(display.width * scale));
  canvas.height = Math.max(1, Math.round(display.height * scale));
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.imageSmoothingQuality = "high";
  context.drawImage(display, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", 0.76));
  return blob?.type === "image/webp" && blob.size > 0 && blob.size <= 1024 * 1024 ? blob : null;
}

/** Resize a user-selected image before upload; the original file is never stored. */
export async function uploadMediaImage(file: File, purpose?: "gallery") {
  if (!file.type.startsWith("image/")) throw new Error("请选择图片文件");
  if (file.size > 20 * 1024 * 1024) throw new Error("原始图片不能超过 20 MB");
  const bitmap = await createImageBitmap(file);
  const maxDimension = 1600;
  const scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("无法处理图片");
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", 0.82));
  if (!blob) throw new Error("图片压缩失败");
  if (blob.size > 5 * 1024 * 1024) throw new Error("压缩后的缩略图不能超过 5 MB");
  const form = new FormData();
  // Browsers without a WebP encoder return PNG from canvas.toBlob().
  form.append("image", blob, blob.type === "image/png" ? "media-image.png" : "media-image.webp");
  if (purpose === "gallery") {
    form.append("purpose", purpose);
    const preview = blob.type === "image/webp" ? await browserWallPreview(canvas).catch(() => null) : null;
    if (preview) form.append("wallPreview", preview, "wall.webp");
  }
  const response = await fetch("/api/media-assets", { method: "POST", body: form });
  return readJson<{ ok: boolean; url: string }>(response);
}

export async function removeGalleryImage(id: number) {
  const response = await fetch(`/api/gallery/images?id=${encodeURIComponent(String(id))}`, {
    method: "DELETE",
    headers: { accept: "application/json" },
  });
  return readJson<{ ok: boolean; subjectId: number; images: MediaImage[] }>(response);
}
