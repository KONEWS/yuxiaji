import { useMemo, useState } from "react";
import { collectionResults } from "../../../lib/collection-number";
import type { Device } from "../../../lib/tracker-types";
import type { Preferences } from "./use-preferences";
import type { Navigation } from "./use-library-navigation";

export function useDeviceFilters(
  devices: Device[],
  { deviceCategories, deviceSubCategories }: Preferences,
  { search }: Navigation,
) {
  const normalizedListQuery = search.text;
  const [deviceCategoryTab, setDeviceCategoryTab] = useState<Device["category"] | "all">("all");
  const [deviceSubCategory, setDeviceSubCategory] = useState("all");
  const [deviceStatusTab, setDeviceStatusTab] = useState<Device["status"] | "all">("all");
  const { activeDeviceCount, totalInvestment, categoryCounts } = useMemo(() => {
    let activeDeviceCount = 0;
    let totalInvestment = 0;
    const categoryCounts = new Map<string, number>();
    for (const device of devices) {
      if (device.status === "active") activeDeviceCount++;
      totalInvestment += device.price || 0;
      categoryCounts.set(device.category, (categoryCounts.get(device.category) || 0) + 1);
    }
    return { activeDeviceCount, totalInvestment, categoryCounts };
  }, [devices]);
  const deviceResults = useMemo(
    () =>
      collectionResults(devices, search, () =>
        devices.filter((device) => {
          if (deviceCategoryTab !== "all" && device.category !== deviceCategoryTab) return false;
          if (deviceSubCategory !== "all" && device.subCategory !== deviceSubCategory) return false;
          if (deviceStatusTab !== "all" && device.status !== deviceStatusTab) return false;
          return (
            !normalizedListQuery ||
            `${device.name} ${device.subCategory} ${device.tags.join(" ")}`
              .toLowerCase()
              .includes(normalizedListQuery)
          );
        }),
      ),
    [devices, search, deviceCategoryTab, deviceSubCategory, deviceStatusTab, normalizedListQuery],
  );
  const visibleDevices = deviceResults.items;
  const visibleDeviceSubCategories = useMemo(() => {
    const configured =
      deviceCategoryTab === "all"
        ? deviceCategories.flatMap((category) => category.subCategories)
        : deviceSubCategories[deviceCategoryTab] || [];
    const inUse = devices
      .filter((device) => deviceCategoryTab === "all" || device.category === deviceCategoryTab)
      .map((device) => device.subCategory)
      .filter(Boolean);
    return Array.from(new Set([...configured, ...inUse]));
  }, [deviceCategoryTab, deviceCategories, deviceSubCategories, devices]);
  const clearFilters = () => {
    setDeviceCategoryTab("all");
    setDeviceSubCategory("all");
    setDeviceStatusTab("all");
  };

  return {
    byNumber: deviceResults.byNumber,
    clearFilters,
    controls: {
      pageSignature: JSON.stringify([deviceCategoryTab, deviceStatusTab, deviceSubCategory, search]),
      categoryCounts,
      visibleDevices,
      activeCount: activeDeviceCount,
      totalInvestment,
      categoryTab: deviceCategoryTab,
      setCategoryTab: setDeviceCategoryTab,
      statusTab: deviceStatusTab,
      setStatusTab: setDeviceStatusTab,
      visibleSubCategories: visibleDeviceSubCategories,
      subCategory: deviceSubCategory,
      setSubCategory: setDeviceSubCategory,
    },
  };
}
