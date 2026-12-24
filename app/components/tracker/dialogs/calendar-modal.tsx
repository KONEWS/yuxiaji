"use client";

import { useDialogBehavior } from "../use-dialog-behavior";

import { DialogHeading, SegmentedControl } from "../ui";
import { calendarEntries } from "../../../lib/calendar-tracking";
import { useMemo, useState } from "react";
import {
  loadAiringSchedules,
  removeCustomAiring,
  saveCustomAiring,
  syncAiringSchedules,
} from "../../../lib/client/airing";
import { week } from "../../../lib/anime-airing-time";
import type { AiringSchedule, Anime, CalendarDay, CalendarEntry } from "../../../lib/tracker-types";
import { CalendarPoster } from "../common";

const providers = ["bangumi", "anilist", "animeschedule"] as const;
const sourceLabels: Record<string, string> = {
  bangumi: "Bangumi",
  anilist: "AniList",
  animeschedule: "AnimeSchedule",
  custom: "自定义",
};

function sourceName(value: string) {
  return value
    .split("+")
    .map((source) => sourceLabels[source] || source)
    .join(" + ");
}

function CalendarCard({
  item,
  titleMode,
  toggle,
  list,
  editCustom,
}: {
  item: CalendarEntry & { schedule: AiringSchedule };
  titleMode: string;
  toggle: (item: CalendarEntry) => void;
  list: boolean;
  editCustom: (item: AiringSchedule) => void;
}) {
  const follow = <button onClick={() => toggle(item)}>{item.followed ? "取消追更" : "＋ 加入追番"}</button>;
  return (
    <article className={`${list ? "calendar-list-row " : ""}${item.followed ? "followed" : ""}`}>
      <CalendarPoster item={item} />
      <div className={list ? "calendar-list-copy" : undefined}>
        <h4>{titleMode === "jp" && item.jp ? item.jp : item.title}</h4>
        <span className="source-tag">{sourceName(item.source || "bangumi")}</span>
        <small>{item.meta}</small>
        {!list && follow}
      </div>
      {list && (
        <div className="calendar-row-actions">
          {item.source.includes("custom") && <button onClick={() => editCustom(item.schedule)}>编辑放送</button>}
          {follow}
        </div>
      )}
    </article>
  );
}

type CustomAiringDraft = {
  id?: number;
  subjectId: string;
  title: string;
  jpTitle: string;
  weekday: number;
  airTime: string;
  nextEpisode: string;
  nextAirAt: string;
};
const emptyCustomAiring = (): CustomAiringDraft => ({
  subjectId: "",
  title: "",
  jpTitle: "",
  weekday: 1,
  airTime: "",
  nextEpisode: "",
  nextAirAt: "",
});
function localDateTimeInput(value: string | null) {
  if (!value) return "";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

export function CalendarModal({
  initialDay,
  close,
  titleMode,
  anime,
  airingSchedules,
  toggle,
  refreshSchedules,
}: {
  initialDay: CalendarDay;
  close: () => void;
  titleMode: string;
  anime: Anime[];
  airingSchedules: AiringSchedule[];
  toggle: (item: CalendarEntry) => void;
  refreshSchedules: () => Promise<void>;
}) {
  const [activeDay, setActiveDay] = useState<CalendarDay>(initialDay);
  const [onlyMine, setOnlyMine] = useState(false);
  const [hideLong, setHideLong] = useState(false);
  const [source, setSource] = useState("all");
  const [sourceSchedules, setSourceSchedules] = useState<AiringSchedule[]>([]);
  const [sourceBusy, setSourceBusy] = useState("");
  const [sourceMessage, setSourceMessage] = useState("");
  const [syncProgress, setSyncProgress] = useState(0);
  const [customOpen, setCustomOpen] = useState(false);
  const [customDraft, setCustomDraft] = useState<CustomAiringDraft>(emptyCustomAiring);
  const { dialogRef, requestClose } = useDialogBehavior({ close, busy: sourceBusy === "custom" });
  const activeSchedules = source === "all" ? airingSchedules : sourceSchedules;
  async function loadSource(nextSource: string) {
    if (nextSource === "all") return;
    const payload = await loadAiringSchedules({ source: nextSource });
    setSourceSchedules(payload.schedules || []);
  }
  async function selectSource(nextSource: string) {
    setSource(nextSource);
    setSourceBusy("loading");
    setSourceMessage("");
    try {
      await loadSource(nextSource);
    } catch (error) {
      setSourceMessage(error instanceof Error ? error.message : "读取放送来源失败");
    } finally {
      setSourceBusy("");
    }
  }
  async function refreshCalendar() {
    await refreshSchedules();
    await loadSource(source);
  }
  const syncSeason = activeSchedules[0]?.season || airingSchedules[0]?.season;
  const syncYear = activeSchedules[0]?.year || airingSchedules[0]?.year;
  async function syncSource(provider: (typeof providers)[number]) {
    setSourceBusy(provider);
    setSourceMessage("");
    setSyncProgress(0);
    try {
      const result = await syncAiringSchedules({ season: syncSeason, year: syncYear, source: provider }, (value) =>
        setSyncProgress(value.progress),
      );
      await refreshCalendar();
      setSourceMessage(`${sourceLabels[provider]} 同步完成：${result.synced} 条`);
    } catch (error) {
      setSourceMessage(error instanceof Error ? error.message : "放送同步失败");
    } finally {
      setSourceBusy("");
    }
  }
  async function syncAllSources() {
    const completed: string[] = [];
    const failed: string[] = [];
    setSourceBusy("all");
    setSourceMessage("");
    setSyncProgress(0);
    try {
      for (const [index, provider] of providers.entries()) {
        const start = Math.round((index / providers.length) * 100);
        const end = Math.round(((index + 1) / providers.length) * 100);
        setSourceMessage(`正在获取 ${sourceLabels[provider]}…`);
        try {
          const result = await syncAiringSchedules(
            { season: syncSeason, year: syncYear, source: provider },
            (value) => {
              const progress = Math.max(0, Math.min(100, Number(value.progress) || 0));
              setSyncProgress(Math.round(start + ((end - start) * progress) / 100));
            },
          );
          completed.push(`${sourceLabels[provider]} ${result.synced} 条`);
        } catch (error) {
          failed.push(`${sourceLabels[provider]}：${error instanceof Error ? error.message : "同步失败"}`);
        }
      }
      await refreshCalendar();
      setSyncProgress(100);
      setSourceMessage(
        failed.length
          ? `已完成 ${completed.join("、") || "无"}；失败 ${failed.join("；")}`
          : `全部来源获取完成：${completed.join("、")}`,
      );
    } finally {
      setSourceBusy("");
    }
  }
  function editCustom(item: AiringSchedule) {
    const customId = Number(item.metadata?.customScheduleId) || (item.source === "custom" ? item.id : 0);
    setCustomDraft({
      id: customId || undefined,
      subjectId: String(item.subjectId || ""),
      title: item.title,
      jpTitle: item.jpTitle || "",
      weekday: item.weekday,
      airTime: item.airTime || "",
      nextEpisode: item.nextEpisode ? String(item.nextEpisode) : "",
      nextAirAt: localDateTimeInput(item.nextAirAt),
    });
    setCustomOpen(true);
  }
  async function saveCustom() {
    setSourceBusy("custom");
    setSourceMessage("");
    try {
      await saveCustomAiring({
        ...customDraft,
        subjectId: Number(customDraft.subjectId) || undefined,
        nextEpisode: Number(customDraft.nextEpisode) || undefined,
        nextAirAt: customDraft.nextAirAt || undefined,
        season: activeSchedules[0]?.season,
        year: activeSchedules[0]?.year,
      });
      await refreshCalendar();
      setSourceMessage(customDraft.id ? "自定义放送已更新" : "自定义放送已添加");
      setCustomDraft(emptyCustomAiring());
      setCustomOpen(false);
    } catch (error) {
      setSourceMessage(error instanceof Error ? error.message : "保存自定义放送失败");
    } finally {
      setSourceBusy("");
    }
  }
  async function deleteCustom() {
    if (!customDraft.id || !window.confirm("确认删除这条自定义放送吗？")) return;
    setSourceBusy("custom");
    setSourceMessage("");
    try {
      await removeCustomAiring(customDraft.id);
      await refreshCalendar();
      setSourceMessage("自定义放送已删除");
      setCustomDraft(emptyCustomAiring());
      setCustomOpen(false);
    } catch (error) {
      setSourceMessage(error instanceof Error ? error.message : "删除自定义放送失败");
    } finally {
      setSourceBusy("");
    }
  }
  const rows = useMemo(
    () => calendarEntries(activeSchedules, anime, activeDay),
    [activeSchedules, anime, activeDay],
  );
  const visible = rows.filter((item) => (!onlyMine || item.followed) && (!hideLong || !item.long));
  const renderCard = (item: (typeof rows)[number]) => (
    <CalendarCard
      key={`${item.source}:${item.subjectId ?? item.title}:${item.day}`}
      item={item}
      titleMode={titleMode}
      toggle={toggle}
      list={activeDay === "all"}
      editCustom={editCustom}
    />
  );
  const heading = activeDay === "all" ? "整周放送" : `星期${activeDay}`;
  const seasonNames: Record<string, string> = { winter: "冬季", spring: "春季", summer: "夏季", fall: "秋季" };
  const season = syncSeason || "summer";
  const year = syncYear || new Date().getFullYear();
  return (
    <div
      className="overlay calendar-overlay"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) requestClose();
      }}
    >
      <section ref={dialogRef} tabIndex={-1} className="calendar-modal" role="dialog" aria-modal="true" aria-labelledby="calendar-title">
        <DialogHeading
          className="calendar-header"
          eyebrow={`${year} · ${seasonNames[season] || season}`}
          title="本季放送日历"
          id="calendar-title"
          onClose={requestClose}
        />
        <div className="calendar-toolbar">
          <SegmentedControl<CalendarDay>
            className="calendar-tabs"
            label="放送日期"
            value={activeDay}
            onChange={setActiveDay}
            options={[
              { value: "all", label: "整周放送" },
              ...week.map((day) => ({ value: day, label: `星期${day}` })),
            ]}
          />
          <div className="calendar-filters">
            <label className={onlyMine ? "active" : ""}>
              <input type="checkbox" checked={onlyMine} onChange={(event) => setOnlyMine(event.target.checked)} />{" "}
              只看我的追番
            </label>
            <label className={hideLong ? "active" : ""}>
              <input type="checkbox" checked={hideLong} onChange={(event) => setHideLong(event.target.checked)} />{" "}
              隐藏长期连载
            </label>
          </div>
        </div>
        <div className="calendar-source-panel">
          <SegmentedControl
            className="calendar-source-tabs"
            label="放送数据来源"
            value={source}
            disabled={Boolean(sourceBusy)}
            onChange={(id) => void selectSource(id)}
            options={[
              ["all", "全部来源"],
              ["bangumi", "Bangumi 官方"],
              ["anilist", "AniList 补充"],
              ["animeschedule", "AnimeSchedule"],
              ["custom", "用户自定义"],
            ].map(([value, label]) => ({ value, label }))}
          />
          <div className="calendar-source-actions">
            {providers.map((provider) => (
              <button key={provider} disabled={Boolean(sourceBusy)} onClick={() => void syncSource(provider)}>
                {sourceBusy === provider
                  ? `${sourceLabels[provider]} ${syncProgress}%`
                  : `同步 ${sourceLabels[provider]}`}
              </button>
            ))}
            <button
              className="primary"
              disabled={Boolean(sourceBusy)}
              onClick={() => {
                setCustomDraft(emptyCustomAiring());
                setCustomOpen((value) => !value);
              }}
            >
              ＋ 自定义放送
            </button>
            <button className="primary" disabled={Boolean(sourceBusy)} onClick={() => void syncAllSources()}>
              {sourceBusy === "all" ? `一键获取 ${syncProgress}%` : "一键获取全部"}
            </button>
          </div>
        </div>
        {customOpen && (
          <div className="calendar-custom-form">
            <label>
              标题
              <input
                value={customDraft.title}
                onChange={(event) => setCustomDraft({ ...customDraft, title: event.target.value })}
                placeholder="动画名称"
              />
            </label>
            <label>
              日文标题
              <input
                value={customDraft.jpTitle}
                onChange={(event) => setCustomDraft({ ...customDraft, jpTitle: event.target.value })}
                placeholder="可选"
              />
            </label>
            <label>
              Bangumi Subject ID
              <input
                inputMode="numeric"
                value={customDraft.subjectId}
                onChange={(event) => setCustomDraft({ ...customDraft, subjectId: event.target.value })}
                placeholder="用于关联收藏，可选"
              />
            </label>
            <label>
              星期
              <select
                value={customDraft.weekday}
                onChange={(event) => setCustomDraft({ ...customDraft, weekday: Number(event.target.value) })}
              >
                {week.map((day, index) => (
                  <option key={day} value={index + 1}>
                    星期{day}
                  </option>
                ))}
              </select>
            </label>
            <label>
              更新时间
              <input
                type="time"
                value={customDraft.airTime}
                onChange={(event) => setCustomDraft({ ...customDraft, airTime: event.target.value })}
              />
            </label>
            <label>
              下一集
              <input
                inputMode="numeric"
                value={customDraft.nextEpisode}
                onChange={(event) => setCustomDraft({ ...customDraft, nextEpisode: event.target.value })}
                placeholder="集数"
              />
            </label>
            <label>
              下一集时间
              <input
                type="datetime-local"
                value={customDraft.nextAirAt}
                onChange={(event) => setCustomDraft({ ...customDraft, nextAirAt: event.target.value })}
              />
            </label>
            <div className="calendar-custom-actions">
              {customDraft.id && (
                <button className="danger-text" disabled={Boolean(sourceBusy)} onClick={() => void deleteCustom()}>
                  删除
                </button>
              )}
              <button
                disabled={Boolean(sourceBusy)}
                onClick={() => {
                  setCustomOpen(false);
                  setCustomDraft(emptyCustomAiring());
                }}
              >
                取消
              </button>
              <button
                className="primary"
                disabled={Boolean(sourceBusy) || !customDraft.title.trim()}
                onClick={() => void saveCustom()}
              >
                {customDraft.id ? "保存修改" : "添加放送"}
              </button>
            </div>
          </div>
        )}
        {sourceMessage && (
          <p className="calendar-source-message" role="status">
            {sourceMessage}
          </p>
        )}
        <div className="calendar-body">
          <div className="calendar-day-title">
            <div>
              <h3>{heading}</h3>
              <p>当前条件下有 {visible.length} 部动画</p>
            </div>
            <span>{source === "all" ? "Bangumi + AniList + AnimeSchedule + 自定义" : sourceName(source)}</span>
          </div>
          {activeDay === "all" ? (
            <div className="calendar-week-groups">
              {week.map((day) => {
                const items = visible.filter((item) => item.day === day);
                return (
                  <section className="calendar-week-group" key={day}>
                    <header>
                      <h4>星期{day}</h4>
                      <span>{items.length} 部</span>
                    </header>
                    <div>
                      {items.length ? items.map(renderCard) : <p className="calendar-group-empty">当天暂无更新</p>}
                    </div>
                  </section>
                );
              })}
            </div>
          ) : (
            <div className="calendar-grid">
              {visible.map(renderCard)}
              {!visible.length && (
                <div className="calendar-empty">
                  <b>没有符合条件的动画</b>
                  <p>可以切换星期，或取消一个筛选条件。</p>
                </div>
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
