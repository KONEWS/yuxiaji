import { useEffect } from "react";
import { collectionNumber } from "../../../lib/collection-number";
import type { LibraryData } from "./use-library-data";
import { useLibraryNavigation } from "./use-library-navigation";
import { useMediaFilters } from "./use-media-filters";
import { useDeviceFilters } from "./use-device-filters";

export type LibraryFilters = ReturnType<typeof useLibraryFilters>;

export function useLibraryFilters({ anime, devices, preferences }: LibraryData) {
  const navigation = useLibraryNavigation();
  const { search, activeView, setListQuery } = navigation;
  const mediaResults = useMediaFilters(anime, navigation, preferences);
  const deviceResults = useDeviceFilters(devices, preferences, navigation);
  const byNumber = activeView === "acg" ? mediaResults.byNumber : deviceResults.byNumber;
  const matchedNumber = byNumber && search.id !== undefined ? collectionNumber(search.id, activeView) : "";
  const numberSearch = matchedNumber ? { number: matchedNumber, clear: () => setListQuery("") } : undefined;
  useEffect(() => {
    if (matchedNumber) window.scrollTo({ top: 0, behavior: "instant" });
  }, [matchedNumber]);

  return {
    navigation,
    numberSearch,
    searchingLibrary: mediaResults.searchingLibrary,
    activeMediaCounts: mediaResults.activeMediaCounts,
    media: mediaResults.controls,
    devices: deviceResults.controls,
    clearDeviceFilters: deviceResults.clearFilters,
  };
}
