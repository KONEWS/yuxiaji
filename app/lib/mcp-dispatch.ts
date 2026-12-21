import * as devices from "../api/agent/devices/route";
import * as gallery from "../api/agent/gallery/route";
import * as media from "../api/agent/media/route";
import * as storage from "../api/agent/storage/route";
import * as tags from "../api/agent/tags/route";
import { createChatGPTContentRequest } from "./agent-auth";
import { type ContentToolContext, type ContentToolInvoker } from "./mcp-content-tools";
import { uploadMusicCover } from "./mcp-music-cover";

export type ContentEndpoint = (request: Request) => Promise<Response>;

// Deliberately enumerate each allowed method. New exports from an Agent route
// must not become callable by a connector until they are reviewed here.
const routes = new Map<string, ContentEndpoint>([
  ["GET /api/agent/media", media.GET],
  ["POST /api/agent/media", media.POST],
  ["PATCH /api/agent/media", media.PATCH],
  ["DELETE /api/agent/media", media.DELETE],
  ["GET /api/agent/devices", devices.GET],
  ["POST /api/agent/devices", devices.POST],
  ["PATCH /api/agent/devices", devices.PATCH],
  ["DELETE /api/agent/devices", devices.DELETE],
  ["GET /api/agent/storage", storage.GET],
  ["POST /api/agent/storage", storage.POST],
  ["PATCH /api/agent/storage", storage.PATCH],
  ["DELETE /api/agent/storage", storage.DELETE],
  ["GET /api/agent/tags", tags.GET],
  ["POST /api/agent/gallery", gallery.POST],
]);

export function contentInvoker(
  context: ContentToolContext, origin: string, cover: ContentEndpoint = uploadMusicCover,
): ContentToolInvoker {
  return async (path, method, body, query) => {
    const handler = method === "POST" && path === "/internal/content/music-cover"
      ? cover : routes.get(method + " " + path);
    if (!handler) throw new Error("内容接口未开放");
    const scope = method === "DELETE" ? "content:delete" : method === "GET" ? "content:read" : "content:write";
    if (!context.scopes.includes(scope)) return Response.json({ error: "授权范围不足" }, { status: 403 });

    const target = new URL(path, origin);
    target.search = new URLSearchParams(query).toString();
    const headers = new Headers();
    if (typeof body?.idempotencyKey === "string") headers.set("idempotency-key", body.idempotencyKey);
    const payload = method === "GET" || method === "DELETE" ? undefined : JSON.stringify(body);
    if (payload) headers.set("content-type", "application/json");
    return handler(createChatGPTContentRequest(context.userKey, target, { method, headers, body: payload }));
  };
}
