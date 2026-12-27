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

function MoonLandscape({ night }: { night: boolean }) {
  const id = night ? "night" : "dawn";
  return <svg className="moon-landscape" viewBox="0 0 300 114" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
    <defs>
      <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
        <stop stopColor={night ? "#393455" : "#9fc7ed"} />
        <stop offset=".76" stopColor={night ? "#9886b7" : "#fbe8f3"} />
        <stop offset="1" stopColor={night ? "#504972" : "#9ca7d7"} />
      </linearGradient>
      <radialGradient id={id + "-halo"}>
        <stop stopColor="white" stopOpacity=".55" /><stop offset="1" stopColor="white" stopOpacity="0" />
      </radialGradient>
    </defs>
    <path fill={`url(#${id})`} d="M0 0h300v114H0z" />
    <circle cx="188" cy="40" r="55" fill={`url(#${id}-halo)`} opacity={night ? .45 : .9} />
    {night ? <>
      <path fill="#fffbea" d="M188 23a17 17 0 1 0 16 23 16 16 0 0 1-16-23Z" />
      {Array.from({length: 30}, (_, i) => <circle key={i} fill="white" opacity=".8" cx={(i*97)%294} cy={8+(i*i*13)%54} r={i%4 ? .55 : 1} />)}
    </> : <circle cx="188" cy="40" r="17" fill="#fffefa" />}
    <path fill={night ? "#716594" : "#c3bddd"} d="M0 61 48 44 63 51 72 49 121 71 158 58 190 74 229 54 245 59 288 39 300 43V84H0Z" />
    <path fill={night ? "#554c78" : "#9fa8cf"} d="M0 45 30 57 42 55 83 73 110 69 165 85H0ZM195 85l42-18 9 3 54-26v41Z" />
    <path fill="white" opacity=".19" d="M0 84h300v30H0z" />
    <path stroke="white" opacity=".54" d="M163 87h48m-41 3h20m-14 4h29m-24 4h12m-25 5h27m-14 6h20M65 90h58m100 2h44" />
    <path fill={night ? "#3c365c" : "#7b8cb8"} d="M0 67 47 81 73 84 93 92 120 95 0 99ZM300 71l-23 9-19 2-15 6-24 2 81 5Z" />
    <path fill={night ? "#2b2946" : "#6679a5"} d="M0 83l26 8 46 10 31 3 32 10H0ZM300 86l-19 5-18 10-40 7-13 6h90Z" />
  </svg>;
}

export function ThemeSelector({ desktop }: { desktop: boolean }) {
  const theme = useTheme();
  if (desktop) return <div className="landscape-options" role="group" aria-label="界面主题">
    {(["yuehua", "ziye"] as const).map(value =>
      <button key={value} type="button" aria-pressed={theme === value} onClick={() => selectTheme(value)}>
        <MoonLandscape night={value === "ziye"} />
        <span>
          {value === "ziye" ? "紫夜" : "月华"}<small>{value === "ziye" ? "深色" : "浅色"}</small>
          <svg className="theme-check" viewBox="0 0 20 20" aria-hidden="true" focusable="false">
            <path d="M5 10l3.4 3.4L15 6.8" />
          </svg>
        </span>
      </button>)}
  </div>;
  return <SegmentedControl className="theme-options" label="界面主题" value={theme} onChange={selectTheme} options={[
      { value: "yuehua", label: <><i aria-hidden="true" /><b>月华</b></> },
      { value: "ziye", label: <><i aria-hidden="true" /><b>紫夜</b></> },
    ]} />;
}
