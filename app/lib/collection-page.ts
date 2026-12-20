export const COLLECTION_PAGE_SIZE = 60;

export function collectionPage(total: number, requestedPage: number, pageSize = COLLECTION_PAGE_SIZE) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.max(0, Math.min(requestedPage, pages - 1));
  return { page, pages, start: page * pageSize, end: Math.min(total, (page + 1) * pageSize) };
}

/** Zero-based destinations, with null standing for a skipped range. */
export function pageNumbers({ page, pages }: ReturnType<typeof collectionPage>, slots: 7 | 9) {
  const start = Math.max(0, Math.min(page - Math.floor(slots / 2), pages - slots));
  return Array.from({ length: Math.min(pages, slots) }, (_, i) => {
    if (i === 0) return 0;
    if (i === slots - 1) return pages - 1;
    if (i === 1 && start > 0) return null;
    if (i === slots - 2 && start + slots < pages) return null;
    return start + i;
  });
}
