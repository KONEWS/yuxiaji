import { useEffect, useState } from "react";
import type { RequestProof } from "./sensitive-dialog";
import { requestAccount } from "../../lib/client/account";

type BangumiBinding = {
  bangumiUserId: number;
  username: string;
  tokenExpiresAt: string | null;
  lastSyncAt: string | null;
  createdAt: string;
  updatedAt: string;
};

type AnimeScheduleBinding = {
  configured: boolean;
  source: "settings" | "environment" | null;
  lastVerifiedAt: string | null;
  updatedAt: string | null;
};

type AniListStatus = {
  ok: boolean;
  status?: "正常" | "异常" | "未配置";
  latency?: number;
  checkedAt?: string;
};

type TokenDraft = Pick<
  ReturnType<typeof import("../tracker/settings-modal").useSecurityDraft>,
  "bangumiToken" | "setBangumiToken" | "animeScheduleToken" | "setAnimeScheduleToken"
>;

export function useIntegrations(
  enabled: boolean,
  { bangumiToken, setBangumiToken, animeScheduleToken, setAnimeScheduleToken }: TokenDraft,
  setBusy: (busy: boolean) => void,
  requestProof: RequestProof,
) {
  const [bangumi, setBangumi] = useState<BangumiBinding | null>(null);
  const [bangumiValidityDays, setBangumiValidityDays] = useState(7);
  const [bangumiSyncDirection, setBangumiSyncDirection] = useState<"pull" | "push">("pull");
  const [bangumiMessage, setBangumiMessage] = useState("");
  const [bangumiError, setBangumiError] = useState(false);

  const [animeSchedule, setAnimeSchedule] = useState<AnimeScheduleBinding | null>(null);
  const [animeScheduleMessage, setAnimeScheduleMessage] = useState("");
  const [animeScheduleError, setAnimeScheduleError] = useState(false);

  const [aniListStatus, setAniListStatus] = useState<AniListStatus | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    async function loadIntegrations() {
      const [bangumiResult, animeScheduleResult, aniListResult] = await Promise.allSettled([
        requestAccount("/api/bangumi/account", { cache: "no-store" }),
        requestAccount("/api/integrations/animeschedule", { cache: "no-store" }),
        requestAccount("/api/health", { cache: "no-store" }),
      ]);
      if (!active) return;
      if (bangumiResult.status === "fulfilled")
        setBangumi((bangumiResult.value.account || null) as BangumiBinding | null);
      else {
        setBangumiError(true);
        setBangumiMessage(
          bangumiResult.reason instanceof Error ? bangumiResult.reason.message : "无法读取 Bangumi 绑定状态",
        );
      }
      if (animeScheduleResult.status === "fulfilled")
        setAnimeSchedule(animeScheduleResult.value as unknown as AnimeScheduleBinding);
      else {
        setAnimeScheduleError(true);
        setAnimeScheduleMessage(
          animeScheduleResult.reason instanceof Error
            ? animeScheduleResult.reason.message
            : "无法读取 AnimeSchedule 配置",
        );
      }
      if (aniListResult.status === "fulfilled") {
        const services = Array.isArray((aniListResult.value as { services?: unknown }).services)
          ? (aniListResult.value as { services: Array<AniListStatus & { id?: string }> }).services
          : [];
        const service = services.find((item) => item.id === "anilist");
        setAniListStatus(
          service
            ? {
                ok: Boolean(service.ok),
                status: service.status,
                latency: service.latency,
                checkedAt: String((aniListResult.value as { checkedAt?: unknown }).checkedAt || ""),
              }
            : null,
        );
      }
    }
    void loadIntegrations();
    return () => {
      active = false;
    };
  }, [enabled]);

  async function bindBangumi() {
    const proof = await requestProof("保存 Bangumi 令牌");
    if (!proof) return;
    setBusy(true);
    setBangumiError(false);
    setBangumiMessage("正在验证 Access Token...");
    try {
      await requestAccount("/api/bangumi/account", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...proof, accessToken: bangumiToken, tokenValidityDays: bangumiValidityDays }),
      });
      const refreshed = await requestAccount("/api/bangumi/account", { cache: "no-store" });
      const account = (refreshed.account || null) as BangumiBinding | null;
      if (!account) throw new Error("令牌已验证，但未读取到保存后的账号状态");
      setBangumi(account);
      setBangumiToken("");
      setBangumiMessage(`已绑定账号：${account.username}`);
    } catch (error) {
      setBangumiError(true);
      setBangumiMessage(error instanceof Error ? error.message : "绑定失败");
    } finally {
      setBusy(false);
    }
  }

  async function syncBangumiAccount() {
    if (
      bangumiSyncDirection === "push" &&
      !window.confirm(
        "将月下集中由 Bangumi 管理的条目状态、评分、标签和备注同步到 Bangumi；动画进度仅补记已看章节，不会取消远端记录。确认继续？",
      )
    )
      return;
    setBusy(true);
    setBangumiError(false);
    setBangumiMessage(
      bangumiSyncDirection === "pull" ? "正在从 Bangumi 导入收藏..." : "正在同步月下集收藏到 Bangumi...",
    );
    try {
      const payload = await requestAccount("/api/bangumi/account/sync", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ direction: bangumiSyncDirection }),
      });
      const refreshed = await requestAccount("/api/bangumi/account", { cache: "no-store" });
      setBangumi((refreshed.account || null) as BangumiBinding | null);
      const firstError =
        Array.isArray(payload.errors) && payload.errors[0] && typeof payload.errors[0] === "object"
          ? String((payload.errors[0] as { error?: unknown }).error || "")
          : "";
      setBangumiMessage(
        `${bangumiSyncDirection === "pull" ? "导入" : "同步"}完成：成功 ${String(payload.synced ?? 0)} 条${payload.failed ? `，失败 ${String(payload.failed)} 条${firstError ? `（${firstError}）` : ""}` : ""}`,
      );
    } catch (error) {
      setBangumiError(true);
      setBangumiMessage(error instanceof Error ? error.message : "同步失败");
    } finally {
      setBusy(false);
    }
  }

  async function unbindBangumi() {
    if (!window.confirm("解除绑定后不会删除已有媒体记录，确认继续？")) return;
    const proof = await requestProof("解除 Bangumi 绑定");
    if (!proof) return;
    setBusy(true);
    setBangumiError(false);
    setBangumiMessage("正在解除绑定...");
    try {
      await requestAccount("/api/bangumi/account", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(proof),
      });
      setBangumi(null);
      setBangumiMessage("已解除 Bangumi 绑定，原有媒体记录已保留");
    } catch (error) {
      setBangumiError(true);
      setBangumiMessage(error instanceof Error ? error.message : "解绑失败");
    } finally {
      setBusy(false);
    }
  }

  async function bindAnimeSchedule() {
    const proof = await requestProof("保存 AnimeSchedule 令牌");
    if (!proof) return;
    setBusy(true);
    setAnimeScheduleError(false);
    setAnimeScheduleMessage("正在验证 Application Token...");
    try {
      const payload = await requestAccount("/api/integrations/animeschedule", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...proof, token: animeScheduleToken }),
      });
      setAnimeSchedule(payload as unknown as AnimeScheduleBinding);
      setAnimeScheduleToken("");
      setAnimeScheduleMessage("AnimeSchedule 放送源已连接");
    } catch (error) {
      setAnimeScheduleError(true);
      setAnimeScheduleMessage(error instanceof Error ? error.message : "连接失败");
    } finally {
      setBusy(false);
    }
  }

  async function unbindAnimeSchedule() {
    if (!window.confirm("确认移除当前保存的 AnimeSchedule 令牌吗？")) return;
    const proof = await requestProof("移除 AnimeSchedule 令牌");
    if (!proof) return;
    setBusy(true);
    setAnimeScheduleError(false);
    try {
      const payload = await requestAccount("/api/integrations/animeschedule", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(proof),
      });
      setAnimeSchedule(payload as unknown as AnimeScheduleBinding);
      setAnimeScheduleMessage(payload.configured ? "已切回服务端环境变量令牌" : "已解除 AnimeSchedule 连接");
    } catch (error) {
      setAnimeScheduleError(true);
      setAnimeScheduleMessage(error instanceof Error ? error.message : "移除失败");
    } finally {
      setBusy(false);
    }
  }

  return {
    bangumiToken,
    setBangumiToken,
    animeScheduleToken,
    setAnimeScheduleToken,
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
    bindBangumi,
    syncBangumiAccount,
    unbindBangumi,
    bindAnimeSchedule,
    unbindAnimeSchedule,
  };
}
