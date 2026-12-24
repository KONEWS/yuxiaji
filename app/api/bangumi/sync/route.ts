import { guardBrowserApi } from "../../../lib/admin-auth";
import { MEDIA_TYPES, syncBangumiLibrary } from "../../../lib/bangumi-sync";

export async function GET() {
  return Response.json({
    provider: "bangumi",
    oauth: false,
    supportsPublicApi: true,
    supportsUserToken: true,
    userTokenHeader: "x-bangumi-user-token",
    mediaTypes: MEDIA_TYPES,
  }, { headers: { "cache-control": "public, max-age=300" } });
}

export async function POST(request: Request) {
  const denied = await guardBrowserApi(request);
  if (denied) return denied;
  return syncBangumiLibrary(request);
}
