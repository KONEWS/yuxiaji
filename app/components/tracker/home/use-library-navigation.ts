import { useDeferredValue, useEffect, useMemo, useState } from "react";
import { libraryLocation } from "../../../lib/library-location";
import { collectionQuery } from "../../../lib/collection-number";
import type { MediaType, SortMode, Status, View } from "../../../lib/tracker-types";

export type Navigation = ReturnType<typeof useLibraryNavigation>;

export function useLibraryNavigation() {
  const [activeStatus, setActiveStatus] = useState<Status | "all">("watching");
  const [activeMedia, setActiveMedia] = useState<MediaType | "all">("all");
  const [includeStandaloneMedia, setIncludeStandaloneMedia] = useState(false);
  const [selectedSort, setSortMode] = useState<SortMode>("newest");
  const [activeCollection, setActiveCollection] = useState("all");
  const [listQuery, setListQuery] = useState("");
  const deferredListQuery = useDeferredValue(listQuery);
  const [selectedView, setSelectedView] = useState<View>("acg");
  const search = useMemo(
    () => collectionQuery(deferredListQuery, selectedView),
    [deferredListQuery, selectedView],
  );
  const activeView = search.view;
  const setActiveView = (view: View) => {
    if (search.exact) setListQuery("");
    setSelectedView(view);
  };
  const [locationReady, setLocationReady] = useState(false);
  useEffect(() => {
    // A reload mounts the library without a drawer. Preserve the router's other fields.
    if (history.state?.libraryDetail !== undefined) {
      const state = { ...history.state };
      delete state.libraryDetail;
      history.replaceState(state, "", location.href);
    }
    const start = libraryLocation(location.search);
    const timer = setTimeout(() => {
      setSelectedView(start.view);
      setActiveMedia(start.media);
      setActiveStatus(start.status);
      setActiveCollection(start.collection);
      setIncludeStandaloneMedia(start.standalone);
      setSortMode(start.sort);
      setLocationReady(true);
    }, 0);
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => {
    if (!locationReady) return;
    const url = new URL(location.href);
    const params = url.searchParams;
    // Do not put search words, storage paths or private links in browser history.
    const defaults = libraryLocation("");
    const state = {
      view: selectedView,
      media: activeMedia,
      status: activeStatus,
      collection: activeCollection,
      sort: selectedSort,
    };
    for (const [name, value] of Object.entries(state)) {
      if (value === defaults[name as keyof typeof state]) params.delete(name);
      else params.set(name, value);
    }
    if (includeStandaloneMedia) params.set("standalone", "1");
    else params.delete("standalone");
    if (url.href !== location.href) {
      params.delete("page");
      history.replaceState(history.state, "", url);
    }
  }, [
    locationReady,
    selectedView,
    activeMedia,
    activeStatus,
    activeCollection,
    selectedSort,
    includeStandaloneMedia,
  ]);

  return {
    activeStatus,
    setActiveStatus,
    activeMedia,
    setActiveMedia,
    includeStandaloneMedia,
    setIncludeStandaloneMedia,
    selectedSort,
    setSortMode,
    activeCollection,
    setActiveCollection,
    listQuery,
    setListQuery,
    search,
    activeView,
    setActiveView,
    locationReady,
  };
}
