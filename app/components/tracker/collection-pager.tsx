"use client";

import { useMemo, useRef, useState } from "react";
import { collectionPage, pageNumbers } from "../../lib/collection-page";

/** Bound mounted cards without changing the full collection used for search/selection. */
export function useCollectionPage<T extends { id: number | string }>(items: T[], groupMode = "") {
  const [position, setPosition] = useState({ signature: "", page: 0 });
  const anchor = useRef<HTMLDivElement>(null);
  // Keep the page across edits that preserve order; reset when filters/order change.
  const signature = useMemo(() => groupMode + ":" + items.map((item) => item.id).join(","), [groupMode, items]);
  if (position.signature !== signature) setPosition({ signature, page: 0 });
  const range = collectionPage(items.length, position.signature === signature ? position.page : 0);
  const go = (page: number) => {
    setPosition({ signature, page });
    anchor.current?.scrollIntoView({ block: "start", behavior: "instant" });
    anchor.current?.focus({ preventScroll: true });
  };
  return { items: items.slice(range.start, range.end), anchor, range, total: items.length, go };
}

export function CollectionPager({ range, total, go, numberSlots }: { numberSlots?: 7 | 9; range: ReturnType<typeof collectionPage>; total: number; go: (page: number) => void }) {
  if (range.pages <= 1) return null;
  return <nav className="collection-pagination" aria-label="收藏分页">
    <button type="button" className="quiet-button" aria-label="上一页" disabled={range.page === 0} onClick={() => go(range.page - 1)}>上一页</button>
    {numberSlots && <div className="page-numbers">
      {pageNumbers(range, numberSlots).map((page, index) => page === null
        ? <span key={`gap-${index}`} aria-hidden="true">…</span>
        : <button type="button" key={page} aria-label={`第 ${page + 1} 页`}
          aria-current={page === range.page ? "page" : undefined} onClick={() => go(page)}>{page + 1}</button>)}
    </div>}
    <span aria-live="polite" className={numberSlots ? "page-announcement" : undefined}>
      {!numberSlots && `${range.start + 1}–${range.end} / ${total} 条 · `}第 {range.page + 1}/{range.pages} 页
    </span>
    <button type="button" className="quiet-button" aria-label="下一页" disabled={range.page === range.pages - 1} onClick={() => go(range.page + 1)}>下一页</button>
  </nav>;
}
