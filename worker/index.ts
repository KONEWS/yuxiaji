/** Cloudflare Worker entry point for Yuexiaji. */
import { handleImageOptimization, DEFAULT_DEVICE_SIZES, DEFAULT_IMAGE_SIZES } from "vinext/server/image-optimization";
import handler from "vinext/server/app-router-entry";
import { getDb } from "../db";
import { libraryVersions } from "../db/schema";
import { getCurrentUser } from "../app/lib/current-user";
import { reserveAuthAttempt, throttled, csrfFailure, getAdminSession, libraryCacheScope } from "../app/lib/admin-auth";
import { handleMcpOAuth } from "../app/lib/mcp-oauth";
import { handleMcpRequest } from "../app/lib/mcp-server";
import { handleOpenListBackup, type OpenListBackupEnv } from "../app/lib/openlist-backup";
import { expireReceipts } from "../app/lib/deletion-snapshot";
import { runScheduledBackup } from "../app/lib/backup-archive";

interface Env extends OpenListBackupEnv {
  ASSETS: Fetcher;
  TMDB_API_KEY?: string;
  BANGUMI_TOKEN_ENCRYPTION_KEY?: string;
  YUEXIAJI_CREDENTIALS_ENCRYPTION_KEY?: string;
  ANIMESCHEDULE_TOKEN?: string;
  IMAGES: {
    input(stream: ReadableStream): {
      transform(options: Record<string, unknown>): {
        output(options: { format: string; quality: number }): Promise<{ response(): Response }>;
      };
    };
  };
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

// Image security config. SVG sources with .svg extension auto-skip the
// optimization endpoint on the client side (served directly, no proxy).
// To route SVGs through the optimizer (with security headers), set
// dangerouslyAllowSVG: true in next.config.js and uncomment below:
// const imageConfig: ImageConfig = { dangerouslyAllowSVG: true };

/**
 * Baseline security headers for every response leaving this Worker,
 * including redirects, API errors and MCP discovery. A response that already
 * sets Content-Security-Policy (such as the MCP consent page) keeps its own,
 * stricter policy; otherwise only framing/base/form restrictions are added so
 * the app's existing inline styles and external cover images keep working.
 */
const MCP_OWNED_PATHS = (pathname: string) =>
  pathname === "/mcp"
  || pathname.startsWith("/.well-known/oauth")
  || pathname.startsWith("/api/mcp/oauth/")
  || pathname === "/connect/chatgpt"
  || pathname.startsWith("/connect/chatgpt/");

function withSecurityHeaders(response: Response, request: Request) {
  // The MCP/OAuth branches manage their own response headers (no-store,
  // no-referrer, and a strict CSP on their HTML pages). Rebuilding those
  // responses here also stalls the local Worker proxy after an early MCP
  // rejection, so return them untouched.
  if (MCP_OWNED_PATHS(new URL(request.url).pathname)) return response;
  const headers = new Headers(response.headers);
  if (!headers.has("strict-transport-security")) headers.set("strict-transport-security", "max-age=31536000; includeSubDomains");
  if (!headers.has("x-content-type-options")) headers.set("x-content-type-options", "nosniff");
  if (!headers.has("x-frame-options")) headers.set("x-frame-options", "DENY");
  if (!headers.has("referrer-policy")) headers.set("referrer-policy", "same-origin");
  if (!headers.has("permissions-policy")) headers.set("permissions-policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()");
  if (!headers.has("content-security-policy")) headers.set("content-security-policy", "frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

// The route enforces file sizes separately. Leave room for form fields and
// multipart boundaries, matching the framework limit in next.config.ts.
const galleryBodyLimit = 21 * 1024 * 1024;

async function galleryBodyTooLarge(request: Request) {
  const length = request.headers.get("content-length");
  if (length !== null && /^\d+$/.test(length)) return Number(length) > galleryBodyLimit;
  if (!request.body) return false;

  // Chunked requests have no declared length. Count a bounded copy before
  // dispatch so the multipart parser can still read the original stream.
  const reader = request.clone().body!.getReader();
  let bytes = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return false;
      bytes += chunk.value.byteLength;
      if (bytes > galleryBodyLimit) {
        await Promise.allSettled([reader.cancel(), request.body.cancel()]);
        return true;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

async function handleRequest(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if ((request.method === "GET" || request.method === "HEAD") && /^\/settings\/(security|bangumi)\/?$/.test(url.pathname)) {
      url.pathname = "/";
      url.searchParams.set("security", "1");
      return Response.redirect(url, 302);
    }

    // The content connector owns its OAuth checks. Browser sessions and Agent
    // tokens do not authorize MCP calls; all other routes keep their guards.
    if (url.pathname === "/mcp") return handleMcpRequest(request, { waitUntil: task => ctx.waitUntil(task) });
    if (url.pathname === "/api/backup/openlist") return handleOpenListBackup(request, env);
    const oauthResponse = await handleMcpOAuth(request);
    if (oauthResponse) return oauthResponse;

    // Agent endpoints deliberately remain Bearer-token-only. They must never
    // fall through to the administrator's browser session.
    const isAgentEndpoint = url.pathname === "/api/agent" || url.pathname.startsWith("/api/agent/");
    if (request.method === "POST" && /^\/api\/agent\/gallery\/upload\/?$/.test(url.pathname)
      && /^multipart\/form-data(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")
      && await galleryBodyTooLarge(request)) {
      return Response.json({ error: "画廊上传请求不能超过 21 MiB", code: "upload_too_large" }, {
        status: 413, headers: { "cache-control": "no-store" },
      });
    }
    const isAuthEndpoint = url.pathname === "/api/auth" || url.pathname.startsWith("/api/auth/");
    const isStatic = url.pathname.startsWith("/_next/") || url.pathname.startsWith("/assets/") || [
      "/favicon.ico",
      "/favicon.svg",
      "/favicon.png",
      "/favicon-32.png",
      "/favicon-192.png",
      "/apple-touch-icon.png",
      "/og.png",
      "/robots.txt",
    ].includes(url.pathname);
    let pageScope: string | undefined;
    const isLoginPage = url.pathname === "/login" || url.pathname.startsWith("/login/");
    if (!isAgentEndpoint && !isAuthEndpoint && !isStatic && !isLoginPage) {
      if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) {
        const csrf = csrfFailure(request);
        if (csrf) return csrf;
      }
      try {
        const current = await getAdminSession(request);
        if (!current) {
          if (url.pathname.startsWith("/api/")) return Response.json({ error: "需要管理员登录" }, { status: 401, headers: { "cache-control": "no-store" } });
          return Response.redirect(new URL(`/login?next=${encodeURIComponent(url.pathname + url.search)}`, request.url), 302);
        }
        if (current.account.mustChangePassword === true && !(url.pathname === "/" && url.searchParams.get("security") === "1") && !url.pathname.startsWith("/api/auth/")) {
          if (url.pathname.startsWith("/api/")) return Response.json({ error: "请先修改临时密码", code: "PASSWORD_CHANGE_REQUIRED" }, { status: 403 });
          return Response.redirect(new URL("/?security=1&force=1", request.url), 302);
        }
        if (request.method === "GET" && !current.account.mustChangePassword &&
            (url.pathname === "/" || url.pathname === "/api/library-versions")) {
          const scope = await libraryCacheScope(getCurrentUser(), current.session.sessionTokenHash);
          if (url.pathname === "/api/library-versions") {
            const [row] = await getDb().select().from(libraryVersions).limit(1);
            if (!row) throw new Error("Missing library versions");
            // Even with no D1 edits, the computed next broadcast changes over time.
            const airing = row.airing + "-" + Math.floor(Date.now() / 900_000);
            // The old media snapshot clipped historical tags. Invalidate that
            // section without evicting unrelated image or device caches.
            return Response.json({ scope, media: "v2:" + row.media, devices: row.devices, preferences: row.preferences, airing },
              { headers: { "cache-control": "private, no-store" } });
          }
          pageScope = scope;
        }
      } catch {
        if (url.pathname.startsWith("/api/")) return Response.json({ error: "认证服务不可用" }, { status: 503, headers: { "cache-control": "no-store" } });
        return Response.redirect(new URL("/login?error=unavailable", request.url), 302);
      }
    } else if (isLoginPage && request.method === "GET") {
      try {
        const current = await getAdminSession(request);
        if (current) return Response.redirect(new URL(current.account.mustChangePassword ? "/?security=1&force=1" : "/", request.url), 302);
      } catch {
        // The login page remains available so a missing migration can be diagnosed.
      }
    }

    if (url.pathname === "/_vinext/image") {
      const allowedWidths = [...DEFAULT_DEVICE_SIZES, ...DEFAULT_IMAGE_SIZES];
      return handleImageOptimization(request, {
        fetchAsset: (path) => env.ASSETS.fetch(new Request(new URL(path, request.url))),
        transformImage: async (body, { width, format, quality }) => {
          const result = await env.IMAGES.input(body).transform(width > 0 ? { width } : {}).output({ format, quality });
          return result.response();
        },
      }, allowedWidths);
    }

    // Some browsers still probe the conventional ICO path even when the
    // document declares PNG/SVG icons. Serve the existing 32px PNG instead of
    // letting the auth guard turn the probe into a login-page redirect.
    if (url.pathname === "/favicon.ico") {
      return env.ASSETS.fetch(new Request(new URL("/favicon-32.png", request.url), { method: request.method, headers: request.headers }));
    }

    const page = await handler.fetch(request, env, ctx);
    if (isAgentEndpoint && page.status === 401 && request.headers.has("cf-connecting-ip")) {
      const allowed = await reserveAuthAttempt(request, "agent", request.headers.get("cf-connecting-ip")!).catch(() => true);
      if (!allowed) return throttled();
    }
    if (!pageScope) return page;
    // A full navigation has already been authenticated. Let IndexedDB
    // paint immediately while the compact version request is in flight.
    const headers = new Headers(page.headers);
    headers.set("cache-control", "private, no-store");
    headers.append("server-timing", 'library;desc="' + pageScope + '"');
    return new Response(page.body, { status: page.status, statusText: page.statusText, headers });
}

const worker = {
  async scheduled(_event: unknown, env: Env): Promise<void> {
    // A broken backup must not extend the retention of private snapshots.
    // Wait for both tasks before failing the invocation. Backup details stay
    // in the private backup status, never log database errors or asset URLs.
    const [backup, receipts] = await Promise.allSettled([runScheduledBackup(env), expireReceipts(env.DB)]);
    const failures = [];
    if (backup.status === "rejected") failures.push("自动备份");
    if (receipts.status === "rejected") failures.push("过期回执清理");
    if (failures.length) throw new Error(failures.join("、") + "失败");
  },
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return withSecurityHeaders(await handleRequest(request, env, ctx), request);
  },
};

export default worker;
