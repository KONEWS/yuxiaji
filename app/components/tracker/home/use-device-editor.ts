import { useRef, useState } from "react";
import { loadDevices, removeDevice, saveDevice } from "../../../lib/client/devices";
import {
  deviceCategoriesForPreferences,
  normalizeDeviceCategoryLabels,
  type DeviceCategoryId,
  type DeviceCategoryLabels,
  type DeviceSubCategoryMap,
} from "../../../lib/constants";
import { collectionNumber } from "../../../lib/collection-number";
import { DeviceDraftWriter } from "../../../lib/client-save-state";
import type { Device } from "../../../lib/tracker-types";
import { normalizeDevice, devicePayload, formForDevice } from "../../../lib/client/device-form";
import type { Notify } from "./use-toast";
import type { LibraryData } from "./use-library-data";
import type { LibraryFilters } from "./use-library-filters";
import type { DialogState } from "./use-dialog-state";

export type DeviceEditor = ReturnType<typeof useDeviceEditor>;

export function useDeviceEditor(
  library: LibraryData,
  dialogs: DialogState,
  { devices }: LibraryFilters,
  setToast: Notify,
) {
  const { devicesPersistable, setDevices, preferences } = library;
  const { deviceCategories, setDeviceCategoryLabels, setDeviceSubCategories } = preferences;
  const {
    categoryTab: deviceCategoryTab,
    subCategory: deviceSubCategory,
    setCategoryTab: setDeviceCategoryTab,
    setSubCategory: setDeviceSubCategory,
  } = devices;
  const { setModal, closeSecondary, setDeviceForm, deviceForm, setReceiptPreview } = dialogs;
  const deviceDraftWriter = useRef(new DeviceDraftWriter());
  const deviceDeletes = useRef(new Set<number>());
  const [deviceCategoryManagerTab, setDeviceCategoryManagerTab] = useState<DeviceCategoryId>("audio");
  const [deviceDraft, setDeviceDraft] = useState<Device | null>(null);
  const openDeviceEditor = (device: Device | null) => {
    deviceDraftWriter.current = new DeviceDraftWriter();
    setDeviceDraft(device);
    setDeviceForm(formForDevice(device, deviceCategories[0]?.id || "audio"));
    setModal("device");
  };
  const openDeviceCategoryManager = () => {
    setDeviceCategoryManagerTab(
      deviceCategoryTab === "all" ? deviceCategories[0]?.id || "audio" : deviceCategoryTab,
    );
    setModal("device_categories");
  };
  const submitDevice = async () => {
    if (!deviceForm) return;
    if (!devicesPersistable) throw new Error("请等待藏品读取成功后再保存；读取失败时请重新加载。");
    const isNew = !deviceDraft;
    const requested = devicePayload(deviceForm, deviceDraft);
    const saved = normalizeDevice(
      await deviceDraftWriter.current.save(requested, saveDevice, async (id) =>
        (await loadDevices()).devices.find((device) => device.id === id),
      ),
    );
    setDevices((items) =>
      items.some((item) => item.id === saved.id)
        ? items.map((item) => (item.id === saved.id ? saved : item))
        : [saved, ...items],
    );
    closeSecondary();
    setToast(isNew ? `设备已加入藏品库 · ${collectionNumber(saved.id, "devices")}` : "设备信息已更新");
  };
  const deleteDevice = async (id: number) => {
    if (!devicesPersistable) {
      setToast("请等待藏品读取成功后再删除；读取失败时请重新加载。");
      return;
    }
    if (deviceDeletes.current.has(id)) return;
    deviceDeletes.current.add(id);
    try {
      await removeDevice(id);
      setDevices((items) => items.filter((item) => item.id !== id));
      setToast("设备已移出藏品库");
    } catch (error) {
      setToast(error instanceof Error ? `删除未确认：${error.message}` : "设备删除失败，请核对云端后重试");
    } finally {
      deviceDeletes.current.delete(id);
    }
  };
  const openReceipt = (device: Device) => {
    setReceiptPreview(device);
    setModal("receipt");
  };
  const saveCategories = (value: DeviceSubCategoryMap, labels: DeviceCategoryLabels) => {
    const nextLabels = normalizeDeviceCategoryLabels(labels);
    const nextCategories = deviceCategoriesForPreferences(nextLabels, value);
    setDeviceSubCategories(value);
    setDeviceCategoryLabels(nextLabels);
    if (deviceCategoryTab !== "all" && !nextCategories.some((category) => category.id === deviceCategoryTab))
      setDeviceCategoryTab("all");
    if (deviceCategoryManagerTab && !nextCategories.some((category) => category.id === deviceCategoryManagerTab))
      setDeviceCategoryManagerTab(nextCategories[0]?.id || "audio");
    if (deviceSubCategory !== "all" && !Object.values(value).flat().includes(deviceSubCategory))
      setDeviceSubCategory("all");
    closeSecondary();
    setToast("设备分类名称与子类顺序已保存");
  };

  return {
    deviceDraft,
    deviceCategoryManagerTab,
    submitDevice,
    saveCategories,
    controls: {
      openEditor: openDeviceEditor,
      openCategoryManager: openDeviceCategoryManager,
      onReceipt: openReceipt,
      onDelete: deleteDevice,
    },
  };
}
