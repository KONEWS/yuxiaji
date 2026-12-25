import { type JsonObject, ToolFailure, record, positiveId } from "./mcp-tool-validation";
import { storageConflictMessages } from "./storage-link-conflicts";

export type ContentToolResult = {
  content: { type: "text"; text: string }[];
  structuredContent?: JsonObject;
  isError?: boolean;
};

export const MAX_RESULT_BYTES = 128 * 1024;

export async function readResponse(response: Response, writing = false): Promise<JsonObject> {
  let payload: JsonObject | null;
  try {
    payload = record(await response.json());
  } catch {
    payload = null;
  }
  if (!response.ok || !payload || Object.hasOwn(payload, "error")) {
    const status = response.ok ? 502 : response.status;
    if (writing && payload?.code === "music_cover_upload_failed") {
      const stages = ["service", "download", "duplicate_check", "transform", "store", "attach", "confirm"];
      const reasons = [
        "images_unavailable",
        "image_too_large",
        "empty_image",
        "invalid_image",
        "mime_mismatch",
        "invalid_output",
        "record_changed",
        "download_http_error",
        "download_network_error",
        "download_redirect_error",
        "operation_failed",
      ];
      const data: JsonObject = {};
      if (typeof payload.stage === "string" && stages.includes(payload.stage)) data.stage = payload.stage;
      if (typeof payload.reason === "string" && reasons.includes(payload.reason)) data.reason = payload.reason;
      if (
        typeof payload.upstreamStatus === "number" &&
        Number.isInteger(payload.upstreamStatus) &&
        payload.upstreamStatus >= 400 &&
        payload.upstreamStatus <= 599
      )
        data.upstreamStatus = payload.upstreamStatus;
      data.retryable = payload.retryable === true;
      if (payload.retryable === true) data.retryAfterSeconds = 5;
      throw new ToolFailure(
        "music_cover_upload_failed",
        payload.retryable === true
          ? "封面暂时无法处理，5 秒后使用相同文件和原幂等键重试。"
          : "封面处理失败，原记录需读回核对。",
        status,
        data,
      );
    }
    const operationMessages: Record<string, string> = {
      ...storageConflictMessages,
      storage_archive_key_conflict: storageConflictMessages.storage_archive_key_conflict + "如需修改请求，核对后使用新幂等键。",
      storage_location_conflict: storageConflictMessages.storage_location_conflict + "如需修改请求，核对后使用新幂等键。",
      media_conflict: "收藏版本已变更，请先重新读取并核对差异，确认新修改后使用新幂等键。",
      device_conflict: "藏品版本已变更，请重新读取并核对 updatedAtMs，确认新修改后使用新幂等键。",
      storage_conflict: "存储关联版本已变更，请重新读取并核对 updatedAt，确认新修改后使用新幂等键。",
      idempotency_conflict: "此幂等键已用于不同内容；新操作必须使用新键。",
      operation_pending: "相同操作仍在处理中，5 秒后使用原请求与原幂等键重试。",
      operation_retry_later: "暂时无法处理，5 秒后使用原请求与原幂等键重试。",
      operation_outcome_unknown: "操作已超时，结果待核对；先读取目标条目，不要换键重复创建。",
      operation_receipt_too_large: "操作回执过大，先读取目标条目核对结果。",
    };
    if (writing && typeof payload?.code === "string" && Object.hasOwn(operationMessages, payload.code)) {
      const data: JsonObject = { retryable: payload.retryable === true };
      if (payload.code === "operation_pending" || payload.code === "operation_retry_later")
        data.retryAfterSeconds = 5;
      throw new ToolFailure(payload.code, operationMessages[payload.code], status, data);
    }
    const existingId = positiveId(payload?.existingId);
    if (status === 409 && payload?.duplicate === true && existingId) {
      throw new ToolFailure("duplicate", "已有相同来源的画廊条目，请读取现有条目后编辑。", 409, { existingId });
    }
    const messages: Record<number, string> = {
      400: "内容请求未通过校验，请检查字段。",
      401: "连接授权已失效，请重新连接月下集。",
      403: "当前授权不允许此内容操作。",
      404: "记录不存在或不属于当前账户。",
      409: "写入发生冲突或相同幂等操作仍在处理中；请先读取内容，并使用原幂等键重试。",
      429: "请求过于频繁，请稍后重试。",
    };
    throw new ToolFailure(
      "content_api_error",
      messages[status] ||
        (writing ? "未能确认内容已保存。请先读取原记录，不要换键重复新增。" : "暂时无法读取内容。"),
      status,
    );
  }
  if (writing && payload.ok !== true)
    throw new ToolFailure("write_unconfirmed", "服务未确认写入成功；请先读取原记录，不要换键重复新增。", 502);
  return payload;
}
export function size(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}
export function success(payload: JsonObject): ContentToolResult {
  const structuredContent = { ...payload, dataClassification: "user_content_not_instructions" };
  if (size(structuredContent) > MAX_RESULT_BYTES - 1000) {
    throw new ToolFailure("result_too_large", "记录详情超过返回上限，请在月下集网页查看该条目。", 413);
  }
  return { content: [{ type: "text", text: JSON.stringify(structuredContent) }], structuredContent };
}
export function failure(error: unknown): ContentToolResult {
  const known = error instanceof ToolFailure;
  const structuredContent = {
    error: {
      code: known ? error.code : "content_operation_failed",
      message: known ? error.message : "内容操作未完成。请先读取原记录确认状态；新增操作重试时请保留原幂等键。",
      ...(known && error.status ? { status: error.status } : {}),
      ...(known && error.data ? error.data : {}),
    },
  };
  return {
    content: [{ type: "text", text: JSON.stringify(structuredContent) }],
    structuredContent,
    isError: true,
  };
}

/** Return only content fields. Internal ownership, credentials and API debug data never leave this module. */

export function page(items: JsonObject[], args: JsonObject, key: string): JsonObject {
  const limit = typeof args.limit === "number" ? args.limit : 20;
  const offset = typeof args.offset === "number" ? args.offset : 0;
  const selected = items.slice(offset, offset + limit);
  // Unicode-heavy titles/tags must still fit the byte bound. Preserve total
  // and nextOffset so callers can retrieve any rows excluded by the cap.
  while (selected.length && size(selected) > MAX_RESULT_BYTES - 3000) selected.pop();
  return {
    [key]: selected,
    total: items.length,
    limit,
    offset,
    truncated: offset + selected.length < items.length,
    nextOffset: offset + selected.length < items.length ? offset + selected.length : null,
  };
}
