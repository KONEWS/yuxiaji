import { env } from "cloudflare:workers";
import { csrfFailure, guardBrowserApi, requireAdminSession } from "../../../lib/admin-auth";
import { checkSensitiveInput, sensitiveCheck } from "../../../lib/sensitive-check";
import { parseBackupSettings } from "../../../lib/backup/archive-store";
import { checkBackupGrant, issueBackupGrant, type BackupScope } from "../../../lib/backup/authorization";
import { getCurrentUser } from "../../../lib/current-user";
import { isBackupComponentEnabledValue } from "../../../lib/backup-providers";
import { advanceBackupArchive, configureBackup, createBackupArchive, getBackupSettings, getLastScheduledBackupError, listBackupArchives, readContinuableArchive, withBackupLock, type BackupEnv } from "../../../lib/backup-archive";
import { SiteBackupError } from "../../../lib/site-backup-data";
const headers = { "cache-control": "no-store" };
const runtime = env as typeof env & BackupEnv;
export async function GET(request: Request) {
  const guard = await guardBrowserApi(request); if (guard) return guard;
  if (!isBackupComponentEnabledValue(runtime.BACKUP_COMPONENT_ENABLED)) return Response.json({ error: "备份功能已关闭" }, { status: 503, headers });
  try {
    const user = getCurrentUser();
    const settings = await getBackupSettings(env.BUCKET, user);
    const backups = await listBackupArchives(env.BUCKET, user);
    const latestScheduled = backups.find((record) => record.kind === "scheduled");
    const lastError = await getLastScheduledBackupError(env.BUCKET, user) ?? (latestScheduled?.status === "failed" ? latestScheduled.error : null);
    return Response.json({ ok: true, settings, backups, lastError }, { headers });
  } catch (error) { return Response.json({ error: error instanceof Error ? error.message : "读取备份失败" }, { status: error instanceof SiteBackupError ? error.status : 500, headers }); }
}
export async function POST(request: Request) {
  const current = csrfFailure(request) ?? await requireAdminSession(request);
  if (current instanceof Response) return current;
  if (!isBackupComponentEnabledValue(runtime.BACKUP_COMPONENT_ENABLED)) return Response.json({ error: "备份功能已关闭" }, { status: 503, headers });
  try {
    const body = await request.json().catch(() => null) as Record<string, unknown> | null;
    const id = typeof body?.id === "string" ? body.id : "";
    if (!body || !(body.action === "configure" || body.action === "create" || (body.action === "continue" && id))) {
      throw new SiteBackupError("未知备份操作");
    }
    const user = getCurrentUser();
    const settings = body.action === "configure" ? parseBackupSettings(body.enabled, body.retentionDays) : null;
    // A restore can only advance its own safety snapshot. Renew the exact
    // scope we verified, never mint a restore grant from a manual request.
    let scope: BackupScope | undefined;
    if (body.action === "continue" && body.grant !== undefined) {
      scope = typeof body.restoreId === "string" && typeof body.expectedFingerprint === "string"
        ? ["restore", user, body.restoreId, body.expectedFingerprint, id]
        : ["continue", user, id];
    }
    const denied = scope ? await checkBackupGrant(current, scope, body.grant)
      : body.action === "continue" ? await checkSensitiveInput(request, current.account, body, async () => {
        await readContinuableArchive(runtime, user, id);
      }) : await sensitiveCheck(request, current.account, body);
    if (denied) return denied;
    const result = await withBackupLock(env.BUCKET, user, async (assertBackupLease) => {
      const locked = { ...runtime, assertBackupLease };
      if (settings) return { settings: await configureBackup(env.BUCKET, user, settings) };
      const backup = body.action === "create" ? await createBackupArchive(locked, user) : await advanceBackupArchive(locked, user, id);
      return { backup };
    });
    if (!result.backup) return Response.json({ ok: true, ...result }, { headers });
    const ticket = await issueBackupGrant(current, scope ?? ["continue", user, result.backup.id]);
    return Response.json({ ok: true, ...result, ...ticket }, { headers });
  } catch (error) {
    return Response.json({
      error: error instanceof Error ? error.message : "备份失败",
      code: error instanceof SiteBackupError ? error.code : "backup_error",
    }, { status: error instanceof SiteBackupError ? error.status : 500, headers });
  }
}
