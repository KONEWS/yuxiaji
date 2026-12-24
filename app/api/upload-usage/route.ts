import { guardBrowserApi } from "../../lib/admin-auth";
import { getCurrentUser } from "../../lib/current-user";
import { readUploadUsage } from "../../lib/upload-usage";

export async function GET(request: Request) {
  const guard = await guardBrowserApi(request);
  if (guard) return guard;
  const headers = { "cache-control": "private, no-store" };
  try {
    return Response.json(await readUploadUsage(getCurrentUser()), { headers });
  } catch {
    return Response.json({ error: "暂时无法读取上传统计" }, { status: 503, headers });
  }
}
