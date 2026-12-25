import { storageProviderKey, type MediaStorageLinkInput } from "./media-storage-links.ts";

export type StorageIdentity = Pick<MediaStorageLinkInput, "provider" | "operationKey" | "path" | "url">;

export const storageConflictMessages = {
  storage_archive_key_conflict: "此归档操作键已登记，请核对已有存储关联和归档清单。",
  storage_location_conflict: "该网盘已有相同路径和分享链接，请核对已有存储关联。",
  storage_primary_conflict: "该收藏已有主存储，请刷新后重试。",
} as const;
export type StorageConflictCode = keyof typeof storageConflictMessages;

// Compare legacy rows and new inputs alike, without rewriting snapshots,
// opaque operation keys, path case or case-sensitive share tokens.
export function storageIdentity(link: StorageIdentity): StorageIdentity {
  const url = link.url.trim();
  return {
    provider: storageProviderKey(link.provider), operationKey: link.operationKey,
    path: link.path.trim(), url: URL.parse(url)?.href ?? url,
  };
}

export function storageIdentityConflict(left: StorageIdentity, right: StorageIdentity) {
  const a = storageIdentity(left);
  const b = storageIdentity(right);
  if (a.provider !== b.provider) return;
  if (a.operationKey && a.operationKey === b.operationKey) return "storage_archive_key_conflict";
  // A legacy whitespace-only path still counts as nonempty in the SQL index.
  const exact = left.provider === right.provider && left.path && left.url && left.path === right.path && left.url === right.url;
  if (exact || (a.path && a.url && a.path === b.path && a.url === b.url)) return "storage_location_conflict";
}

/** SQLite reports the same two leading columns for all three unique indexes. */
export function storageConstraintConflict(message: string): StorageConflictCode | undefined {
  const columns = /UNIQUE constraint failed:\s*(media_storage_links\.\w+(?:,\s*media_storage_links\.\w+)*)/i.exec(message)?.[1]
    .replaceAll("media_storage_links.", "").replaceAll(" ", "");
  if (columns === "user_key,media_id,provider,operation_key" || message.includes("media_storage_links_archive_key_idx")) {
    return "storage_archive_key_conflict";
  }
  if (columns === "user_key,media_id,provider,path,url" || message.includes("media_storage_links_location_idx")) {
    return "storage_location_conflict";
  }
  if (columns === "user_key,media_id" || message.includes("media_storage_links_primary_idx")) {
    return "storage_primary_conflict";
  }
}
