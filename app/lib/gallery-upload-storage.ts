import { type GalleryUpload, maxDisplayBytes, UploadProblem } from "./gallery-upload-input";
import { storeUploadedWallPreview, wallPreviewKey } from "./media-storage";

const webp = { contentType: "image/webp" };
const createOnly = { etagDoesNotMatch: "*" };

async function convert(file: File, images: ImagesBinding | null | undefined) {
  if (!images) throw new UploadProblem(503, "原图转换服务暂不可用");
  let bytes: ArrayBuffer;
  try {
    const stream = images.input(file.stream()).transform({ fit: "scale-down", width: 1600 });
    const output = await stream.output({ quality: 82, format: webp.contentType });
    const response = await output.response();
    if (!response.ok) throw new UploadProblem(response.status >= 500 ? 503 : 422, "原图转换失败");
    bytes = await response.arrayBuffer();
  } catch (error) {
    if (error instanceof UploadProblem) throw error;
    throw new UploadProblem(503, "原图转换服务暂不可用");
  }
  if (!bytes.byteLength) throw new UploadProblem(422, "转换后没有图片数据");
  if (bytes.byteLength > maxDisplayBytes) throw new UploadProblem(413, "转换后的图片超过 5 MiB");
  return bytes;
}

export async function saveGalleryFiles(
  bucket: R2Bucket, key: string, input: GalleryUpload, repairing: boolean, images?: ImagesBinding | null,
) {
  if (input.mode === "legacy") {
    const bytes = await convert(input.file, images);
    const written = await bucket.put(key, bytes, { httpMetadata: webp, onlyIf: createOnly });
    if (!written) throw new UploadProblem(409, "展示图已存在，请核对上传结果");
    await storeUploadedWallPreview(bucket, images ?? undefined, key, bytes);
    return;
  }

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
  if (input.mode !== "prepared-v1") return;
  const target = wallPreviewKey(key);
  if (await bucket.head(target)) return;
  const result = await bucket.put(target, input.preview, { httpMetadata: webp, onlyIf: createOnly });
  if (!result && !(await bucket.head(target))) throw new Error("预览图未保存");
}
