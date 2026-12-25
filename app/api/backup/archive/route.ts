import { env } from "cloudflare:workers";
import { csrfFailure, requireAdminSession } from "../../../lib/admin-auth";
import { checkSensitiveInput } from "../../../lib/sensitive-check";
import { checkBackupGrant, checkUploadGrant, issueBackupGrant } from "../../../lib/backup/authorization";
import { readRecord } from "../../../lib/backup/archive-store";
import { getCurrentUser } from "../../../lib/current-user";
import { isBackupComponentEnabledValue } from "../../../lib/backup-providers";
import { downloadBackupArchive, finishArchiveUpload, parseArchiveManifest, prepareArchiveRestore, previewArchiveRestore, readLimitedBody, restoreBackupArchive, startArchiveUpload, uploadArchiveAsset, withBackupLock, type BackupEnv } from "../../../lib/backup-archive";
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
    if (body.action === "authorize-download" && typeof body.id === "string") {
      const { id } = body;
      const checked = await checkSensitiveInput(request, current.account, body, async () => {
        const record = await readRecord(env.BUCKET, user, id);
        if (record.status !== "complete") throw new SiteBackupError("这份备份尚未完成，不能下载完整备份包");
      });
      if (checked instanceof Response) return checked;
      const ticket = await issueBackupGrant(current, ["download", user, id]);
      return Response.json({ ok: true, ...ticket }, { headers });
    }
    if (body.preRestoreBackupId !== undefined && (typeof body.preRestoreBackupId !== "string" || !body.preRestoreBackupId)) {
      throw new SiteBackupError("恢复前备份编号无效");
    }
    if (body.action === "preview" && typeof body.id === "string") {
      const { id, preRestoreBackupId: resumeId } = body;
      const preview = () => previewArchiveRestore(runtime, user, id, resumeId);
      if (body.grant !== undefined) {
        const denied = await checkBackupGrant(current, ["preview", user, id], body.grant);
        if (denied) return denied;
      }
      const result = body.grant !== undefined ? await preview() : await checkSensitiveInput(request, current.account, body, preview);
      if (result instanceof Response) return result;
      const ticket = await issueBackupGrant(current, ["restore", user, id, result.expectedFingerprint, resumeId ?? ""]);
      return Response.json({ ok: true, ...result, ...ticket }, { headers });
    }
    if (body.action === "restore" && typeof body.id === "string" && typeof body.expectedFingerprint === "string" && body.confirmed === true) {
      const { id, expectedFingerprint } = body;
      preRestoreBackupId = body.preRestoreBackupId;
      const hasGrant = body.grant !== undefined;
      const prepare = () => prepareArchiveRestore(runtime, user, id, expectedFingerprint, preRestoreBackupId, hasGrant && !!preRestoreBackupId);
      // Older clients can send fresh credentials instead of a preview grant.
      // Validate them before taking the lock, then recheck mutable state under it.
      const denied = hasGrant
        ? await checkBackupGrant(current, ["restore", user, id, expectedFingerprint, preRestoreBackupId ?? ""], body.grant)
        : await checkSensitiveInput(request, current.account, body, async () => { await prepare(); });
      if (denied) return denied;
      const result = await withBackupLock(env.BUCKET, user, async (assertBackupLease) => {
        const input = await prepare();
        // Repeated confirmations from the same preview have a stable identity.
        // Legacy clients have no preview ticket, so scope those starts to their session.
        const startKey = typeof body.grant === "string" ? body.grant : current.session.sessionTokenHash;
        return restoreBackupArchive({ ...runtime, assertBackupLease }, user, input, startKey);
      });
      if (result.needsPreparation || result.needsMore) {
        const ticket = await issueBackupGrant(current, ["restore", user, id, expectedFingerprint, result.preRestoreBackupId]);
        return Response.json({ ok: true, ...result, ...ticket }, { status: 202, headers });
      }
      return Response.json({ ok: true, ...result }, { headers });
    }
    if (body.action === "upload-start") {
      if (body.forRestore !== undefined && typeof body.forRestore !== "boolean") throw new SiteBackupError("恢复授权选项无效");
      const warnings: string[] = [];
      const manifest = await checkSensitiveInput(request, current.account, body, () => parseArchiveManifest(body.manifest, user, warnings));
      if (manifest instanceof Response) return manifest;
      const result = await withBackupLock(env.BUCKET, user, (assertBackupLease) =>
        startArchiveUpload({ ...runtime, assertBackupLease }, user, manifest));
      const ticket = await issueBackupGrant(current, [body.forRestore === true ? "upload-for-restore" : "upload", user, result.id]);
      return Response.json({ ok: true, ...result, warnings, ...ticket }, { headers });
    }
    if (body.action === "upload-finish" && typeof body.id === "string") {
      const id = body.id;
      const scope = await checkUploadGrant(current, user, id, body.grant);
      if (scope instanceof Response) return scope;
      const backup = await withBackupLock(env.BUCKET, user, (assertBackupLease) =>
        finishArchiveUpload({ ...runtime, assertBackupLease }, user, id));
      const previewGrant = scope[0] === "upload-for-restore" ? await issueBackupGrant(current, ["preview", user, id]) : undefined;
      return Response.json({ ok: true, backup, previewGrant }, { headers });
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
    const scope = await checkUploadGrant(current, user, id, request.headers.get("x-backup-grant"));
    if (scope instanceof Response) return scope;
    const bytes = await readLimitedBody(request, 8 * 1024 * 1024);
    const backup = await withBackupLock(env.BUCKET, user, (assertBackupLease) => uploadArchiveAsset({ ...runtime, assertBackupLease }, user, id, url.searchParams.get("sha256") || "", bytes));
    const ticket = await issueBackupGrant(current, scope);
    return Response.json({ ok: true, backup, ...ticket }, { headers });
  } catch (error) { return failure(error); }
}
