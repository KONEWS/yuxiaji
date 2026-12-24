// @ts-expect-error Node loads the source TypeScript directly.
import { clampCoverOffset, clampCoverPosition, clampCoverZoom } from "./cover-framing.ts";

export const DEVICE_STATUSES = ["active", "backup", "retired"];
const CURRENCIES = ["CNY"];
export const CATEGORY_PATTERN = /^[a-z][a-z0-9_-]{0,39}$/i;

function normalizeCategory(value: unknown) {
  const category = typeof value === "string" ? value.trim().slice(0, 40) : "";
  return CATEGORY_PATTERN.test(category) ? category : "audio";
}

export function parseTags(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((item) => (typeof item === "string" || typeof item === "number") ? String(item).trim() : "").filter(Boolean).slice(0, 12);
  }
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parseTags(parsed);
    } catch {
      // 逗号分隔的字符串
    }
    return value.split(/[,，、\s]+/).map((item) => item.trim()).filter(Boolean).slice(0, 12);
  }
  return [];
}

export function deviceWriteFields(body: Record<string, unknown>) {
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 80) : "";
  const category = normalizeCategory(body.category);
  const subCategory = typeof body.subCategory === "string" ? body.subCategory.trim().slice(0, 30) : "";
  const status = DEVICE_STATUSES.includes(body.status as string) ? body.status as string : "active";
  const currency = CURRENCIES.includes(body.currency as string) ? body.currency as string : "CNY";
  const price = body.price === null || body.price === undefined || typeof body.price === "string" && !body.price.trim()
    ? NaN : Number(body.price);
  const purchaseDate = typeof body.purchaseDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.purchaseDate) ? body.purchaseDate : null;
  const receiptImage = typeof body.receiptImage === "string" ? body.receiptImage.trim().slice(0, 500) : "";
  const coverImage = typeof body.coverImage === "string" ? body.coverImage.trim().slice(0, 500) : "";
  const rating = Number(body.rating);
  const review = typeof body.review === "string" ? body.review.trim().slice(0, 2000) : "";
  return {
    name: name || "未命名设备",
    category,
    subCategory,
    status,
    price: Number.isFinite(price) && price >= 0 ? Math.round(price * 100) / 100 : null,
    currency,
    purchaseDate,
    receiptImage,
    coverImage,
    coverPositionX: clampCoverPosition(body.coverPositionX),
    coverPositionY: clampCoverPosition(body.coverPositionY),
    coverZoom: clampCoverZoom(body.coverZoom),
    coverOffsetX: clampCoverOffset(body.coverOffsetX),
    coverOffsetY: clampCoverOffset(body.coverOffsetY),
    tags: parseTags(body.tags),
    rating: Number.isInteger(rating) && rating >= 1 && rating <= 10 ? rating : null,
    review,
  };
}
