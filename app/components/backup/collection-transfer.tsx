import { ActionButton } from "../tracker/ui";
import { downloadJson } from "./backup-display";
import type { useBackupPanel } from "./use-backup-panel";

export function CollectionTransfer({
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
}: ReturnType<typeof useBackupPanel>["transfer"]) {
  return (
    <>
      <details className="backup-details">
        <summary>
          <span>仅收藏数据</span>
          <small>JSON 导出与合并导入</small>
        </summary>
        <div className="backup-details-body">
          <p>
            仅包含收藏、画廊图片地址和网盘链接。合并导入会新增或更新收藏，保留文件中没有的现有条目；不含图片文件、藏品和偏好设置。
          </p>
          <div className="backup-actions">
            <ActionButton disabled={busy} onClick={exportCollection}>
              导出收藏 JSON
            </ActionButton>
            <ActionButton disabled={busy} onClick={() => jsonInput.current?.click()}>
              选择 JSON 导入
            </ActionButton>
            <input
              ref={jsonInput}
              type="file"
              accept="application/json,.json"
              hidden
              disabled={busy}
              aria-label="选择收藏备份文件"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) previewImport(file);
              }}
            />
          </div>
          {plan && (
            <div className="backup-recovery-note">
              <p>
                将新增 {plan.create} 条、更新 {plan.update} 条，共 {plan.total} 条收藏。
              </p>
              <ActionButton variant="primary" disabled={busy} onClick={importCollection}>
                确认合并导入
              </ActionButton>
            </div>
          )}
        </div>
      </details>

      {Boolean(preImportBackup) && (
        <div className="backup-recovery-note">
          <p>导入前收藏快照已保留，仅包含收藏数据和图片地址。</p>
          <ActionButton onClick={() => downloadJson("yuexiaji-collection-before-import.json", preImportBackup)}>
            下载导入前快照
          </ActionButton>
        </div>
      )}

      <details className="backup-details" id="backup-cloud" open>
        <summary>
          <span>网盘连接</span>
          <small>自动备份与传输状态</small>
        </summary>
        <div className="backup-details-body">
          <p>本站完整备份与网盘中的原图归档分别保存。</p>
          {providerMessage && <p>{providerMessage}</p>}
          {!providerMessage && providers.length === 0 && <p>暂无可用的网盘连接。</p>}
          {providers.map((provider) => (
            <div key={provider.id} className="backup-details-body">
              <div className="backup-provider">
                <b>{provider.label}</b>
                <span>{provider.ready ? "服务在线" : provider.configured ? "等待服务连接" : "待配置"}</span>
                {provider.configured && provider.backupStatus && <span>{provider.backupStatus}</span>}
              </div>
              <p>开启自动备份后，OpenList 每五天将完整 ZIP 保存到百度网盘的「月下集备份」文件夹。</p>
              {provider.lastBackup && !provider.backupStatus?.includes(provider.lastBackup) && (
                <p>最近成功备份 {provider.lastBackup}</p>
              )}
              <div className="backup-actions">
                <ActionButton disabled={busy} onClick={() => refreshNetdisk()}>
                  刷新网盘状态
                </ActionButton>
                <ActionButton
                  disabled={busy || !provider.configured || !settings?.enabled}
                  onClick={() => refreshNetdisk(true)}
                >
                  安排网盘备份
                </ActionButton>
              </div>
            </div>
          ))}
        </div>
      </details>
    </>
  );
}
