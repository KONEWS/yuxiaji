import { imageSize } from "image-size";
import { agentJson } from "./agent-operations";

export const PREPARED_GALLERY_MODE = "prepared-v1";

// Check the container and require a single static frame, including for VP8X
// (e.g. transparent images). Reading dimensions alone accepts empty canvases.
function webpDimensions(buffer: ArrayBuffer, maxWidth: number, maxHeight: number) {
  const view = new DataView(buffer);
  if (buffer.byteLength < 30 || view.getUint32(4, true) + 8 !== buffer.byteLength) return null;
  const bytes = new Uint8Array(buffer);
  let dimensions;
  try {
    dimensions = imageSize(bytes);
  } catch {
    return null;
  }
  const { width, height, type } = dimensions;
  if (type !== "webp" || width < 1 || height < 1 || width > maxWidth || height > maxHeight) return null;
  let frame = false;
  for (let offset = 12; offset < bytes.length;) {
    if (offset + 8 > bytes.length) return null;
    const chunk = String.fromCharCode(...bytes.subarray(offset, offset + 4));
    const size = view.getUint32(offset + 4, true);
    const start = offset + 8;
    const end = start + size + (size & 1);
    if (end > bytes.length || chunk === "ANIM" || chunk === "ANMF") return null;
    if (chunk === "VP8X" && (offset !== 12 || size !== 10 || (bytes[start] & 2))) return null;
    if (chunk === "VP8 " || chunk === "VP8L") {
      if (frame) return null;
      frame = true;
      if (chunk === "VP8 ") {
        if (size <= 10 || view.getUint16(start + 3) !== 0x9d01 || bytes[start + 5] !== 0x2a
          || (view.getUint16(start + 6, true) & 0x3fff) !== width || (view.getUint16(start + 8, true) & 0x3fff) !== height) return null;
      } else {
        if (size <= 5 || bytes[start] !== 0x2f) return null;
        const bits = view.getUint32(start + 1, true);
        if ((bits & 0x3fff) + 1 !== width || ((bits >>> 14) & 0x3fff) + 1 !== height) return null;
      }
    }
    offset = end;
  }
  return frame ? { width, height } : null;
}

export async function readPreparedGallery(form: FormData) {
  const fields = ["uploadMode", "display", "wallPreview", "sourceSha256"];
  // A legacy source hash, if supplied, is ignored. Always hash the actual
  // original in that mode, and never downgrade a partial prepared upload.
  if (!form.has("display") && !form.has("wallPreview")
    && (!form.has("uploadMode") || (form.getAll("uploadMode").length === 1 && form.get("uploadMode") === "legacy"))) return null;
  if (form.get("uploadMode") !== PREPARED_GALLERY_MODE || form.has("image") || fields.some(field => form.getAll(field).length !== 1)) {
    return agentJson({ error: "prepared-v1 必须单独提交 display、wallPreview 和 sourceSha256，不能混用 image" }, 400);
  }
  const source = form.get("sourceSha256");
  if (typeof source !== "string" || !/^[a-f0-9]{64}$/i.test(source)) return agentJson({ error: "sourceSha256 必须是原始文件的 64 位十六进制 SHA-256" }, 400);
  const display = form.get("display");
  const preview = form.get("wallPreview");
  if (!(display instanceof File) || !(preview instanceof File) || display.type !== "image/webp" || preview.type !== "image/webp") {
    return agentJson({ error: "展示图和预览图均须为 image/webp 文件" }, 415);
  }
  if (display.size > 5 * 1024 * 1024 || preview.size > 1024 * 1024) return agentJson({ error: "展示图上限 5 MiB，预览图上限 1 MiB" }, 413);
  const displayBytes = await display.arrayBuffer();
  const previewBytes = await preview.arrayBuffer();
  const large = webpDimensions(displayBytes, 1600, 16383);
  const small = webpDimensions(previewBytes, 512, 640);
  if (!large || !small || small.width > large.width || small.height > large.height
    || Math.abs(small.width * large.height - small.height * large.width) > Math.max(large.width, large.height)) {
    return agentJson({ error: "请提供有效静态 WebP，展示图宽度不超过 1600，预览须等比缩小至 512 × 640 以内" }, 422);
  }
  return { sourceHash: source.toLowerCase(), displayBytes, previewBytes, ...large };
}
