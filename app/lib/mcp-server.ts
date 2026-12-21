import { env } from "cloudflare:workers";
import { contentInvoker, type ContentEndpoint } from "./mcp-dispatch";
import { authenticateMcpRequest } from "./mcp-oauth";
import { protocolVersions, rpcFailure, runRpc } from "./mcp-rpc";

const limit = 128 * 1024;
const browserClients = new Set(["https://chatgpt.com", "https://chat.openai.com", "https://claude.ai"]);
type Options = {
  musicCoverUploader?: ContentEndpoint;
  waitUntil?: (task: Promise<void>) => void;
};

function acceptsOrigin(origin: string, server: string) {
  if (origin === server || browserClients.has(origin)) return true;
  const { MCP_ALLOWED_BROWSER_ORIGINS: configured } = env as typeof env & { MCP_ALLOWED_BROWSER_ORIGINS?: string };
  if (!configured?.split(/\s+/).includes(origin)) return false;
  const url = URL.parse(origin);
  return url?.protocol === "https:" && url.origin === origin;
}

// Bound actual bytes independently of Content-Length. On early rejection, drain
// only a known small request in the background so it cannot delay the challenge.
async function readBody(request: Request, discard = false) {
  const length = Number(request.headers.get("content-length") ?? -1);
  const reader = request.body?.getReader();
  if (!reader) return "";
  let received = 0;
  let text = "";
  const decoder = new TextDecoder("utf-8", { fatal: true });
  try {
    if (length > limit || (discard && length < 0)) {
      await reader.cancel();
      return null;
    }
    for (;;) {
      const part = await reader.read();
      if (part.done) return text + decoder.decode();
      received += part.value.byteLength;
      if (received > limit) {
        await reader.cancel();
        return null;
      }
      if (!discard) text += decoder.decode(part.value, { stream: true });
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

async function route(request: Request, origin: string, options: Options) {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: {
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, MCP-Protocol-Version, MCP-Session-Id",
      "Access-Control-Max-Age": "600",
    } });
  }
  const context = await authenticateMcpRequest(request);
  if (context instanceof Response) return context;
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST, OPTIONS" } });
  const version = request.headers.get("mcp-protocol-version");
  if (version !== null && !protocolVersions.includes(version)) return rpcFailure(null, -32600, "Unsupported protocol version", 400);
  const mime = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (mime !== "application/json") return rpcFailure(null, -32600, "Expected application/json", 415);

  let message: unknown;
  try {
    const text = await readBody(request);
    if (text === null) return rpcFailure(null, -32600, "Request too large", 413);
    message = JSON.parse(text);
  } catch {
    return rpcFailure(null, -32700, "Parse error", 400);
  }
  return runRpc(message, context, contentInvoker(context, origin, options.musicCoverUploader));
}

export async function handleMcpRequest(request: Request, options: Options = {}) {
  const origin = request.headers.get("origin");
  const server = new URL(request.url).origin;
  const allowed = origin === null || acceptsOrigin(origin, server);
  const result = allowed ? await route(request, server, options) : rpcFailure(null, -32600, "Origin not allowed", 403);
  if (request.body && !request.bodyUsed) {
    const drain = readBody(request, true).then(() => {}, () => {});
    if (options.waitUntil) options.waitUntil(drain);
    else await drain;
  }
  const headers = new Headers(result.headers);
  headers.set("Cache-Control", "no-store");
  headers.set("Vary", "Origin");
  headers.set("X-Content-Type-Options", "nosniff");
  if (origin && allowed) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Expose-Headers", "WWW-Authenticate");
  }
  return new Response(result.body, { status: result.status, headers });
}
