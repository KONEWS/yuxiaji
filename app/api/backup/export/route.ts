import { getDb } from "../../../../db";
import { csrfFailure, requireAdminSession } from "../../../lib/admin-auth";
import { sensitiveCheck } from "../../../lib/sensitive-check";
import { buildCollectionBackup } from "../../../lib/collection-backup-store";
import { collectionBackupFileName } from "../../../lib/collection-backup";
import { getCurrentUser } from "../../../lib/current-user";

/**
 * 收藏导出（备份组件，独立路由）。
 * 验证管理员身份后，备份仅包含收藏三张表。
 */
export async function POST(request: Request) {
  const csrf = csrfFailure(request);
  if (csrf) return csrf;
  const session = await requireAdminSession(request);
  if (session instanceof Response) return session;
  const body = await request.json().catch(() => ({})) as Record<string, unknown>;
  const denied = await sensitiveCheck(request, session.account, body);
  if (denied) return denied;
  const key = getCurrentUser();
  try {
    const backup = await buildCollectionBackup(getDb(), key);
    return new Response(JSON.stringify(backup, null, 2), {
      headers: {
        "content-type": "application/json; charset=utf-8",
        "content-disposition": `attachment; filename="${collectionBackupFileName()}"`,
        "cache-control": "no-store",
      },
    });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "导出收藏失败" },
      { status: 500, headers: { "cache-control": "no-store" } },
    );
  }
}
