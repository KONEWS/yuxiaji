import assert from "node:assert/strict";
import { verifyOAuthSchema } from "./verify-production-schema.mjs";

await verifyOAuthSchema();

// Post-deployment protocol checks do not grant OAuth access or read owner data.
const base = new URL(process.env.YUEXIAJI_BASE_URL || "https://yuexia.luo66ccff.cc.cd").origin;

async function verify(path, init, check) {
  let failure;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const response = await fetch(base + path, {
        redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(15000),
        ...init,
      });
      await check(response);
      return;
    } catch (error) { failure = error; }
    if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  throw failure;
}

await verify("/api/agent/gallery/upload", {}, async (response) => {
  assert.equal(response.status, 405);
  assert.equal(response.headers.get("allow"), "POST");
  assert.match(response.headers.get("cache-control") ?? "", /no-store/);
  assert.deepEqual((await response.json()).uploadModes, ["prepared-v1"]);
});
await verify("/connect/chatgpt/manage", { headers: { accept: "application/json" } }, async response => {
  assert.equal(response.status, 401);
  assert.ok((await response.json()).error);
});
console.log("Verified gallery prepared-v1 and the anonymous MCP management JSON boundary");
await verify("/.well-known/oauth-protected-resource/mcp", {}, async (response) => {
  assert.equal(response.status, 200, "Production MCP protected-resource metadata is public");
  const data = await response.json();
  assert.equal(data.resource, base + "/mcp");
  assert.deepEqual(data.authorization_servers, [base]);
  assert.deepEqual(data.scopes_supported, ["content:read", "content:write", "content:delete", "offline_access"]);
});
await verify("/.well-known/oauth-authorization-server", {}, async (response) => {
  assert.equal(response.status, 200, "Production OAuth discovery succeeds");
  const data = await response.json();
  assert.equal(data.issuer, base);
  assert.equal(data.authorization_endpoint, base + "/connect/chatgpt");
  assert.equal(data.token_endpoint, base + "/api/mcp/oauth/token");
  assert.equal(data.registration_endpoint, base + "/api/mcp/oauth/register");
  assert.deepEqual(data.code_challenge_methods_supported, ["S256"]);
  assert.deepEqual(data.scopes_supported, ["content:read", "content:write", "content:delete", "offline_access"]);
  assert.equal(data.authorization_response_iss_parameter_supported, true);
});
await verify("/mcp", {
  method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
}, async (response) => {
  assert.equal(response.status, 401, "Anonymous requests cannot read MCP tools/content");
  assert.ok(response.headers.get("www-authenticate")?.includes(base + "/.well-known/oauth-protected-resource/mcp"));
});
const museCallback = "https://agent.meta.ai/api/hatch/oauth/callback";
await verify("/api/mcp/oauth/register", {
  method: "POST", headers: { "content-type": "application/json" },
  // The callback is checked first. This unsupported method stops before a client is created.
  body: JSON.stringify({ redirect_uris: [museCallback], token_endpoint_auth_method: "client_secret_basic" }),
}, async (response) => {
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "invalid_client_metadata", "Production accepts the exact Muse callback");
});
for (const origin of ["https://muse.ai", new URL(museCallback).origin]) {
  await verify("/mcp", { headers: { origin } }, async (response) => {
    assert.equal(response.status, 401, "Muse browser origins must authenticate before using MCP");
    assert.equal(response.headers.get("access-control-allow-origin"), origin);
    assert.equal(response.headers.get("access-control-expose-headers"), "WWW-Authenticate");
  });
}
await verify("/connect/chatgpt/manage", {}, async (response) => {
  assert.equal(response.status, 302, "OAuth connection management requires the administrator login");
  const location = new URL(response.headers.get("location"), base);
  assert.equal(location.origin, base);
  assert.equal(location.pathname, "/login");
  assert.equal(location.searchParams.get("next"), "/connect/chatgpt/manage");
});
console.log("Verified live MCP/OAuth discovery, Muse callback and browser challenge, anonymous denial and management login boundary");

await verify("/api/library-versions", {}, async response => {
  assert.equal(response.status, 401);
  assert.match(response.headers.get("cache-control") || "", /no-store/);
});
