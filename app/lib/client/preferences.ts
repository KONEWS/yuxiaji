import type { BackgroundTransform } from "../cover-framing";
import type { SyncSettings } from "../constants";
import { validTagAliasSnapshot, type TagAliases, type TagAliasSnapshot } from "../tag-aliases";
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

export async function loadTrackerState<T extends object>(signal?: AbortSignal) {
  const response = await fetch("/api/state", {
    signal,
    headers: { accept: "application/json" },
    cache: "no-store",
  });
  const { state, tagAliasesRevision } = await readJson<{ state: T | null; tagAliasesRevision: string }>(response);
  const snapshot = state === null ? { tagAliases: null, tagAliasesRevision } : { ...state, tagAliasesRevision };
  if (!validTagAliasSnapshot(snapshot)) throw new Error("偏好设置版本无效，请刷新后重试。");
  return snapshot as Partial<T> & TagAliasSnapshot;
}

type AliasWrite = { tagAliases: TagAliases; expectedTagAliasesRevision: string; clearTagAliases?: true };
export async function saveTrackerState(state: Partial<TrackerStatePayload> | AliasWrite, signal?: AbortSignal) {
  const response = await fetch("/api/state", {
    method: "POST",
    signal,
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(state),
  });
  return readJson<{ ok: boolean; tagAliasesRevision?: string }>(response);
}

export async function saveTagAliases(tagAliases: TagAliases, expectedTagAliasesRevision: string, signal: AbortSignal) {
  const result = await saveTrackerState({
    tagAliases, expectedTagAliasesRevision, ...(!Object.keys(tagAliases).length ? { clearTagAliases: true } : {}),
  }, signal);
  const snapshot = { tagAliases, tagAliasesRevision: result.tagAliasesRevision };
  if (!result.ok || !validTagAliasSnapshot(snapshot)) throw new Error("服务器未确认标签别名，请刷新核对。");
  return snapshot;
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
