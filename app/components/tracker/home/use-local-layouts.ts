import { useEffect, useRef, useState } from "react";
import type { LayoutMode } from "../../../lib/tracker-types";

export function useLocalLayouts() {
  const [acgLayout, setAcgLayout] = useState<LayoutMode>("grid");
  const [musicLayout, setMusicLayout] = useState<LayoutMode>("grid");
  const [deviceLayout, setDeviceLayout] = useState<LayoutMode>("grid");
  const layoutPreferencesLoaded = useRef(false);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        const savedAcgLayout = window.localStorage.getItem("yuexiaji:acg-layout");
        const savedMusicLayout = window.localStorage.getItem("yuexiaji:music-layout");
        const savedDeviceLayout = window.localStorage.getItem("yuexiaji:device-layout");
        if (savedAcgLayout === "grid" || savedAcgLayout === "list") setAcgLayout(savedAcgLayout);
        if (savedMusicLayout === "grid" || savedMusicLayout === "list") setMusicLayout(savedMusicLayout);
        if (savedDeviceLayout === "grid" || savedDeviceLayout === "list") setDeviceLayout(savedDeviceLayout);
      } catch {
        // Local storage can be unavailable in privacy-restricted browsers.
      } finally {
        layoutPreferencesLoaded.current = true;
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!layoutPreferencesLoaded.current) return;
    try {
      window.localStorage.setItem("yuexiaji:acg-layout", acgLayout);
    } catch {
      /* ignore storage errors */
    }
  }, [acgLayout]);

  useEffect(() => {
    if (!layoutPreferencesLoaded.current) return;
    try {
      window.localStorage.setItem("yuexiaji:music-layout", musicLayout);
    } catch {
      /* ignore storage errors */
    }
  }, [musicLayout]);

  useEffect(() => {
    if (!layoutPreferencesLoaded.current) return;
    try {
      window.localStorage.setItem("yuexiaji:device-layout", deviceLayout);
    } catch {
      /* ignore storage errors */
    }
  }, [deviceLayout]);

  return { acgLayout, setAcgLayout, musicLayout, setMusicLayout, deviceLayout, setDeviceLayout };
}
