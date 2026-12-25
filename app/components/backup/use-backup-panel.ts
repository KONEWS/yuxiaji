import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  archiveFromPayload,
  archiveWarnings,
  grantFromPayload,
  backupFailure,
  BackupApiError,
  completeArchive,
  completeRestore,
  requestBackup,
  type ArchiveSettings,
  type ArchiveSummary,
  type BackupCounts,
} from "../../lib/backup-client";
import { uploadBackupParts } from "../../lib/client/backup-upload";
import type { RequestProof } from "../security/sensitive-dialog";
import { downloadJson } from "./backup-display";

type ProviderStatus = {
  id: string;
  label: string;
  configured: boolean;
  ready: boolean;
  backupStatus?: string;
  lastBackup?: string | null;
};
type ImportPlan = { create: number; update: number; total: number };
type RestorePreview = {
  grant: string;
  resumeId?: string;
  warnings: string[];
  backup: ArchiveSummary;
  current: BackupCounts;
  incoming: BackupCounts;
  expectedFingerprint: string;
};

function grantRejected(error: unknown) {
  return error instanceof BackupApiError && error.payload.code === "backup_auth_required";
}

function backupBusy(error: unknown) {
  return error instanceof BackupApiError && error.status === 409 && error.payload.code === "backup_busy";
}

/** All writes remain behind the authenticated backup APIs. */

export type BackupPanelProps = { onBusyChange: (busy: boolean) => void; requestProof: RequestProof };

export function useBackupPanel({ onBusyChange, requestProof }: BackupPanelProps) {
  const titleId = useId();
  const previewId = useId();
  const jsonInput = useRef<HTMLInputElement>(null);
  const zipInput = useRef<HTMLInputElement>(null);
  const previewRegion = useRef<HTMLDivElement>(null);
  const operation = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const downloadGrant = useRef<{ id: string; grant: string; validUntil: number } | null>(null);
  const uploadPreviewGrants = useRef(new Map<string, { grant: string; expiresAt: number }>());
  const restoreCheckpoint = useRef<{ key: string; id: string } | null>(null);
  const [busyLabel, setBusyLabel] = useState("");
  const [message, setMessage] = useState("");
  const [isError, setIsError] = useState(false);
  const [settings, setSettings] = useState<ArchiveSettings | null>(null);
  const [backups, setBackups] = useState<ArchiveSummary[]>([]);
  const [archivesLoaded, setArchivesLoaded] = useState(false);
  const [archiveLoadError, setArchiveLoadError] = useState("");
  const [lastError, setLastError] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [restorePreview, setRestorePreview] = useState<RestorePreview | null>(null);
  const [restoreConfirmed, setRestoreConfirmed] = useState(false);
  const [preRestoreBackupId, setPreRestoreBackupId] = useState<string | null>(null);
  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  const [providerMessage, setProviderMessage] = useState("正在读取连接状态…");
  const [plan, setPlan] = useState<ImportPlan | null>(null);
  const [backupFile, setBackupFile] = useState<unknown>(null);
  const [importRevision, setImportRevision] = useState<string | null>(null);
  const [preImportBackup, setPreImportBackup] = useState<unknown>(null);
  const busy = Boolean(busyLabel);

  const receiveArchives = useCallback((payload: Record<string, unknown>) => {
    if (!payload.settings || typeof payload.settings !== "object" || !Array.isArray(payload.backups)) {
      throw new Error("未能读取备份列表，请稍后刷新。");
    }
    setSettings(payload.settings as ArchiveSettings);
    setBackups(payload.backups as ArchiveSummary[]);
    setLastError(typeof payload.lastError === "string" ? payload.lastError : "");
    setArchiveLoadError("");
    setArchivesLoaded(true);
  }, []);

  async function refreshArchives(signal?: AbortSignal) {
    const payload = await requestBackup("/api/backup/archives", { cache: "no-store", signal });
    signal?.throwIfAborted();
    receiveArchives(payload);
  }

  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    void requestBackup("/api/backup/archives", { cache: "no-store", signal: controller.signal })
      .then((payload) => {
        if (!controller.signal.aborted) receiveArchives(payload);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setArchiveLoadError(backupFailure(error).message);
        setArchivesLoaded(true);
      });
    void requestBackup("/api/backup/providers", { cache: "no-store", signal: controller.signal })
      .then((payload) => {
        if (controller.signal.aborted) return;
        setProviders(Array.isArray(payload.providers) ? (payload.providers as ProviderStatus[]) : []);
        setProviderMessage(payload.enabled === false ? "网站网盘连接已关闭。" : "");
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setProviderMessage("暂时无法读取网盘连接状态。");
      });
    return () => {
      mounted.current = false;
      controller.abort();
      operation.current?.abort();
    };
  }, [receiveArchives]);

  useEffect(() => {
    if (restorePreview) previewRegion.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [restorePreview]);

  function rememberArchive(backup: ArchiveSummary) {
    setBackups((previous) =>
      [backup, ...previous.filter((item) => item.id !== backup.id)].sort(
        (left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt),
      ),
    );
  }

  async function runOperation(
    label: string,
    action: (signal: AbortSignal) => Promise<void>,
    context: "backup" | "import" | "restore" = "backup",
  ) {
    if (operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    onBusyChange(true);
    setBusyLabel(label);
    setIsError(false);
    setMessage(label);
    try {
      await action(controller.signal);
    } catch (error) {
      if (controller.signal.aborted || !mounted.current) return;
      const failure = backupFailure(error, context);
      // Preserve the recovery payload before showing an HTTP error.
      if (failure.preImportBackup) setPreImportBackup(failure.preImportBackup);
      if (failure.preRestoreBackupId) setPreRestoreBackupId(failure.preRestoreBackupId);
      const denied = error instanceof BackupApiError && [401, 429].includes(error.status);
      if (!denied && context === "import") {
        setPlan(null);
        setImportRevision(null);
      }
      if (context === "restore" && !backupBusy(error) && (!denied || grantRejected(error))) {
        setRestorePreview(null);
        setRestoreConfirmed(false);
      }
      setIsError(true);
      setMessage(failure.message);
    } finally {
      if (operation.current === controller) operation.current = null;
      if (mounted.current) {
        setBusyLabel("");
        onBusyChange(false);
      }
    }
  }

  async function finishArchive(
    backup: ArchiveSummary, signal: AbortSignal, authorization: { grant: string },
    restore?: { restoreId: string; expectedFingerprint: string },
  ) {
    const advance = async (id: string) => {
      const result = await requestBackup("/api/backup/archives", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "continue", id, grant: authorization.grant, ...restore }),
        signal,
      });
      authorization.grant = grantFromPayload(result);
      return archiveFromPayload(result);
    };
    const initial = backup.status === "failed" ? await advance(backup.id) : backup;
    await completeArchive(initial, advance, rememberArchive, signal);
  }

  async function refreshNetdisk(queue = false) {
    const proof = queue ? await requestProof("安排 OpenList 网盘备份") : null;
    if (queue && !proof) return;
    void runOperation(queue ? "正在安排网盘备份…" : "正在刷新网盘状态…", async (signal) => {
      const result = queue ? await requestBackup("/api/backup/providers", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(proof), signal,
      }) : null;
      const status = await requestBackup("/api/backup/providers", { cache: "no-store", signal });
      setProviders(status.providers as ProviderStatus[]);
      setProviderMessage(status.enabled === false ? "网站网盘备份已关闭。" : "");
      setMessage(typeof result?.message === "string" ? result.message : "网盘状态已刷新。");
    });
  }

  function refreshHistory() {
    void runOperation("正在刷新备份记录…", async (signal) => {
      await refreshArchives(signal);
      setMessage("备份记录已更新。");
    });
  }

  async function createArchive(resume?: ArchiveSummary) {
    const proof = await requestProof(resume ? "继续备份" : "创建完整备份");
    if (!proof) return;
    void runOperation(resume ? "正在继续备份…" : "正在创建完整备份…", async (signal) => {
      const result = await requestBackup("/api/backup/archives", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: resume ? "continue" : "create", id: resume?.id, ...proof }),
        signal,
      });
      const backup = archiveFromPayload(result);
      if (resume && backup.id !== resume.id) throw new Error("备份编号不一致，请刷新核对。");
      if (backup.status === "failed") {
        rememberArchive(backup);
        throw new Error(backup.error || "备份失败，请查看记录后重试。");
      }
      await finishArchive(backup, signal, { grant: grantFromPayload(result) });
      setMessage("完整备份已保存，可在备份记录中下载 ZIP 或预览恢复。");
    });
  }

  function pruneUploadGrants() {
    const now = Date.now();
    for (const [id, ticket] of uploadPreviewGrants.current) {
      if (ticket.expiresAt <= now) uploadPreviewGrants.current.delete(id);
    }
  }

  function uploadArchive(files: File[]) {
    if (operation.current) return;
    setRestorePreview(null);
    setRestoreConfirmed(false);
    void runOperation("正在检查完整备份文件…", async (signal) => {
      const result = await uploadBackupParts(files, {
        requestProof: () => requestProof("上传完整备份并授权预览恢复"), signal,
        onArchive: rememberArchive,
        onCheck: (index, count) => setMessage("正在检查备份图片 " + index + " / " + count + "…"),
        onProgress: (index, count) =>
          setMessage("正在上传备份图片 " + index + " / " + count + "，请保持页面打开…"),
      });
      if (!result) {
        setMessage("已取消上传。");
        return;
      }
      const { warnings, previewGrant } = result;
      pruneUploadGrants();
      if (previewGrant) uploadPreviewGrants.current.set(result.id, previewGrant);
      setMessage(["备份文件已上传并校验，当前数据尚未改变。可在记录中选择预览恢复。", ...warnings].join(" "));
    });
  }

  async function configureArchives(enabled: boolean, retentionDays: number) {
    const proof = await requestProof(`${enabled ? "开启" : "关闭"}自动备份，保留 ${retentionDays} 天`);
    if (!proof) return;
    void runOperation("正在保存自动备份设置…", async (signal) => {
      const payload = await requestBackup("/api/backup/archives", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "configure", enabled, retentionDays, ...proof }),
        signal,
      });
      if (!payload.settings || typeof payload.settings !== "object")
        throw new Error("未确认设置已保存，请刷新核对。");
      const updated = payload.settings as ArchiveSettings;
      setSettings(updated);
      setMessage(
        updated.enabled
          ? `自动备份已开启：${updated.scheduleLabel}，保留 ${updated.retentionDays} 天。`
          : "自动备份已关闭，已有备份仍可下载和恢复。",
      );
    });
  }

  async function downloadArchive(backup: ArchiveSummary, href: string) {
    if (operation.current) return;
    const cached = downloadGrant.current;
    const reuse = cached?.id === backup.id && cached.validUntil > Date.now() ? cached.grant : null;
    const proof = reuse ? null : await requestProof("下载完整备份");
    if (!reuse && !proof) return;
    void runOperation("正在准备下载…", async (signal) => {
      let grant = reuse;
      if (!grant) {
        const result = await requestBackup("/api/backup/archive", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "authorize-download", id: backup.id, ...proof }),
          signal,
        });
        signal.throwIfAborted();
        if (typeof result.grant !== "string") throw new Error("请重新验证后下载。");
        grant = result.grant;
        if (backup.downloadParts > 1) {
          downloadGrant.current = { id: backup.id, grant, validUntil: Date.now() + 4 * 60_000 };
        }
      }
      // Let the browser stream ZIPs without buffering a full part in JS.
      const form = document.createElement("form");
      form.method = "POST";
      form.action = href;
      const field = document.createElement("input");
      field.type = "hidden";
      field.name = "grant";
      field.value = grant;
      form.append(field);
      document.body.append(form);
      try { form.submit(); } finally { form.remove(); }
      setMessage("已请求下载，请在浏览器中确认文件是否保存。");
    });
  }

  function forgetCheckpoint(key: string) {
    if (restoreCheckpoint.current?.key === key) restoreCheckpoint.current = null;
    try { sessionStorage.removeItem(key); } catch { /* Storage is optional. */ }
  }

  async function previewRestore(backup: ArchiveSummary) {
    if (operation.current) return;
    setRestorePreview(null);
    setRestoreConfirmed(false);
    pruneUploadGrants();
    const cached = uploadPreviewGrants.current.get(backup.id);
    const proof = cached ? { grant: cached.grant } : await requestProof("预览并授权恢复这份备份");
    if (!proof) return;
    // Only snapshot IDs survive a reload. The server checks the snapshot
    // against the current fingerprint before signing a resumed restore.
    const prefix = "yuexiaji.restore." + backup.id + ".";
    let checkpoint = restoreCheckpoint.current?.key.startsWith(prefix) ? restoreCheckpoint.current : null;
    try {
      if (!checkpoint) {
        const key = Object.keys(sessionStorage).find(key => key.startsWith(prefix));
        const id = key && sessionStorage.getItem(key);
        if (key && id) checkpoint = { key, id };
      }
    } catch { /* In-memory resume remains available. */ }
    const resumeId = checkpoint?.id;
    void runOperation("正在核对备份与当前数据…", async (signal) => {
      const payload = await requestBackup("/api/backup/archive", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "preview", id: backup.id, preRestoreBackupId: resumeId, ...proof }),
        signal,
      }).catch((error: unknown) => {
        if (grantRejected(error)) uploadPreviewGrants.current.delete(backup.id);
        if (checkpoint && error instanceof BackupApiError && [400, 404, 409].includes(error.status)) forgetCheckpoint(checkpoint.key);
        throw error;
      });
      if (
        !payload.preview ||
        typeof payload.preview !== "object" ||
        typeof payload.expectedFingerprint !== "string"
      ) {
        throw new Error("恢复预览不完整，请刷新后重试。");
      }
      const preview = payload.preview as { current: BackupCounts; incoming: BackupCounts };
      if ("grant" in proof) uploadPreviewGrants.current.delete(backup.id);
      setRestorePreview({ backup, ...preview, warnings: archiveWarnings(payload), expectedFingerprint: payload.expectedFingerprint,
        grant: grantFromPayload(payload), resumeId });
      setMessage("恢复预览已就绪，当前数据尚未改变。");
    });
  }

  async function restoreArchive() {
    if (!restorePreview || !restoreConfirmed || operation.current) return;
    const selected = restorePreview;
    const { resumeId } = selected;
    const key = "yuexiaji.restore." + selected.backup.id + "." + selected.expectedFingerprint;
    setPreRestoreBackupId(resumeId ?? null);
    void runOperation(
      "正在准备恢复，并保存恢复前备份…",
      async (signal) => {
        const body = {
          action: "restore",
          id: selected.backup.id,
          confirmed: true,
          expectedFingerprint: selected.expectedFingerprint,
        };
        const authorization = { grant: selected.grant, resumeId };
        const restoreRequest = async (preRestoreId?: string) => {
          const reply = await requestBackup("/api/backup/archive", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ ...body, preRestoreBackupId: preRestoreId, grant: authorization.grant }),
            signal,
          });
          if (reply.needsPreparation || reply.needsMore) {
            authorization.grant = grantFromPayload(reply);
          }
          return reply;
        };
        try {
          await completeRestore(
            resumeId,
            restoreRequest,
            async (before) => {
              await finishArchive(before, signal, authorization, {
                restoreId: body.id, expectedFingerprint: body.expectedFingerprint,
              });
            },
            (id) => {
              authorization.resumeId = id;
              restoreCheckpoint.current = { key, id };
              try {
                sessionStorage.setItem(key, id);
              } catch {
                /* Keep the in-memory checkpoint. */
              }
              setPreRestoreBackupId(id);
            },
            (processed, total) =>
              setMessage("正在准备恢复图片 " + processed + " / " + total + "，当前数据尚未替换…"),
            signal,
          );
        } catch (error) {
          // Only a transient lease conflict can resume the same confirmation.
          // Keep the most recent ticket paired with its own safety snapshot.
          if (backupBusy(error)) {
            setRestorePreview({ ...selected, ...authorization });
            setRestoreConfirmed(false);
          }
          if (error instanceof BackupApiError && error.payload.code === "backup_not_found") forgetCheckpoint(key);
          throw error;
        }
        forgetCheckpoint(key);
        setRestorePreview(null);
        setRestoreConfirmed(false);
        setMessage("恢复完成，正在刷新月下集…");
        // Discard stale in-memory collection and preference state after replacement.
        window.location.reload();
      },
      "restore",
    );
  }

  async function exportCollection() {
    const proof = await requestProof("导出收藏 JSON");
    if (!proof) return;
    void runOperation("正在导出收藏数据…", async (signal) => {
      const payload = await requestBackup("/api/backup/export", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(proof),
        signal,
      });
      if (
        payload.format !== "yuexiaji-collection-backup" ||
        payload.version !== 1 ||
        !Array.isArray(payload.subjects)
      ) {
        throw new Error("未收到有效的收藏备份文件，请刷新后重试。");
      }
      downloadJson(`yuexiaji-collection-${new Date().toISOString().slice(0, 10)}.json`, payload);
      setMessage("已开始下载收藏 JSON，仅含收藏数据和图片地址，不含图片文件。");
    });
  }

  async function previewImport(file: File) {
    if (operation.current) return;
    const proof = await requestProof("预览收藏 JSON");
    if (!proof) return;
    setPlan(null);
    setBackupFile(null);
    setImportRevision(null);
    void runOperation("正在校验收藏文件…", async (signal) => {
      if (file.size > 20 * 1024 * 1024) throw new Error("收藏文件超过 20 MB，请选择较小的备份。");
      const parsed: unknown = JSON.parse(await file.text());
      const payload = await requestBackup("/api/backup/import", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "preview", backup: parsed, ...proof }),
        signal,
      });
      if (!payload.plan || typeof payload.plan !== "object" || typeof payload.revision !== "string")
        throw new Error("未能生成完整的导入预览，请刷新后重试。");
      setBackupFile(parsed);
      setPlan(payload.plan as ImportPlan);
      setImportRevision(payload.revision);
      setMessage("导入预览已就绪，当前收藏尚未改变。");
    });
  }

  async function importCollection() {
    if (!backupFile || !plan || !importRevision || operation.current) return;
    if (
      !window.confirm(
        `确认合并收藏吗？将新增 ${plan.create} 条、更新 ${plan.update} 条，保留备份中没有的现有收藏。此文件不包含图片原文件。`,
      )
    )
      return;
    const proof = await requestProof("合并导入收藏");
    if (!proof) return;
    setPreImportBackup(null);
    void runOperation(
      "正在合并收藏…",
      async (signal) => {
        const payload = await requestBackup("/api/backup/import", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            ...proof,
            mode: "import",
            confirmed: true,
            backup: backupFile,
            expectedRevision: importRevision,
          }),
          signal,
        });
        if (payload.preImportBackup) setPreImportBackup(payload.preImportBackup);
        if (Array.isArray(payload.errors) && payload.errors.length)
          throw new Error("导入结果包含错误，请先保存导入前快照并核对收藏。");
        setPlan(null);
        setBackupFile(null);
        setImportRevision(null);
        const skipped = typeof payload.skippedLinks === "number" ? payload.skippedLinks : 0;
        setMessage(
          `收藏合并完成：新增 ${String(payload.created ?? 0)} 条，更新 ${String(payload.updated ?? 0)} 条。${skipped ? `跳过 ${skipped} 条无效网盘链接。` : ""}重新打开月下集后可查看更新。`,
        );
      },
      "import",
    );
  }

  async function restoreDeletions(ids: number[]) {
    if (operation.current || !ids.length) return;
    const proof = await requestProof(`恢复选中的 ${ids.length} 条删除记录`);
    if (!proof || !mounted.current) return;
    await runOperation("正在恢复删除记录…", async (signal) => {
      await requestBackup("/api/deletions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...proof, ids, confirmed: true }),
        signal,
      });
      window.location.reload();
    });
  }

  const visibleBackups = showAll ? backups : backups.slice(0, 5);
  const beforeRestore = backups.find((backup) => backup.id === preRestoreBackupId);

  return {
    titleId,
    settings,
    archivesLoaded,
    archiveSettings: {
      zipInput,
      message,
      isError,
      settings,
      archiveLoadError,
      lastError,
      busy,
      refreshHistory,
      createArchive: () => createArchive(),
      uploadArchive,
      configureArchives,
    },
    history: {
      zipInput,
      backups,
      archivesLoaded,
      archiveLoadError,
      showAll,
      setShowAll,
      busy,
      refreshHistory,
      downloadArchive,
      resumeArchive: (backup: ArchiveSummary) => createArchive(backup),
      previewRestore,
      visibleBackups,
    },
    recovery: {
      previewId,
      previewRegion,
      restorePreview,
      setRestorePreview,
      restoreConfirmed,
      setRestoreConfirmed,
      preRestoreBackupId,
      busy,
      refreshHistory,
      downloadArchive,
      restoreArchive,
      beforeRestore,
    },
    recent: { busy, restoreDeletions, message, isError },
    transfer: {
      jsonInput,
      settings,
      providers,
      providerMessage,
      plan,
      preImportBackup,
      busy,
      refreshNetdisk,
      exportCollection,
      previewImport,
      importCollection,
    },
  };
}
