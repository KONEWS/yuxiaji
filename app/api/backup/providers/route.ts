import { env } from "cloudflare:workers";
import { csrfFailure, guardBrowserApi, requireAdminSession } from "../../../lib/admin-auth";
import { sensitiveCheck } from "../../../lib/sensitive-check";
import { getOpenListBackupStatus, requestOpenListBackup, type OpenListBackupEnv } from "../../../lib/openlist-backup";
import { isBackupComponentEnabledValue } from "../../../lib/backup-providers";

const backupEnv: OpenListBackupEnv = env;
const headers = { "cache-control": "no-store" };

export async function GET(request: Request) {
  const guard = await guardBrowserApi(request);
  if (guard) return guard;
  if (!isBackupComponentEnabledValue(backupEnv.BACKUP_COMPONENT_ENABLED)) {
    return Response.json({ ok: true, enabled: false, providers: [] }, { headers });
  }
  try {
    const status = await getOpenListBackupStatus(backupEnv);
    return Response.json({ ok: true, enabled: true, providers: [{ id: "baidu", label: "百度网盘（OpenList）", ...status }] }, { headers });
  } catch {
    return Response.json({ error: "读取网盘备份状态失败" }, { status: 503, headers });
  }
}

export async function POST(request: Request) {
  const current = csrfFailure(request) ?? await requireAdminSession(request);
  if (current instanceof Response) return current;
  if (!isBackupComponentEnabledValue(backupEnv.BACKUP_COMPONENT_ENABLED)) {
    return Response.json({ error: "备份组件已关闭" }, { status: 404, headers });
  }
  try {
    const body = await request.json().catch(() => null);
    const denied = await sensitiveCheck(request, current.account, body);
    if (denied) return denied;
    const message = await requestOpenListBackup(backupEnv);
    if (!message) return Response.json({ error: "请配置 OpenList 备份服务并开启自动备份" }, { status: 409, headers });
    return Response.json({ ok: true, message }, { headers });
  } catch {
    return Response.json({ error: "备份任务正忙，请稍后重试。" }, { status: 409, headers });
  }
}
