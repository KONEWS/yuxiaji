import { type GalleryUpload, UploadProblem } from "./gallery-upload-input";
import { wallPreviewKey } from "./media-storage";

const webp = { contentType: "image/webp" };
const createOnly = { etagDoesNotMatch: "*" };

export async function saveGalleryFiles(
  bucket: R2Bucket, key: string, input: GalleryUpload, repairing: boolean,
) {
  // Publish the display last. A failed second PUT must not disturb a prior repair
  // or delete a different writer's completed pair.
  const secondary = wallPreviewKey(key);
  const old = repairing ? await bucket.head(secondary) : null;
  const preview = old ?? await bucket.put(secondary, input.preview, {
    httpMetadata: webp, onlyIf: createOnly,
  });
  if (!preview) throw new UploadProblem(409, "预览图已发生变化，请核对上传结果");
  try {
    const written = await bucket.put(key, input.display, {
      httpMetadata: webp, onlyIf: createOnly, customMetadata: { wallPreview: "provided" },
    });
    if (!written) throw new UploadProblem(409, "展示图已存在，请核对上传结果");
  } catch (failure) {
    if (!old && !(await bucket.head(key)) && (await bucket.head(secondary))?.etag === preview.etag) {
      await bucket.delete(secondary);
    }
    throw failure;
  }
}

export async function fillMissingPreview(bucket: R2Bucket, key: string, input: GalleryUpload) {
  const target = wallPreviewKey(key);
  if (await bucket.head(target)) return;
  const result = await bucket.put(target, input.preview, { httpMetadata: webp, onlyIf: createOnly });
  if (!result && !(await bucket.head(target))) throw new Error("预览图未保存");
}
