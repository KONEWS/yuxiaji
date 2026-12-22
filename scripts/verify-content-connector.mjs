import assert from "node:assert/strict";
import { remoteSchema, verifyOperationHistory } from "./operation-schema.mjs";

// Run after deployment using the same scoped Cloudflare credentials. This
// checks schema and public protocol boundaries without granting OAuth access
// or reading/writing the owner's collection.
const base = new URL(process.env.YUEXIAJI_BASE_URL || "https://yuexia.luo66ccff.cc.cd").origin;
const requiredColumns = {
  admin_account: ["last_totp_step"],
  agent_operations: ["deletion_snapshot", "redact_after"],
  library_versions: ["id", "media", "devices", "preferences", "airing"],
  user_state: ["background_transform_json"],
  user_devices: ["cover_offset_x", "cover_offset_y"],
  mcp_oauth_clients: ["client_id", "client_name", "redirect_uris_json", "created_at"],
  mcp_oauth_grants: ["id", "user_key", "client_id", "resource", "scopes_json", "created_at", "last_used_at", "revoked_at"],
  mcp_oauth_codes: ["code_hash", "grant_id", "client_id", "redirect_uri", "resource", "code_challenge", "scopes_json", "expires_at", "consumed_at"],
  mcp_oauth_tokens: ["token_hash", "grant_id", "client_id", "resource", "token_type", "scopes_json", "created_at", "expires_at", "used_at"],
};
await verifyOperationHistory();
const tables = Object.keys(requiredColumns);
const sql = tables.map(table => "PRAGMA table_info('" + table + "');").join(" ");
const results = await remoteSchema(sql + " PRAGMA index_info('user_subjects_user_updated_idx');");
assert.equal(results.length, tables.length + 1);
for (const [index, table] of tables.entries()) {
  const actual = new Set(results[index].map(row => row.name));
  for (const column of requiredColumns[table]) assert.ok(actual.has(column), table + "." + column + " missing in production");
}
assert.deepEqual(results.at(-1).map(row => row.name), ["user_key", "updated_at"]);
console.log("Verified production user_state.background_transform_json and user_subjects_user_updated_idx(user_key, updated_at)");
console.log("Verified production device cover offsets, all four OAuth tables and Agent operation recovery fields");

const [triggers] = await remoteSchema("SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'library_version_%';");
for (const table of ["user_subjects", "user_subject_images", "media_storage_links", "user_devices", "user_state", "anime_airing_schedule"]) {
  for (const op of ["insert", "update", "delete"]) {
    assert.ok(triggers.some(row => row.name === "library_version_" + table + "_" + op), table + " missing " + op + " cache trigger");
  }
}
console.log("Verified library_versions columns and all 18 cache triggers");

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
