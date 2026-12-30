import { getDb } from "../../db";
import { uploadDuplicateQueries } from "./duplicate-lookups";
import { mediaAssetExists } from "./media-storage";

export type UploadDuplicate = { existingId: number | null; existingImageId?: number; existingAssetId?: number; image: string };

/** Exact source-byte matches, shared across agents but always scoped to the owner.
 * Old successful upload receipts retain hashes even when cover metadata does not.
 * Join covers to their current URL so replaced covers are not treated as current.
 */
export async function findUploadDuplicate(userKey: string, hash: string, targetId: number | null): Promise<UploadDuplicate | null> {
  const queries = uploadDuplicateQueries(getDb(), userKey, hash, targetId);
  const [galleries, covers, restored] = await Promise.all([queries.galleries, queries.covers, queries.restored]);
  const matches = [...galleries, ...[...covers, ...restored].filter((row): row is { existingId: number; image: string } => Boolean(row.image))];
  matches.sort((a, b) => Number(b.existingId === targetId) - Number(a.existingId === targetId));
  for (const match of matches) {
    if (await mediaAssetExists(match.image, userKey)) return match;
  }
  // Standalone uploads can exist before an Agent creates/attaches a gallery.
  // Check object existence: stale receipts must not resurrect deleted assets.
  const standalone = await queries.standalone;
  for (const match of standalone) {
    if (await mediaAssetExists(match.image, userKey)) {
      const version = new URL(match.image, "https://local.invalid").searchParams.get("v");
      return { ...match, existingId: null, ...(version && /^\d+$/.test(version) ? { existingAssetId: Number(version) } : {}) };
    }
  }
  return null;
}

export function duplicateUploadWarning(match: UploadDuplicate, skipped: boolean) {
  return {
    duplicate: true,
    skipped,
    warnings: [{
      code: "duplicate_file",
      message: skipped ? "检测到相同文件，已跳过重复保存并保留现有图片。" : "检测到其他位置已上传相同文件，本次仍按指定目标保存；请核对是否需要。",
      match: "sha256",
      ...(match.existingId ? { existingId: match.existingId } : {}),
      ...(match.existingImageId ? { existingImageId: match.existingImageId } : {}),
      ...(match.existingAssetId ? { existingAssetId: match.existingAssetId } : {}),
    }],
  };
}
