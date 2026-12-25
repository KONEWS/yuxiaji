import { env } from "cloudflare:workers";
import { csrfFailure, requireAdminSession } from "../../../lib/admin-auth";
import { sensitiveCheck } from "../../../lib/sensitive-check";
import { checkBackupGrant, issueBackupGrant } from "../../../lib/backup/authorization";
import { getCurrentUser } from "../../../lib/current-user";
import { isBackupComponentEnabledValue } from "../../../lib/backup-providers";
import { downloadBackupArchive, finishArchiveUpload, previewArchiveRestore, readLimitedBody, restoreBackupArchive, startArchiveUpload, uploadArchiveAsset, withBackupLock, type BackupEnv } from "../../../lib/backup-archive";
import { SiteBackupError } from "../../../lib/site-backup-data";
const headers = { "cache-control": "no-store" };
const runtime = env as typeof env & BackupEnv;
function failure(error: unknown, preRestoreBackupId?: string) {
  return Response.json({ error: error instanceof Error ? error.message : "备份操作失败", code: error instanceof SiteBackupError ? error.code : "backup_error", ...(preRestoreBackupId ? { preRestoreBackupId, rolledBack: error instanceof SiteBackupError ? error.rolledBack : false } : {}) }, { status: error instanceof SiteBackupError ? error.status : 500, headers });
}
async function guard(request: Request) {
  const csrf = csrfFailure(request);
  if (csrf) return csrf;
  const current = await requireAdminSession(request);
  if (current instanceof Response) return current;
  if (!isBackupComponentEnabledValue(runtime.BACKUP_COMPONENT_ENABLED)) return Response.json({ error: "备份功能已关闭" }, { status: 503, headers });
  return current;
}

export async function POST(request: Request) {
  const current = await guard(request);
  if (current instanceof Response) return current;
  let preRestoreBackupId: string | undefined;
  try {
    const user = getCurrentUser();
    // Native form POST streams large files directly to disk. Keep grants
    // out of URLs and authorize every part of exactly one archive.
    if (request.headers.get("content-type")?.split(";")[0] === "application/x-www-form-urlencoded") {
      const params = new URL(request.url).searchParams;
      const id = params.get("id") || "";
      const form = new URLSearchParams(new TextDecoder().decode(await readLimitedBody(request, 1024)));
      const denied = await checkBackupGrant(current, ["download", user, id], form.get("grant"));
      if (denied) return denied;
      return await downloadBackupArchive(runtime, user, id, params.get("format") || "zip", Number(params.get("part") || 1));
    }
    const bytes = await readLimitedBody(request, 20 * 1024 * 1024);
    let body: Record<string, unknown>;
    try { body = JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new SiteBackupError("请求必须是有效 JSON"); }
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new SiteBackupError("请求必须是 JSON 对象");
    if (body.action === "authorize-download" && typeof body.id === "string" && body.id.length <= 128) {
      const denied = await sensitiveCheck(request, current.account, body);
      if (denied) return denied;
      const ticket = await issueBackupGrant(current, ["download", user, body.id]);
      return Response.json({ ok: true, ...ticket }, { headers });
    }
    preRestoreBackupId = typeof body.preRestoreBackupId === "string" ? body.preRestoreBackupId : undefined;
    if (body.action === "preview" && typeof body.id === "string") {
      const denied = await sensitiveCheck(request, current.account, body);
      if (denied) return denied;
      return Response.json({ ok: true, ...await previewArchiveRestore(runtime, user, body.id) }, { headers });
    }
    if (body.action === "restore" && typeof body.id === "string" && typeof body.expectedFingerprint === "string" && body.confirmed === true) {
      const { id, expectedFingerprint } = body;
      const denied = body.grant !== undefined
        ? await checkBackupGrant(current, ["restore", user, id, expectedFingerprint, preRestoreBackupId || ""], body.grant)
        : await sensitiveCheck(request, current.account, body);
      if (denied) return denied;
      const result = await withBackupLock(env.BUCKET, user, (assertBackupLease) =>
        restoreBackupArchive({ ...runtime, assertBackupLease }, user, id, expectedFingerprint, preRestoreBackupId, body.grant !== undefined));
      if (result.needsPreparation || result.needsMore) {
        const ticket = await issueBackupGrant(current, ["restore", user, id, expectedFingerprint, result.preRestoreBackupId]);
        return Response.json({ ok: true, ...result, ...ticket }, { status: 202, headers });
      }
      return Response.json({ ok: true, ...result }, { headers });
    }
    if (body.action === "upload-start") {
      const denied = await sensitiveCheck(request, current.account, body);
      if (denied) return denied;
      const result = await withBackupLock(env.BUCKET, user, (assertBackupLease) =>
        startArchiveUpload({ ...runtime, assertBackupLease }, user, body.manifest));
      const ticket = await issueBackupGrant(current, ["upload", user, result.id]);
      return Response.json({ ok: true, ...result, ...ticket }, { headers });
    }
    if (body.action === "upload-finish" && typeof body.id === "string") {
      const id = body.id;
      const denied = await checkBackupGrant(current, ["upload", user, id], body.grant);
      if (denied) return denied;
      const backup = await withBackupLock(env.BUCKET, user, (assertBackupLease) =>
        finishArchiveUpload({ ...runtime, assertBackupLease }, user, id));
      return Response.json({ ok: true, backup }, { headers });
    }
    throw new SiteBackupError("请先预览并确认恢复，或选择有效的备份操作");
  } catch (error) { return failure(error, preRestoreBackupId); }
}
export async function PUT(request: Request) {
  const current = await guard(request);
  if (current instanceof Response) return current;
  try {
    const url = new URL(request.url); const user = getCurrentUser();
    const id = url.searchParams.get("id") || "";
    const denied = await checkBackupGrant(current, ["upload", user, id], request.headers.get("x-backup-grant"));
    if (denied) return denied;
    const bytes = await readLimitedBody(request, 8 * 1024 * 1024);
    const backup = await withBackupLock(env.BUCKET, user, (assertBackupLease) => uploadArchiveAsset({ ...runtime, assertBackupLease }, user, id, url.searchParams.get("sha256") || "", bytes));
    const ticket = await issueBackupGrant(current, ["upload", user, id]);
    return Response.json({ ok: true, backup, ...ticket }, { headers });
  } catch (error) { return failure(error); }
}
