import { csrfFailure, requireAdminSession } from "../../lib/admin-auth";
import { checkSensitiveInput } from "../../lib/sensitive-check";
import { getCurrentUser } from "../../lib/current-user";
import { prepareDeletionRecovery, recentDeletions, RecoveryError } from "../../lib/deletion-recovery";

const headers = { "cache-control": "no-store" };
function fail(error: string, status: number) {
  return Response.json({ error }, { status, headers });
}

export async function GET(request: Request) {
  const current = await requireAdminSession(request);
  if (current instanceof Response) return current;
  const before = Number(new URL(request.url).searchParams.get("before") ?? Number.MAX_SAFE_INTEGER);
  if (!Number.isSafeInteger(before) || before < 1) return fail("无效的分页位置", 400);
  return Response.json(await recentDeletions(getCurrentUser(), before), { headers });
}

export async function POST(request: Request) {
  const csrf = csrfFailure(request);
  if (csrf) return csrf;
  const current = await requireAdminSession(request);
  if (current instanceof Response) return current;
  const body = await request.json().catch(() => null);
  const ids: unknown = body?.ids;
  if (body?.confirmed !== true || !Array.isArray(ids) || !ids.length || ids.length > 20 || ids.length !== new Set(ids).size
    || !ids.every(id => Number.isSafeInteger(id) && id > 0)) return fail("请选择 1 至 20 条删除记录并确认。", 400);
  try {
    const apply = await checkSensitiveInput(request, current.account, body, () => prepareDeletionRecovery(getCurrentUser(), ids));
    if (apply instanceof Response) return apply;
    await apply();
    return Response.json({ ok: true, restored: ids.length }, { headers });
  } catch (error) {
    if (error instanceof RecoveryError) return fail(error.message, 409);
    return fail("无法确认恢复结果，请刷新并核对最近删除记录。", 503);
  }
}
