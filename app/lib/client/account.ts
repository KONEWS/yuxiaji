import { ClientApiError } from "./http.ts";

/** Keep the account-specific error message for unreadable or empty error bodies. */
export async function requestAccount(path: string, init?: RequestInit) {
  const response = await fetch(path, init);
  const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    const error = typeof payload.error === "string" ? payload.error : "请求失败";
    const details = typeof payload.details === "string" ? payload.details : "";
    throw new ClientApiError([error, details].filter(Boolean).join("："), response.status);
  }
  return payload;
}
