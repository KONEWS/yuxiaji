import { createHash, randomUUID } from "node:crypto";
import { openAsBlob } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import wrangler from "wrangler";
import { inspectBackupZipParts } from "../app/lib/backup-client.ts";
import { inspectBackupZip, readBackupZipEntry } from "../app/lib/backup-zip.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const archivePath = "/api/backup/archive";
const archivesPath = "/api/backup/archives";
const assetPath = /^\/api\/(?:media-assets|device-assets|avatar|background)\?/;

/** Exercise the normal restore APIs with a disposable D1 and R2, then read the data back. */
export async function runBackupRestoreDrill(files) {
  const { manifest, assets } = await inspectBackupZipParts(files, inspectBackupZip, readBackupZipEntry);
  const worker = await wrangler.unstable_dev(resolve(root, "tests/fixtures/backup-archive-worker.mjs"), {
    config: resolve(root, "tests/fixtures/backup-archive-wrangler.jsonc"),
    envFiles: [resolve(root, "tests/fixtures/.env.test")],
    persist: false, local: true, logLevel: "error",
    experimental: { disableExperimentalWarning: true, disableDevRegistry: true, showInteractiveDevSession: false, testMode: true, watch: false },
  });
  const currentPassword = randomUUID();
  let cookie;
  const fetchLocal = (path, init = {}) => worker.fetch(path, {
    ...init, headers: { ...(cookie ? { cookie } : {}), ...init.headers },
  });
  async function json(path, body) {
    const response = await fetchLocal(path, body === undefined ? {} : {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`演练步骤失败（${body?.action || path.split("?")[0]}，HTTP ${response.status}）`);
    return response.json();
  }
  try {
    for (const name of (await readdir(resolve(root, "drizzle"))).filter((file) => file.endsWith(".sql")).sort()) {
      const source = await readFile(resolve(root, "drizzle", name), "utf8");
      await json("/__test/sql", wrangler.unstable_splitSqlQuery(source));
    }
    if ((await fetchLocal(archivesPath)).status !== 401) throw new Error("隔离演练的备份接口未拒绝匿名访问");
    const setup = await fetchLocal("/__test/setup", { method: "POST", body: currentPassword });
    cookie = setup.headers.get("set-cookie")?.split(";")[0];
    if (!setup.ok || !cookie) throw new Error("无法建立本地演练会话");

    let { id, missingAssets, grant } = await json(archivePath, { action: "upload-start", manifest, currentPassword });
    for (const sha256 of missingAssets) {
      const { file, entry } = assets.get(sha256);
      const response = await fetchLocal(`${archivePath}?id=${encodeURIComponent(id)}&sha256=${sha256}`, {
        method: "PUT", headers: { "x-backup-grant": grant },
        body: await readBackupZipEntry(file, entry),
      });
      if (!response.ok) throw new Error(`备份图片导入失败（HTTP ${response.status}）`);
      grant = (await response.json()).grant;
    }
    const upload = await json(archivePath, { action: "upload-finish", id, grant });
    if (upload.backup.status !== "complete") throw new Error("导入的备份尚未完整");
    const { expectedFingerprint } = await json(archivePath, { action: "preview", id, currentPassword });
    const restore = { action: "restore", id, expectedFingerprint, confirmed: true };
    let result = await json(archivePath, { ...restore, currentPassword });
    if (!result.needsPreparation || !result.preRestoreBackupId) throw new Error("恢复前快照未建立");
    restore.preRestoreBackupId = result.preRestoreBackupId;
    if (result.backup.status !== "complete") {
      const safety = await json(archivesPath, { action: "continue", id: restore.preRestoreBackupId, restoreId: id, expectedFingerprint, grant: result.grant });
      result.grant = safety.grant;
      if (safety.backup.status !== "complete") throw new Error("空白演练站点的恢复前快照未完成");
    }
    for (let attempt = 0; attempt < Math.ceil(manifest.assets.length / 8) + 2; attempt++) {
      result = await json(archivePath, { ...restore, grant: result.grant });
      if (!result.needsMore) break;
    }
    if (!result.restored) throw new Error("备份恢复未完成");

    const params = new URLSearchParams({ archive: id, safety: restore.preRestoreBackupId });
    const { verified, counts, urls } = await json(`/__test/restore-readback?${params}`);
    if (!verified) throw new Error("恢复后读回的数据库内容与备份清单不一致");
    const seen = new Set();
    for (const asset of manifest.assets) {
      for (const original of asset.urls) {
        const path = urls[original];
        if (typeof path !== "string" || !assetPath.test(path) || seen.has(path)) throw new Error("恢复后存在丢失或重复的图片关联");
        seen.add(path);
        const response = await fetchLocal(path, { redirect: "error" });
        if (!response.ok || response.headers.get("content-type") !== asset.contentType) throw new Error("恢复后图片读取失败，或类型与清单不符");
        const bytes = Buffer.from(await response.arrayBuffer());
        if (bytes.length !== asset.size || createHash("sha256").update(bytes).digest("hex") !== asset.sha256) {
          throw new Error("恢复后读回的图片与备份清单不一致");
        }
      }
    }
    return { counts, verifiedImageReferences: seen.size };
  } finally {
    await worker.stop();
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const files = await Promise.all(process.argv.slice(2).map((path) => openAsBlob(path)));
    const result = await runBackupRestoreDrill(files);
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
