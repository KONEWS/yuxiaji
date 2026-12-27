"use client";

import { useEffect } from "react";

// Discover new groups once, then measure only groups whose selection/size changed.
// Ordinary document scrolling does not change a highlight's local coordinates.
export function YuehuaMotion() {
  useEffect(() => {
    const root = document.body;
    const selector = ".yuehua-segments, .desktop-nav, .mobile-view-tabs, .status-tabs, .media-tabs, .view-toggle, .week-strip, .device-category-tabs, .collection-chips, .calendar-tabs, .calendar-source-tabs, .subcategory-tabs, .font-options, .title-options, .media-type-picker, .bangumi-sync-direction";
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const groups = new Map<HTMLElement, { observer: MutationObserver; buttons: Set<HTMLElement> }>();
    const owners = new WeakMap<Element, HTMLElement>();
    const dirty = new Set<HTMLElement>();
    const selected = new WeakMap<HTMLElement, HTMLElement | null>();
    const animations = new Map<HTMLElement, Animation>();
    let frame = 0;
    let stopped = false;

    function mark(group: HTMLElement) {
      dirty.add(group);
      if (!frame && !stopped) frame = requestAnimationFrame(update);
    }
    const resize = new ResizeObserver(entries => {
      for (const entry of entries) {
        const group = owners.get(entry.target);
        if (group) mark(group);
      }
    });
    function syncButtons(group: HTMLElement) {
      const state = groups.get(group);
      if (!state) return;
      for (const button of state.buttons) if (button.parentElement !== group) {
        resize.unobserve(button);
        state.buttons.delete(button);
      }
      for (const child of group.children) if (child instanceof HTMLButtonElement && !state.buttons.has(child)) {
        state.buttons.add(child);
        owners.set(child, group);
        resize.observe(child);
      }
    }
    function discover(node: Node) {
      if (!(node instanceof HTMLElement)) return;
      const found = [...(node.matches(selector) ? [node] : []), ...node.querySelectorAll<HTMLElement>(selector)];
      for (const group of found) {
        if (groups.has(group)) continue;
        // Make the group the buttons' offset parent before the first measurement.
        group.classList.add("yuehua-sliding");
        const observer = new MutationObserver(records => {
          // Ignore the classes written onto the group by this controller.
          if (records.some(record => record.type !== "attributes" || record.target !== group)) {
            syncButtons(group);
            mark(group);
          }
        });
        observer.observe(group, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["class"] });
        groups.set(group, { observer, buttons: new Set() });
        owners.set(group, group);
        resize.observe(group);
        syncButtons(group);
        mark(group);
      }
    }
    function animateContent(group: HTMLElement, animated: Set<HTMLElement>) {
      if (reduced.matches) return;
      const dialog = group.closest<HTMLElement>('[role="dialog"]');
      const target = group.matches(".week-strip") ? root.querySelector<HTMLElement>(".schedule-list")
        : dialog ? dialog.querySelector<HTMLElement>(".calendar-body, .subcategory-sort-list, .tag-manager-list, .tag-manager-cloud, .form-grid")
          : root.querySelector<HTMLElement>(".anime-grid, .device-grid");
      if (!target || animated.has(target)) return;
      animated.add(target);
      animations.get(target)?.cancel();
      const animation = target.animate([{ opacity: .55, transform: "translateY(5px)" }, { opacity: 1, transform: "translateY(0)" }], { duration: 240, easing: "cubic-bezier(.2,.8,.2,1)" });
      animations.set(target, animation);
      animation.onfinish = () => { if (animations.get(target) === animation) animations.delete(target); };
    }
    function update() {
      frame = 0;
      if (stopped) return;
      const measurements = Array.from(dirty).filter(group => group.isConnected).map(group => {
        const active = group.querySelector<HTMLElement>(":scope > button.active");
        // Local layout coordinates ignore the dialog's entrance scale and the group's scroll.
        const box = active && {
          x: active.offsetLeft, y: active.offsetTop, width: active.offsetWidth, height: active.offsetHeight,
        };
        return { group, active, box };
      });
      dirty.clear();
      const animated = new Set<HTMLElement>();
      for (const { group, active, box } of measurements) {
        const changed = selected.has(group) && selected.get(group) !== active;
        selected.set(group, active);
        const visible = Boolean(box?.width && box.height);
        const hadHighlight = group.style.getPropertyValue("--slide-opacity") === "1";
        let moved = false;
        if (visible && box) {
          for (const [name, value] of Object.entries(box)) {
            const property = "--slide-" + name;
            if (group.style.getPropertyValue(property) === value + "px") continue;
            group.style.setProperty(property, value + "px");
            moved = true;
          }
        }
        // Only a new selection should slide. Repeat measurements must not interrupt it.
        if (moved || visible !== hadHighlight) group.classList.toggle("yuehua-slide-ready", changed && hadHighlight);
        if (visible !== hadHighlight) group.style.setProperty("--slide-opacity", visible ? "1" : "0");
        if (changed && visible) animateContent(group, animated);
      }
    }
    const mutations = new MutationObserver(records => {
      for (const record of records) for (const node of record.addedNodes) discover(node);
      if (records.some(record => record.removedNodes.length)) for (const [group, state] of groups) {
        if (group.isConnected) continue;
        state.observer.disconnect(); resize.unobserve(group);
        state.buttons.forEach(button => resize.unobserve(button));
        groups.delete(group); dirty.delete(group);
      }
    });
    mutations.observe(root, { childList: true, subtree: true });
    const refresh = () => { for (const group of groups.keys()) mark(group); };
    window.addEventListener("resize", refresh, { passive: true });
    discover(root);
    void document.fonts?.ready.then(() => { if (!stopped) refresh(); });
    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      mutations.disconnect(); resize.disconnect();
      window.removeEventListener("resize", refresh);
      animations.forEach(animation => animation.cancel());
      for (const [group, state] of groups) {
        state.observer.disconnect();
        group.classList.remove("yuehua-sliding", "yuehua-slide-ready");
        ["x", "y", "width", "height", "opacity"].forEach(name => group.style.removeProperty("--slide-" + name));
      }
    };
  }, []);
  return null;
}
