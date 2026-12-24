import type { DeviceCategoryId, DeviceStatus } from "../constants";
import { readJson } from "./http.ts";

export type DevicePayload = {
  expectedUpdatedAt?: number;
  idempotencyKey?: string;
  id?: number;
  name: string;
  category: DeviceCategoryId;
  subCategory: string;
  status: DeviceStatus;
  price?: number | null;
  currency?: string;
  purchaseDate?: string | null;
  receiptImage?: string;
  coverImage?: string;
  coverPositionX?: number;
  coverPositionY?: number;
  coverZoom?: number;
  coverOffsetX?: number;
  coverOffsetY?: number;
  tags: string[];
  rating?: number | null;
  review?: string;
};

export type DeviceWritePayload =
  | DevicePayload
  | (Partial<DevicePayload> & { id: number; expectedUpdatedAt: number });
export type SavedDevice = DevicePayload & { id: number; updatedAt?: number | string };

export type DeviceListPayload = {
  devices: SavedDevice[];
  stats: { count: number; active: number; totalInvestment: number };
};

export async function loadDevices(
  params: { category?: string; subCategory?: string; status?: string } = {},
  signal?: AbortSignal,
) {
  const query = new URLSearchParams();
  if (params.category) query.set("category", params.category);
  if (params.subCategory) query.set("subCategory", params.subCategory);
  if (params.status) query.set("status", params.status);
  const response = await fetch(`/api/devices?${query.toString()}`, {
    signal,
    headers: { accept: "application/json" },
    cache: "no-store",
  });
  return readJson<DeviceListPayload>(response);
}

export async function saveDevice(device: DeviceWritePayload) {
  const response = await fetch("/api/devices", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(device),
  });
  return readJson<{ ok: boolean; device: SavedDevice }>(response);
}

export async function removeDevice(id: number) {
  const response = await fetch(`/api/devices?id=${id}`, {
    method: "DELETE",
    headers: { accept: "application/json" },
  });
  return readJson<{ ok: boolean }>(response);
}

export async function uploadDeviceAsset(file: File, purpose: "receipt" | "cover") {
  const form = new FormData();
  form.append("image", file);
  form.append("purpose", purpose);
  const response = await fetch("/api/device-assets", { method: "POST", body: form });
  return readJson<{ ok: boolean; url: string }>(response);
}
