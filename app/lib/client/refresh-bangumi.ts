import { syncBangumi } from "./catalog";
import type { SyncSettings } from "../constants";
import type { MediaType } from "../tracker-types";

// Only the server can decide which fields were accepted. Reload confirmed
// records after the operation, including their new optimistic revisions.
export async function refreshBangumiRecords(types: MediaType[], syncSettings: SyncSettings) {
  if (!types.length) throw new Error("请先选择需要使用 Bangumi 的媒体类型");
  const response = await syncBangumi({ types, syncSettings });
  if (!response.requested && !response.synced) throw new Error("所选类型里还没有绑定 Bangumi 的条目");
  return response;
}
