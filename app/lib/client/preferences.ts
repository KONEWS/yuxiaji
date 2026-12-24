import type { BackgroundTransform } from "../cover-framing";
import type { SyncSettings } from "../constants";
import { readJson } from "./http";

export type TrackerStatePayload = {
  collections?: string[];
  bangumiSyncTypes?: string[];
  syncSettings?: SyncSettings;
  mediaOrder?: string[];
  deviceSubCategories?: Record<string, string[]>;
  deviceCategoryLabels?: Record<string, string>;
  visualSubtypeLabels?: Record<string, string>;
  videoSubtypeLabels?: Record<string, string>;
  avatarImage?: string;
  font: string;
  softness: number;
  backgroundVersion: number;
  backgroundTransform: BackgroundTransform;
  primaryColor: string;
  accentColor: string;
  titleMode: string;
};

export async function loadTrackerState<T>(signal?: AbortSignal) {
  const response = await fetch("/api/state", {
    signal,
    headers: { accept: "application/json" },
    cache: "no-store",
  });
  const payload = await readJson<{ state: T | null }>(response);
  return payload.state;
}

export async function saveTrackerState(state: Partial<TrackerStatePayload>) {
  const response = await fetch("/api/state", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(state),
  });
  return readJson<{ ok: boolean }>(response);
}

export async function uploadCustomBackground(file: File) {
  const form = new FormData();
  form.append("background", file);
  const response = await fetch("/api/background", { method: "POST", body: form });
  return readJson<{ ok: boolean; version: number }>(response);
}

export async function uploadAvatar(file: File) {
  const form = new FormData();
  form.append("avatar", file);
  const response = await fetch("/api/avatar", { method: "POST", body: form });
  return readJson<{ ok: boolean; url: string }>(response);
}

export function customBackgroundUrl(version: number) {
  return `/api/background?v=${version}`;
}
