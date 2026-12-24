"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { scoreLabels } from "../../lib/tracker-data";
import { highResCoverUrl } from "../../lib/client/catalog";
import type { CalendarEntry, View } from "../../lib/tracker-types";
import { collectionNumber } from "../../lib/collection-number";
import { CoverImage } from "./cover-position-editor";

export { CoverImage };
export { CoverPositionEditor } from "./cover-position-editor";

export function CollectionNumber({ id, view = "acg", onCover = false }: { id: number; view?: View; onCover?: boolean }) {
  const number = collectionNumber(id, view);
  if (!number) return null;
  return <span className={onCover ? "collection-number on-cover" : "collection-number"}
    title={`${view === "devices" ? "藏品" : "收藏"}编号 ${number}`}>{number}</span>;
}

export type NumberSearch = { number: string; clear: () => void };

export function NumberSearchHeading({ search, count, label }: { search: NumberSearch; count: number; label: string }) {
  return <div className="number-search-heading">
    <div role="status">
      <h2>{count ? label : "未找到编号"} {search.number}</h2>
      {count > 1 && <p>另有 {count - 1} 条关键词匹配</p>}
    </div>
    <button type="button" className="quiet-button" onClick={search.clear}>清除搜索</button>
  </div>;
}

export function CalendarPoster({ item }: { item: CalendarEntry }) {
  const src = item.coverUrl || highResCoverUrl(item.coverQuery);
  return <CoverImage key={src} className="calendar-poster" src={src} alt={`${item.title}封面`} placeholder={item.title.slice(0, 1)} />;
}

export function Rating({ score = 0, onRate }: { score?: number; onRate: (score: number) => void }) {
  const [hover, setHover] = useState(0);
  const preview = hover || score;
  const checked = Math.round(score);
  return <div className="rating" onMouseLeave={() => setHover(0)}>
    <div className="rating-stars" role="radiogroup" aria-label="我的评分">
      {Array.from({ length: 10 }, (_, index) => {
        const value = index + 1;
        return (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={checked === value}
            tabIndex={(checked || 1) === value ? 0 : -1}
            className={preview > index ? "on" : ""}
            onMouseEnter={() => setHover(value)}
            onBlur={() => setHover(0)}
            onClick={() => onRate(value)}
            onKeyDown={(event) => {
              if (event.altKey || event.metaKey || event.ctrlKey || event.nativeEvent.isComposing) return;
              let next: number;
              switch (event.key) {
                case "ArrowRight": case "ArrowDown": next = (index + 1) % 10; break;
                case "ArrowLeft": case "ArrowUp": next = (index + 9) % 10; break;
                case "Home": next = 0; break;
                case "End": next = 9; break;
                default: return;
              }
              event.preventDefault();
              setHover(0);
              event.currentTarget.parentElement?.querySelectorAll("button")[next]?.focus();
              if (checked !== next + 1) onRate(next + 1);
            }}
            aria-label={`${value}分：${scoreLabels[value]}`}
          >★</button>
        );
      })}
    </div>
    <span><small>我的评分</small><b>{preview ? `${preview} · ${scoreLabels[preview]}` : "未评分"}</b></span>
  </div>;
}

type RoundedSelectOption<T extends string | number> = { value: T; label: string };

export function RoundedSelect<T extends string | number>({ value, options, onChange, ariaLabel, className = "", closeOnScroll = true }: { closeOnScroll?: boolean; value: T; options: RoundedSelectOption<T>[]; onChange: (value: T) => void; ariaLabel: string; className?: string }) {
  const listId = useId();
  const [cursor, setCursor] = useState<number | null>(null);
  const open = cursor !== null && options.length > 0;
  const active = Math.min(cursor ?? 0, options.length - 1);
  const selectedIndex = Math.max(0, options.findIndex(option => String(option.value) === String(value)));
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const pointerGesture = useRef<{ id: number; x: number; y: number } | null>(null);
  const suppressNextClick = useRef(false);
  const select = (option: RoundedSelectOption<T>) => {
    setCursor(null);
    trigger.current?.focus({ preventScroll: true });
    onChange(option.value);
  };
  const handleKey = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (!options.length || event.nativeEvent.isComposing || event.ctrlKey || event.metaKey) return;
    switch (event.key) {
      case "Tab": setCursor(null); return;
      case "Escape":
        if (!open) return;
        event.stopPropagation();
        setCursor(null);
        break;
      case "Enter": case " ":
        if (open) select(options[active]);
        else setCursor(selectedIndex);
        break;
      case "ArrowDown": setCursor(open ? Math.min(active + 1, options.length - 1) : selectedIndex); break;
      case "ArrowUp": setCursor(open ? Math.max(0, active - 1) : selectedIndex); break;
      case "Home": setCursor(0); break;
      case "End": setCursor(options.length - 1); break;
      default: return;
    }
    event.preventDefault();
  };
  useLayoutEffect(() => {
    const list = menu.current;
    const button = trigger.current;
    const drawer = button?.closest(".detail-drawer");
    if (!open || !list || !button || !drawer) return;
    // A scroll outside the list dismisses it, so keep the options reachable
    // without scrolling past the trigger or behind the sticky drawer header.
    const rect = button.getBoundingClientRect();
    const bounds = drawer.getBoundingClientRect();
    const header = drawer.querySelector(":scope > header")?.getBoundingClientRect();
    const above = rect.top - Math.max(0, header?.bottom ?? bounds.top) - 8;
    const below = Math.min(window.innerHeight, bounds.bottom) - rect.bottom - 8;
    const upward = below < list.offsetHeight && above > below;
    list.toggleAttribute("data-above", upward);
    const room = upward ? above : below;
    if (room < list.offsetHeight) list.style.maxHeight = Math.max(44, room) + "px";
  }, [open]);
  useEffect(() => {
    const list = menu.current;
    const option = list?.children[active];
    if (!list || !(option instanceof HTMLElement)) return;
    // Only scroll the list. Scrolling the enclosing drawer would dismiss it.
    if (option.offsetTop < list.scrollTop) list.scrollTop = option.offsetTop;
    else if (option.offsetTop + option.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = option.offsetTop + option.offsetHeight - list.clientHeight;
    }
  }, [open, active]);
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setCursor(null); };
    const closeOnResize = () => setCursor(null);
    // A tap may bring a control into view. Ignore the pending scroll event
    // from before the menu opened, as well as scrolling within its listbox.
    const origin = trigger.current?.getBoundingClientRect();
    const handleScroll = (event: Event) => {
      if (event.target instanceof Node && root.current?.contains(event.target)) return;
      const position = trigger.current?.getBoundingClientRect();
      if (position?.top !== origin?.top || position?.left !== origin?.left) setCursor(null);
    };
    document.addEventListener("pointerdown", close);
    window.addEventListener("resize", closeOnResize);
    if (closeOnScroll) window.addEventListener("scroll", handleScroll, true);
    return () => {
      document.removeEventListener("pointerdown", close);
      window.removeEventListener("resize", closeOnResize);
      window.removeEventListener("scroll", handleScroll, true);
    };
  }, [open, closeOnScroll]);
  return <div ref={root} className={`rounded-select ${className}`}>
    <button
      ref={trigger}
      type="button"
      role="combobox"
      className="rounded-select-trigger"
      aria-haspopup="listbox"
      aria-controls={open ? listId : undefined}
      aria-activedescendant={open ? `${listId}-${active}` : undefined}
      aria-expanded={open}
      aria-label={ariaLabel}
      disabled={!options.length}
      onKeyDown={handleKey}
      onBlur={() => setCursor(null)}
      onClick={event => {
        event.currentTarget.focus({ preventScroll: true });
        setCursor(open ? null : selectedIndex);
      }}
    >
      <span>{options[selectedIndex]?.label || "请选择"}</span>
      <i className="rounded-select-chevron" aria-hidden="true" />
    </button>
    {open && <div
      ref={menu}
      id={listId}
      onMouseDown={event => event.preventDefault()}
      className="rounded-select-menu"
      role="listbox"
      aria-label={ariaLabel}
      onPointerDown={(event) => {
        suppressNextClick.current = false;
        if (event.pointerType === "mouse") {
          pointerGesture.current = null;
          return;
        }
        pointerGesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
      }}
      onPointerMove={(event) => {
        const gesture = pointerGesture.current;
        if (!gesture || gesture.id !== event.pointerId) return;
        if (Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) > 10) {
          suppressNextClick.current = true;
        }
      }}
      onPointerUp={(event) => {
        if (pointerGesture.current?.id === event.pointerId) pointerGesture.current = null;
      }}
      onPointerCancel={(event) => {
        if (pointerGesture.current?.id === event.pointerId) {
          suppressNextClick.current = true;
          pointerGesture.current = null;
        }
      }}
    >{options.map((option, index) => (
      <button
        type="button"
        role="option"
        tabIndex={-1}
        id={`${listId}-${index}`}
        aria-selected={String(option.value) === String(value)}
        key={String(option.value)}
        data-cursor={index === active || undefined}
        className={String(option.value) === String(value) ? "active" : ""}
        onClick={(event) => {
          if (event.detail > 0 && suppressNextClick.current) {
            suppressNextClick.current = false;
            event.preventDefault();
            return;
          }
          suppressNextClick.current = false;
          select(option);
        }}
      >{option.label}</button>
    ))}</div>}
  </div>;
}
