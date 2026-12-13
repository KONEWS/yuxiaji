"use client";

import { useSyncExternalStore } from "react";
import { SegmentedControl } from "./ui";

type Theme = "yuehua" | "ziye";
function currentTheme(): Theme {
  return document.documentElement.dataset.theme === "ziye" ? "ziye" : "yuehua";
}

function subscribe(onChange: () => void) {
  window.addEventListener("yuexiaji:theme", onChange);
  return () => window.removeEventListener("yuexiaji:theme", onChange);
}

function useTheme() {
  return useSyncExternalStore(subscribe, currentTheme, (): Theme => "yuehua");
}

function selectTheme(value: Theme) {
  if (currentTheme() === value) return;
  function applyTheme() {
    document.documentElement.dataset.theme = value;
    window.dispatchEvent(new Event("yuexiaji:theme"));
  }

  try { localStorage.setItem("yuexiaji:theme", value); } catch { /* Keep the selection for this page. */ }
  // Crossfade the whole viewport so text, glass and gradients change together.
  if (typeof document.startViewTransition === "function" && window.matchMedia("(prefers-reduced-motion: no-preference)").matches) {
    document.startViewTransition(applyTheme);
  } else {
    applyTheme();
  }
}

export function MoonThemeButton() {
  const dark = useTheme() === "ziye";
  const label = dark ? "切换到月华（浅色）" : "切换到紫夜（灰紫色）";
  return <button type="button" className="brand moon-brand" aria-label={label} title={label}
    onClick={() => selectTheme(dark ? "yuehua" : "ziye")}>
    <svg className="moon-mark" viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <defs>
        <radialGradient id="yuehua-moon" cx=".35" cy=".3" r=".75">
          <stop stopColor="#ffffff" /><stop offset=".6" stopColor="#f3f5ff" /><stop offset="1" stopColor="#b5d4f4" />
        </radialGradient>
        <mask id="moon-phase" maskUnits="userSpaceOnUse" x="0" y="0" width="32" height="32">
          <rect width="32" height="32" fill="white" />
          <circle className="moon-shadow" cx="21" cy="11" r="10.8" fill="black" />
        </mask>
      </defs>
      <g mask="url(#moon-phase)">
        <circle cx="16" cy="16" r="11.5" fill="url(#yuehua-moon)" stroke="#b5cae9" strokeWidth=".5" />
        <g fill="#a1b3ce" opacity=".18">
          <circle cx="12" cy="12" r="2.6" /><circle cx="20" cy="18" r="3.4" /><circle cx="12.5" cy="22" r="1.7" />
        </g>
      </g>
    </svg>
  </button>;
}

export function ThemeSelector() {
  const theme = useTheme();
  return <section className="settings-section">
    <div className="settings-label"><b>界面主题</b><span>仅此浏览器</span></div>
    <SegmentedControl className="theme-options" label="界面主题" value={theme} onChange={selectTheme} options={[
      { value: "yuehua", label: <><i aria-hidden="true" /><b>月华</b>浅色</> },
      { value: "ziye", label: <><i aria-hidden="true" /><b>紫夜</b>灰紫</> },
    ]} />
  </section>;
}
