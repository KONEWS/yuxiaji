export class ClientApiError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function readJson<T>(response: Response): Promise<T> {
  const payload = (await response.json()) as T & { error?: string; details?: string; code?: string };
  if (!response.ok)
    throw new ClientApiError(
      [payload.error, payload.details].filter(Boolean).join("：") || `请求失败：${response.status}`,
      response.status,
      payload.code,
    );
  return payload;
}
