const MCP_OWNED_PATHS = (pathname: string) =>
  pathname === "/mcp" ||
  pathname.startsWith("/.well-known/oauth") ||
  pathname.startsWith("/api/mcp/oauth/") ||
  pathname === "/connect/chatgpt" ||
  pathname.startsWith("/connect/chatgpt/");

/** MCP and OAuth own their response policies. Apply defaults to the remaining routes. */
export function withSecurityHeaders(response: Response, request: Request) {
  // The MCP/OAuth branches manage their own response headers (no-store,
  // no-referrer, and a strict CSP on their HTML pages). Rebuilding those
  // responses here also stalls the local Worker proxy after an early MCP
  // rejection, so return them untouched.
  if (MCP_OWNED_PATHS(new URL(request.url).pathname)) return response;
  const headers = new Headers(response.headers);
  if (!headers.has("strict-transport-security"))
    headers.set("strict-transport-security", "max-age=31536000; includeSubDomains");
  if (!headers.has("x-content-type-options")) headers.set("x-content-type-options", "nosniff");
  if (!headers.has("x-frame-options")) headers.set("x-frame-options", "DENY");
  if (!headers.has("referrer-policy")) headers.set("referrer-policy", "same-origin");
  if (!headers.has("permissions-policy"))
    headers.set("permissions-policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()");
  if (!headers.has("content-security-policy"))
    headers.set("content-security-policy", "frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
