import { createChatGPTContentRequest } from "./agent-auth";
import { type ContentToolContext, type ContentToolInvoker } from "./mcp-content-tools";
import { uploadMusicCover } from "./mcp-music-cover";

export type ContentEndpoint = (request: Request) => Promise<Response>;

function endpoints<Method extends "GET" | "POST" | "PATCH" | "DELETE">(
  resource: string, methods: Method[], load: () => Promise<Record<Method, ContentEndpoint>>,
): [string, ContentEndpoint][] {
  return methods.map(method => [
    method + " /api/agent/" + resource,
    async request => (await load())[method](request),
  ]);
}

// Deliberately enumerate each allowed method. New exports from an Agent route
// must not become callable by a connector until they are reviewed here.
const routes = new Map<string, ContentEndpoint>([
  ...endpoints("media", ["GET", "POST", "PATCH", "DELETE"], () => import("../api/agent/media/route")),
  ...endpoints("devices", ["GET", "POST", "PATCH", "DELETE"], () => import("../api/agent/devices/route")),
  ...endpoints("storage", ["GET", "POST", "PATCH", "DELETE"], () => import("../api/agent/storage/route")),
  ...endpoints("tags", ["GET"], () => import("../api/agent/tags/route")),
  ...endpoints("gallery", ["POST"], () => import("../api/agent/gallery/route")),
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
