import type { AiringSchedule } from "../tracker-types";
import { readJson } from "./http";

export async function loadAiringSchedules(
  params: { season?: string; year?: number; weekday?: number | string; source?: string } = {},
  signal?: AbortSignal,
) {
  const query = new URLSearchParams();
  if (params.season) query.set("season", params.season);
  if (params.year) query.set("year", String(params.year));
  if (params.weekday) query.set("weekday", String(params.weekday));
  if (params.source) query.set("source", params.source);
  const response = await fetch(`/api/anime/airing?${query.toString()}`, {
    signal,
    headers: { accept: "application/json" },
    cache: "no-store",
  });
  return readJson<{ season: string; year: number; timezone: string; schedules: AiringSchedule[] }>(response);
}

export type AiringSyncProgress = { progress: number; stage: string };
export type AiringSyncResult = {
  success?: boolean;
  ok: boolean;
  provider: string;
  season: string;
  year: number;
  requested: number;
  synced: number;
  created: number;
  updated: number;
  failed: number;
  errors: Array<{ subjectId: number; error: string }>;
  matched?: number;
  count?: number;
  syncedAt: string;
};

/** Sync schedules, consuming the Worker SSE progress stream when available. */
export async function syncAiringSchedules(
  params: { season?: string; year?: number; source?: string } = {},
  onProgress?: (value: AiringSyncProgress) => void,
) {
  const response = await fetch("/api/anime/airing/sync", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "text/event-stream, application/json" },
    body: JSON.stringify(params),
  });
  if (!response.ok && !response.headers.get("content-type")?.includes("text/event-stream"))
    return readJson<AiringSyncResult>(response);
  if (!response.headers.get("content-type")?.includes("text/event-stream") || !response.body)
    return readJson<AiringSyncResult>(response);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let result: AiringSyncResult | null = null;
  let failure: string | null = null;
  const consume = (block: string) => {
    let event = "message";
    let data = "";
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data += line.slice(5).trim();
    }
    if (!data) return;
    try {
      const payload = JSON.parse(data) as AiringSyncProgress &
        AiringSyncResult & { message?: string; error?: boolean };
      if (event === "progress")
        onProgress?.({
          progress: Math.max(0, Math.min(100, Number(payload.progress) || 0)),
          stage: payload.stage,
        });
      else if (event === "complete") result = payload;
      else if (event === "error") failure = payload.message || "放送计划同步失败";
    } catch {
      failure = "放送计划同步响应无效";
    }
  };
  while (true) {
    const chunk = await reader.read();
    buffer += decoder.decode(chunk.value || new Uint8Array(), { stream: !chunk.done });
    let separator = buffer.indexOf("\n\n");
    while (separator >= 0) {
      consume(buffer.slice(0, separator));
      buffer = buffer.slice(separator + 2);
      separator = buffer.indexOf("\n\n");
    }
    if (chunk.done) break;
  }
  if (buffer.trim()) consume(buffer);
  if (failure) throw new Error(failure);
  if (!result) throw new Error("放送计划同步未返回结果");
  return result;
}

export type CustomAiringInput = {
  id?: number;
  subjectId?: number;
  title: string;
  jpTitle?: string;
  weekday: number;
  airTime?: string;
  nextEpisode?: number;
  nextAirAt?: string;
  season?: string;
  year?: number;
  description?: string;
};

export async function saveCustomAiring(input: CustomAiringInput) {
  const response = await fetch("/api/anime/airing/custom", {
    method: input.id ? "PATCH" : "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(input),
  });
  return readJson<{ ok: boolean; id: number; created?: boolean; updated?: boolean }>(response);
}

export async function removeCustomAiring(id: number) {
  const response = await fetch(`/api/anime/airing/custom?id=${id}`, {
    method: "DELETE",
    headers: { accept: "application/json" },
  });
  return readJson<{ ok: boolean; id: number }>(response);
}
