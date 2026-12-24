import type { SyncField, SyncProvider } from "../../lib/constants";
import { ActionButton } from "../tracker/ui";
import type { useSecurityPanel } from "./use-security-panel";

const tokenValidityOptions = [7, 14, 30, 90, 180, 365];

function expiryCountdown(expiresAt: string | null, now: number) {
  if (!expiresAt) return "未记录有效期";
  const remaining = new Date(expiresAt).getTime() - now;
  if (!Number.isFinite(remaining) || remaining <= 0) return "令牌已过期";
  const totalSeconds = Math.floor(remaining / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `剩余 ${days}天 ${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

const syncSources: Array<[SyncProvider, string, string]> = [
  ["bangumi", "Bangumi", "公共目录资料"],
  ["vndb", "VNDB", "视觉小说资料"],
];
const syncFields: Array<[SyncField, string]> = [
  ["cover", "封面"],
  ["title", "标题"],
  ["overview", "简介"],
  ["score", "评分"],
];

export function IntegrationCards({
  syncSettings,
  toggleSyncSetting,
  bangumiToken,
  setBangumiToken,
  animeScheduleToken,
  setAnimeScheduleToken,
  busy,
  bangumi,
  bangumiValidityDays,
  setBangumiValidityDays,
  bangumiSyncDirection,
  setBangumiSyncDirection,
  bangumiMessage,
  bangumiError,
  animeSchedule,
  animeScheduleMessage,
  animeScheduleError,
  aniListStatus,
  now,
  bindBangumi,
  syncBangumiAccount,
  unbindBangumi,
  bindAnimeSchedule,
  unbindAnimeSchedule,
}: ReturnType<typeof useSecurityPanel>["integrations"]) {
  return (
    <>
      <section className="security-card sync-settings" aria-labelledby="source-sync-title">
        <h2 id="source-sync-title">来源同步设置</h2>
        <p>修改来源 ID 或刷新资料时，只更新勾选的字段。进度、收藏状态和标签保持不变。</p>
        <div className="source-sync-grid">
          {syncSources.map(([provider, label, description]) => (
            <div className="source-sync-card" role="group" aria-label={label} key={provider}>
              <div className="source-sync-heading">
                <b>{label}</b>
                <small>{description}</small>
              </div>
              <div className="source-sync-options">
                {syncFields.map(([field, fieldLabel]) => (
                  <label key={field} className="source-sync-toggle">
                    <input
                      type="checkbox"
                      checked={syncSettings[provider][field]}
                      onChange={() => toggleSyncSetting(provider, field)}
                    />
                    <span>{fieldLabel}</span>
                  </label>
                ))}
              </div>
            </div>
          ))}
        </div>
      </section>
      <section className="security-card integration-card bangumi-card">
        <div className="security-card-title">
          <div>
            <h2>Bangumi 同步</h2>
            <p>同步状态和进度，导入保留本地评分</p>
          </div>
          <span className={bangumi ? "enabled" : ""}>{bangumi ? "已绑定" : "未绑定"}</span>
        </div>
        <p>
          Access Token 仅在服务端加密存储。
          <a href="https://next.bgm.tv/demo/access-token" target="_blank" rel="noreferrer">
            前往创建令牌 ↗
          </a>
        </p>
        <div className="security-form-row">
          <label>
            Access Token
            <input
              type="password"
              value={bangumiToken}
              onChange={(event) => setBangumiToken(event.target.value)}
              placeholder="粘贴 Bangumi Access Token"
              autoComplete="off"
            />
          </label>
          <label>
            令牌有效期
            <select
              value={bangumiValidityDays}
              onChange={(event) => setBangumiValidityDays(Number(event.target.value))}
            >
              {tokenValidityOptions.map((days) => (
                <option key={days} value={days}>
                  {days} 天
                </option>
              ))}
            </select>
          </label>
        </div>
        <small className="security-hint">有效期请与在 Bangumi 创建令牌时选择的时长一致</small>
        <ActionButton variant="primary" disabled={busy || !bangumiToken.trim()} onClick={bindBangumi}>
          {busy ? "处理中…" : bangumi ? "更新令牌" : "保存并绑定"}
        </ActionButton>
        {bangumiMessage && (
          <p
            className={`bangumi-binding-message ${bangumiError ? "error" : "success"}`}
            role="status"
            aria-live="polite"
          >
            {bangumiMessage}
          </p>
        )}
        {bangumi ? (
          <div className="bangumi-binding-status">
            <b>{bangumi.username}</b>
            <span>用户 ID：{bangumi.bangumiUserId}</span>
            <strong
              className={
                bangumi.tokenExpiresAt && new Date(bangumi.tokenExpiresAt).getTime() <= now ? "expired" : ""
              }
            >
              {expiryCountdown(bangumi.tokenExpiresAt, now)}
            </strong>
            <span>
              上次同步：{bangumi.lastSyncAt ? new Date(bangumi.lastSyncAt).toLocaleString("zh-CN") : "尚未同步"}
            </span>
            <div className="bangumi-sync-direction" role="group" aria-label="Bangumi 同步方向">
              <button
                type="button"
                className={bangumiSyncDirection === "pull" ? "active" : ""}
                onClick={() => setBangumiSyncDirection("pull")}
              >
                ↓ 从 Bangumi 导入
              </button>
              <button
                type="button"
                className={bangumiSyncDirection === "push" ? "active" : ""}
                onClick={() => setBangumiSyncDirection("push")}
              >
                ↑ 同步到 Bangumi
              </button>
            </div>
            <ActionButton variant="primary" disabled={busy} onClick={syncBangumiAccount}>
              {busy ? "同步中…" : bangumiSyncDirection === "pull" ? "立即导入收藏" : "立即同步到 Bangumi"}
            </ActionButton>
            <ActionButton variant="danger" disabled={busy} onClick={unbindBangumi}>
              解除绑定（保留本地媒体）
            </ActionButton>
          </div>
        ) : null}
      </section>

      <section className="security-card integration-card anime-schedule-card">
        <div className="security-card-title">
          <div>
            <h2>AnimeSchedule</h2>
            <p>补充精确放送时间</p>
          </div>
          <span className={animeSchedule?.configured ? "enabled" : ""}>
            {animeSchedule?.configured ? "已连接" : "未配置"}
          </span>
        </div>
        <p>
          通过官方 v3 接口获取更准确的剧集放送时间。
          <a href="https://animeschedule.net/" target="_blank" rel="noreferrer">
            前往获取令牌 ↗
          </a>
        </p>
        <label>
          Application Token
          <input
            type="password"
            value={animeScheduleToken}
            onChange={(event) => setAnimeScheduleToken(event.target.value)}
            placeholder="粘贴 AnimeSchedule Application Token"
            autoComplete="off"
          />
        </label>
        <ActionButton variant="primary" disabled={busy || !animeScheduleToken.trim()} onClick={bindAnimeSchedule}>
          {busy ? "处理中…" : animeSchedule?.configured ? "更新令牌" : "保存并连接"}
        </ActionButton>
        {animeScheduleMessage && (
          <p
            className={`bangumi-binding-message ${animeScheduleError ? "error" : "success"}`}
            role="status"
            aria-live="polite"
          >
            {animeScheduleMessage}
          </p>
        )}
        {animeSchedule?.configured && (
          <div className="bangumi-binding-status">
            <span>凭据来源：{animeSchedule.source === "settings" ? "账号与数据设置" : "服务端环境变量"}</span>
            <span>
              最近验证：
              {animeSchedule.lastVerifiedAt
                ? new Date(animeSchedule.lastVerifiedAt).toLocaleString("zh-CN")
                : "环境变量模式"}
            </span>
            {animeSchedule.source === "settings" && (
              <ActionButton variant="danger" disabled={busy} onClick={unbindAnimeSchedule}>
                移除当前令牌
              </ActionButton>
            )}
          </div>
        )}
      </section>

      <section className="security-card integration-card anilist-card">
        <div className="security-card-title">
          <div>
            <h2>AniList 状态</h2>
            <p>公共接口补充放送时间与封面</p>
          </div>
          <span className={aniListStatus?.ok ? "enabled" : ""}>
            {aniListStatus ? (aniListStatus.ok ? "正常" : aniListStatus.status || "异常") : "检测中"}
          </span>
        </div>
        <p>
          使用 AniList 公共 GraphQL 接口，无需额外配置令牌；仅用于补充下一集时间、集数与封面，不会修改你的收藏。
        </p>
        <div className="bangumi-binding-status anilist-status">
          <span>
            接口状态：{aniListStatus ? (aniListStatus.ok ? "连接正常" : aniListStatus.status || "异常") : "检测中"}
          </span>
          <span>
            最近检查：{aniListStatus?.checkedAt ? new Date(aniListStatus.checkedAt).toLocaleString("zh-CN") : "-"}
          </span>
          {typeof aniListStatus?.latency === "number" && <span>响应延迟：{aniListStatus.latency} ms</span>}
        </div>
        <div className="anilist-card-actions">
          <a className="auth-link" href="https://docs.anilist.co/" target="_blank" rel="noreferrer">
            查看接口文档 ↗
          </a>
        </div>
      </section>
    </>
  );
}
