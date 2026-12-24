import type { Device, DeviceForm } from "../tracker-types";
import { clampCoverOffset, clampCoverPosition, clampCoverZoom, defaultCoverFraming } from "../cover-framing.ts";
import { DEVICE_STATUSES, type DeviceCategoryId } from "../constants.ts";
import type { DevicePayload } from "./devices";

export function normalizeDevice(
  item: Omit<Partial<Device>, "updatedAt"> & { id: number; updatedAt?: number | string },
): Device {
  const parsedRating = item.rating == null ? null : Number(item.rating);
  const parsedUpdatedAt =
    item.updatedAt == null
      ? NaN
      : typeof item.updatedAt === "number"
        ? item.updatedAt
        : Date.parse(String(item.updatedAt));
  return {
    id: Number(item.id),
    name: item.name || "未命名设备",
    category: typeof item.category === "string" && item.category.trim() ? item.category.trim() : "audio",
    subCategory: item.subCategory || "",
    status: DEVICE_STATUSES.some((status) => status.id === item.status) ? item.status! : "active",
    price:
      typeof item.price === "number" && Number.isFinite(item.price)
        ? item.price
        : item.price != null
          ? Number(item.price) || null
          : null,
    currency: item.currency || "CNY",
    purchaseDate: item.purchaseDate || null,
    receiptImage: item.receiptImage || "",
    coverImage: item.coverImage || "",
    coverPositionX: clampCoverPosition(item.coverPositionX),
    coverPositionY: clampCoverPosition(item.coverPositionY),
    coverZoom: clampCoverZoom(item.coverZoom),
    coverOffsetX: clampCoverOffset(item.coverOffsetX),
    coverOffsetY: clampCoverOffset(item.coverOffsetY),
    tags: Array.isArray(item.tags) ? item.tags.map((tag) => String(tag)).filter(Boolean) : [],
    rating:
      parsedRating !== null && Number.isInteger(parsedRating) && parsedRating >= 1 && parsedRating <= 10
        ? parsedRating
        : null,
    review: item.review || "",
    updatedAt: Number.isFinite(parsedUpdatedAt) ? parsedUpdatedAt : Date.now(),
  };
}

export function formForDevice(device: Device | null, defaultCategory: DeviceCategoryId): DeviceForm {
  return device
    ? {
        name: device.name,
        category: device.category,
        subCategory: device.subCategory,
        status: device.status,
        price: device.price != null ? String(device.price) : "",
        purchaseDate: device.purchaseDate || "",
        receiptImage: device.receiptImage,
        coverImage: device.coverImage,
        tags: device.tags.join("，"),
        coverPositionX: device.coverPositionX,
        coverPositionY: device.coverPositionY,
        coverZoom: device.coverZoom,
        coverOffsetX: device.coverOffsetX,
        coverOffsetY: device.coverOffsetY,
        rating: device.rating != null ? String(device.rating) : "",
        review: device.review,
      }
    : {
        name: "",
        category: defaultCategory,
        subCategory: "",
        status: "active",
        price: "",
        purchaseDate: "",
        receiptImage: "",
        coverImage: "",
        ...defaultCoverFraming,
        tags: "",
        rating: "",
        review: "",
      };
}

export function devicePayload(deviceForm: DeviceForm, deviceDraft: Device | null): DevicePayload {
  if (!deviceForm.name.trim()) throw new Error("请填写设备名称");
  return {
    id: deviceDraft?.id,
    expectedUpdatedAt: deviceDraft?.updatedAt,
    name: deviceForm.name.trim(),
    category: deviceForm.category,
    subCategory: deviceForm.subCategory,
    status: deviceForm.status,
    price:
      deviceForm.price !== "" && Number.isFinite(Number(deviceForm.price))
        ? Math.max(0, Math.round(Number(deviceForm.price) * 100) / 100)
        : null,
    currency: "CNY",
    purchaseDate: deviceForm.purchaseDate || null,
    receiptImage: deviceForm.receiptImage.trim(),
    coverImage: deviceForm.coverImage.trim(),
    coverPositionX: deviceForm.coverPositionX,
    coverPositionY: deviceForm.coverPositionY,
    coverZoom: deviceForm.coverZoom,
    coverOffsetX: deviceForm.coverOffsetX,
    coverOffsetY: deviceForm.coverOffsetY,
    tags:
      deviceDraft && deviceForm.tags === deviceDraft.tags.join("，")
        ? deviceDraft.tags
        : deviceForm.tags
            .split(/[,，、\n]+/)
            .map((tag) => tag.trim())
            .filter(Boolean)
            .slice(0, 12),
    rating:
      deviceForm.rating !== "" && Number.isInteger(Number(deviceForm.rating))
        ? Math.min(10, Math.max(1, Number(deviceForm.rating)))
        : null,
    review: deviceForm.review.trim(),
  };
}
