import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { request as httpRequest } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getPlatformProxy, unstable_dev, unstable_splitSqlQuery } from "wrangler";

let worker;
let localState;

function isTransientFetchError(error) {
  // Only the request itself failing is retried: a timeout abort, a reset
  // connection, or another undici socket error. Assertion failures happen
  // after fetch returns a response, so they never reach this check.
  if (!error || typeof error !== "object") return false;
  if (error.name === "AbortError" || error.name === "TimeoutError") return true;
  const code = typeof error.code === "string" ? error.code : "";
  if (code === "ECONNRESET" || code === "EPIPE" || code.startsWith("UND_ERR_")) return true;
  const cause = error.cause;
  return Boolean(cause && typeof cause === "object" && typeof cause.code === "string"
    && (cause.code === "ECONNRESET" || cause.code === "EPIPE" || cause.code.startsWith("UND_ERR_")));
}

async function fetchLocal(path, init = {}) {
  // Use the real HTTP origin. unstable_dev.fetch rewrites it to a placeholder
  // and can stall on a redirect after a POST is rejected before reading its body.
  const url = new URL(path, `http://${worker.address}:${worker.port}`);
  // Do not reuse a connection after an early authorization rejection, whose
  // request body may not have been consumed by the local Worker proxy.
  // The local Worker proxy occasionally stalls a request (observed in CI as a
  // 15s abort with an empty error, and locally as ECONNRESET on the 21 MiB
  // probe), so retry once on a transient fetch failure. Each attempt gets a
  // fresh 15s timeout; assertion failures are untouched because they happen
  // after fetch returns.
  let lastError;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return await fetch(url, { signal: AbortSignal.timeout(15000), ...init,
        headers: { ...init.headers, connection: "close" },
      });
    } catch (error) {
      if (!isTransientFetchError(error)) throw error;
      lastError = error;
    }
  }
  throw lastError;
}

async function uploadRequest(form) {
  // Serialize explicitly so the Worker receives the exact multipart boundary.
  const request = new Request("http://localhost/api/agent/gallery/upload", { method: "POST", body: form });
  const body = Buffer.from(await request.arrayBuffer());
  // Chunked transfer makes the Worker enforce the limit on bytes received. A
  // known oversized Content-Length lets it reply while the proxy is still writing.
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest({
      hostname: worker.address, port: worker.port, path: "/api/agent/gallery/upload",
      method: "POST", headers: { "content-type": request.headers.get("content-type"), "transfer-encoding": "chunked", connection: "close" },
    }, (incoming) => {
      const chunks = [];
      incoming.on("data", (chunk) => chunks.push(chunk));
      incoming.on("error", reject);
      incoming.on("end", () => resolve(new Response(Buffer.concat(chunks), { status: incoming.statusCode, headers: incoming.headers })));
    });
    outgoing.setTimeout(15000, () => outgoing.destroy(new Error("Upload probe timed out")));
    outgoing.on("error", reject);
    outgoing.end(body);
  });
}

before(async () => {
  // Agent authentication reserves an attempt even for anonymous requests.
  // Seed both the failure log and temporary slots in the server's isolated D1.
  localState = mkdtempSync(join(tmpdir(), "yuexiaji-http-"));
  const proxy = await getPlatformProxy({
    configPath: "wrangler.jsonc", remoteBindings: false, persist: { path: join(localState, "v3") },
  });
  try {
    const statements = ["0014_admin_auth", "0038_agent_request_slots"].flatMap(name =>
      unstable_splitSqlQuery(readFileSync("drizzle/" + name + ".sql", "utf8")));
    await proxy.env.DB.batch(statements.map(query => proxy.env.DB.prepare(query)));
  } finally { await proxy.dispose(); }
  worker = await unstable_dev("dist/server/index.js", {
    config: "wrangler.jsonc",
    envFiles: ["tests/fixtures/.env.test"],
    local: true,
    persistTo: localState,
    logLevel: "error",
    experimental: {
      disableExperimentalWarning: true,
      disableDevRegistry: true,
      showInteractiveDevSession: false,
      testMode: true,
      watch: false,
    },
  });
});

after(async () => {
  await worker?.stop();
  if (localState) rmSync(localState, { recursive: true, force: true, maxRetries: 3 });
});

test("renders the login page in the Cloudflare Worker runtime", async () => {
  const response = await fetchLocal("/login", {
    headers: { accept: "text/html" },
  });
  const html = await response.text();

  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);
  assert.match(html, /<html lang="zh-CN">/i);
  assert.match(html, /<title>月下集<\/title>/i);
  const style = html.match(/href="(\/(?:assets|_next\/static)\/[^"]+\.css)"/i);
  assert.ok(style, "login HTML links to a built stylesheet");
  const css = await fetchLocal(style[1]);
  assert.equal(css.status, 200);
  assert.match(css.headers.get("content-type") ?? "", /^text\/css\b/i);
  assert.match(await css.text(), /\.auth-card\b/);
});

test("gallery upload advertises prepared-v1 without accepting GET writes or anonymous POSTs", async () => {
  const capabilities = await fetchLocal("/api/agent/gallery/upload");
  assert.equal(capabilities.status, 405);
  assert.deepEqual((await capabilities.json()).uploadModes, ["prepared-v1"]);
  const form = new FormData();
  form.set("uploadMode", "prepared-v1");
  assert.equal((await uploadRequest(form)).status, 401);
});

test("responses carry baseline security headers", async () => {
  const response = await fetchLocal("/login", { headers: { accept: "text/html" } });
  await response.text();
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("x-frame-options"), "DENY");
  assert.match(response.headers.get("strict-transport-security") ?? "", /max-age=31536000/);
  assert.equal(response.headers.get("referrer-policy"), "same-origin");
  assert.match(response.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
  const api = await fetchLocal("/api/media");
  await api.text();
  assert.equal(api.status, 401);
  assert.equal(api.headers.get("x-content-type-options"), "nosniff");
  assert.equal(api.headers.get("x-frame-options"), "DENY");
});

test("legacy settings bookmarks open the security modal and preserve callback parameters", async () => {
  for (const path of ["/settings/security", "/settings/bangumi/"]) {
    const response = await fetchLocal(path + "?baidu=cancelled", { redirect: "manual" });
    assert.equal(response.status, 302);
    const target = new URL(response.headers.get("location"));
    assert.equal(target.pathname, "/");
    assert.equal(target.searchParams.get("security"), "1");
    assert.equal(target.searchParams.get("baidu"), "cancelled");
  }
});

test("redirects an unauthenticated home request to login", async () => {
  const response = await fetchLocal("/", {
    headers: { accept: "text/html" },
    redirect: "manual",
  });
  const location = response.headers.get("location");

  assert.equal(response.status, 302);
  assert.ok(location);
  assert.equal(new URL(location).pathname, "/login");
});

test("the compiled production Worker serves MCP discovery before the browser guard", async () => {
  const response = await fetchLocal("/.well-known/oauth-protected-resource/mcp");
  assert.equal(response.status, 200);
  const metadata = await response.json();
  assert.equal(new URL(metadata.resource).pathname, "/mcp");
  assert.deepEqual(metadata.scopes_supported, ["content:read", "content:write", "content:delete", "offline_access"]);

  const authorization = await fetchLocal("/.well-known/oauth-authorization-server");
  assert.equal(authorization.status, 200);
  const issuer = await authorization.json();
  assert.deepEqual(metadata.authorization_servers, [issuer.issuer]);
  assert.equal(new URL(issuer.authorization_endpoint).pathname, "/connect/chatgpt");
});

test("compiled MCP rejects unauthorized POSTs without stalling the next management request", async () => {
  const origin = "http://" + worker.address + ":" + worker.port;
  // No retry and no forced Connection: close. Include the redirect body and
  // JSON challenge in the same deadline, not just the time to response headers.
  for (let id = 0; id < 3; id++) {
    const signal = AbortSignal.timeout(4000);
    const response = await fetch(origin + "/mcp", {
      method: "POST", headers: { "content-type": "application/json" }, signal,
      body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/list" }),
    });
    assert.equal(response.status, 401);
    assert.ok(response.headers.get("www-authenticate")?.includes("oauth-protected-resource/mcp"));
    assert.match(response.headers.get("content-type") ?? "", /^application\/json\b/i);
    assert.equal((await response.json()).error, "invalid_token");
    const management = await fetch(origin + "/connect/chatgpt/manage", { redirect: "manual", signal });
    assert.equal(management.status, 302);
    const login = new URL(management.headers.get("location"));
    assert.equal(login.origin, origin);
    assert.equal(login.pathname, "/login");
    assert.equal(login.searchParams.get("next"), "/connect/chatgpt/manage");
    await management.arrayBuffer();
    const api = await fetch(origin + "/connect/chatgpt/manage", {
      redirect: "manual", headers: { accept: "application/json" }, signal,
    });
    assert.equal(api.status, 401);
    assert.ok((await api.json()).error);
  }
});

for (const size of [1200000, 20 * 1024 * 1024]) {
  test(`multipart API uploads of ${size} bytes plus form fields reach Agent authentication`, async () => {
    const form = new FormData();
    form.set("image", new Blob([new Uint8Array(size)], { type: "image/png" }), "large.png");
    form.set("idempotencyKey", "upload-size-auth-probe");
    const response = await uploadRequest(form);

    assert.equal(response.status, 401);
    assert.match(response.headers.get("content-type") ?? "", /^application\/json\b/i);
    assert.ok((await response.json()).error);
  });
}

test("chunked multipart requests above the 21 MiB limit are rejected by the Worker", async () => {
  const form = new FormData();
  form.set("image", new Blob([new Uint8Array(21 * 1024 * 1024 + 1)], { type: "image/png" }), "oversized.png");
  const response = await uploadRequest(form);

  assert.equal(response.status, 413);
  assert.equal((await response.json()).code, "upload_too_large");
});
