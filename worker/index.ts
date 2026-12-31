/** Cloudflare Worker entry point for Yuexiaji. */
import { handleImageOptimization, DEFAULT_DEVICE_SIZES, DEFAULT_IMAGE_SIZES } from "vinext/server/image-optimization";
import handler from "vinext/server/app-router-entry";
import { getDb } from "../db";
import { libraryVersions } from "../db/schema";
import { getCurrentUser } from "../app/lib/current-user";
import { throttled, csrfFailure, getAdminSession, libraryCacheScope } from "../app/lib/admin-auth";
import { reserveAgentRequest } from "../app/lib/agent-request-slots";
import { handleMcpOAuth } from "../app/lib/mcp-oauth";
import { handleMcpRequest } from "../app/lib/mcp-server";
import { handleOpenListBackup, type OpenListBackupEnv } from "../app/lib/openlist-backup";
import { expireReceipts } from "../app/lib/deletion-snapshot";
import { runScheduledBackup } from "../app/lib/backup-archive";
import { migrateTotp } from "../app/lib/totp-migration";
import { galleryBodyTooLarge } from "./gallery-request";
import { withSecurityHeaders } from "./response-headers";

interface Env extends OpenListBackupEnv {
  ASSETS: Fetcher;
  TMDB_API_KEY?: string;
  BANGUMI_TOKEN_ENCRYPTION_KEY?: string;
  YUEXIAJI_CREDENTIALS_ENCRYPTION_KEY?: string;
  YUEXIAJI_TOTP_KEYS?: string;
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
            const { media, devices, preferences, airing: schedule } = libraryVersions;
            const [row] = await getDb().select({ media, devices, preferences, airing: schedule }).from(libraryVersions).limit(1);
            if (!row) throw new Error("Missing library versions");
            // Even with no D1 edits, the computed next broadcast changes over time.
            const airing = row.airing + "-" + Math.floor(Date.now() / 900_000);
            // Old media snapshots clipped tags and old preferences predate cloud
            // aliases. Leave unrelated image and device caches in place.
            return Response.json({ scope, media: "v2:" + row.media, devices: row.devices, preferences: "v2:" + row.preferences, airing },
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

    if (isAgentEndpoint) {
      // Reserve atomically before the router can authenticate or write. Only
      // failed authentication consumes the slot after the request finishes.
      const finish = await reserveAgentRequest(env.DB, request)
        .catch(() => undefined);
      if (finish === undefined) return Response.json({ error: "认证服务不可用" }, {
        status: 503, headers: { "cache-control": "no-store" },
      });
      if (!finish) return throttled();
      let response: Response | undefined;
      try {
        response = await handler.fetch(request, env, ctx);
        return response;
      } finally {
        // A failed cleanup may temporarily cost a slot. Never turn a completed
        // write into a retryable error or clear a concurrent failed attempt.
        await finish(response?.status === 401).catch(() => {});
      }
    }
    const page = await handler.fetch(request, env, ctx);
    if (!pageScope) return page;
    // A full navigation has already been authenticated. Let IndexedDB
    // paint immediately while the compact version request is in flight.
    const headers = new Headers(page.headers);
    headers.set("cache-control", "private, no-store");
    // Only authenticated HTML uses this session-bound, no-store read. A
    // preload overlaps hydration without opening any collection endpoints.
    if (page.ok && page.headers.get("content-type")?.includes("text/html")) {
      headers.append("link", "</api/library-versions>; rel=preload; as=fetch; crossorigin=anonymous");
    }
    headers.append("server-timing", 'library;desc="' + pageScope + '"');
    return new Response(page.body, { status: page.status, statusText: page.statusText, headers });
}

const worker = {
  async scheduled(_event: unknown, env: Env): Promise<void> {
    // Independent tasks finish even when another fails. Log no database errors,
    // credential material or asset URLs.
    const [backup, receipts, totp] = await Promise.allSettled([
      runScheduledBackup(env), expireReceipts(env.DB), migrateTotp(env.DB, env.YUEXIAJI_TOTP_KEYS),
    ]);
    const failures = [];
    if (backup.status === "rejected") failures.push("自动备份");
    if (receipts.status === "rejected") failures.push("过期回执清理");
    if (totp.status === "rejected") failures.push("两步验证密钥检查");
    if (failures.length) throw new Error(failures.join("、") + "失败");
  },
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return withSecurityHeaders(await handleRequest(request, env, ctx), request);
  },
};

export default worker;
