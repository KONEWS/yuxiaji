"use client";

import { memo, useMemo, useState } from "react";
import { week } from "../../../lib/anime-airing-time";
import { calendarEntries } from "../../../lib/calendar-tracking";
import type { AiringSchedule, Anime, CalendarDay, CalendarEntry, WeekDay } from "../../../lib/tracker-types";
import { CalendarPoster } from "../common";

export const WeeklyCalendar = memo(function WeeklyCalendar({
  open,
  toggle,
  titleMode,
  airingSchedules,
  anime,
}: {
  open: (day: CalendarDay) => void;
  toggle: (item: CalendarEntry) => void;
  titleMode: string;
  airingSchedules: AiringSchedule[];
  anime: Anime[];
}) {
  const [activeDay, setActiveDay] = useState<WeekDay>(
    () => week[(new Date(Date.now() + 8 * 3600_000).getUTCDay() + 6) % 7],
  );
  const mini = useMemo(
    () => calendarEntries(airingSchedules, anime, activeDay, 5),
    [activeDay, airingSchedules, anime],
  );
  return (
    <aside className="schedule-panel">
      <div className="schedule-title">
        <div>
          <p>星期{activeDay}</p>
          <h2>放送更新</h2>
        </div>
        <button onClick={() => open("all")}>
          查看全部 <span>→</span>
        </button>
      </div>
      <div className="week-strip">
        {week.map((day) => (
          <button
            key={day}
            className={day === activeDay ? "active" : ""}
            onClick={() => setActiveDay(day)}
            aria-pressed={day === activeDay}
          >
            <b>{day}</b>
          </button>
        ))}
      </div>
      <div className="schedule-list">
        {mini.map((item) => (
          <div
            key={`${item.source}:${item.subjectId ?? item.title}:${item.day}`}
            className={`schedule-row ${item.followed ? "current" : ""}`}
          >
            <button className="schedule-open" onClick={() => open(activeDay)}>
              <CalendarPoster item={item} />
              <span>
                <b>{titleMode === "jp" && item.jp ? item.jp : item.title}</b>
                <small>{item.meta}</small>
              </span>
            </button>
            <button
              className="schedule-add"
              onClick={() => toggle(item)}
              aria-label={item.followed ? `取消追更${item.title}` : `追番${item.title}`}
              title={item.followed ? "再次点击取消追更" : "加入追更"}
            >
              {item.followed ? "✓" : "＋"}
            </button>
          </div>
        ))}
      </div>
    </aside>
  );
});
