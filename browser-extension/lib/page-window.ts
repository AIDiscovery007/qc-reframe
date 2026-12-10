export type PageSlot = number | "gap";

/** Page numbers to show for `page` of `pages`: all of them up to 7, else first, last and the current page's neighbours, with elided runs as "gap". Always 7 slots once paging is long, so the pager never changes width. */
export function pageWindow(page: number, pages: number): PageSlot[] {
  const last = Math.max(1, Math.floor(pages));
  const current = Math.min(last, Math.max(1, Math.floor(page)));
  if (last <= 7) return Array.from({ length: last }, (_, index) => index + 1);
  if (current <= 4) return [1, 2, 3, 4, 5, "gap", last];
  if (current >= last - 3) return [1, "gap", last - 4, last - 3, last - 2, last - 1, last];
  return [1, "gap", current - 1, current, current + 1, "gap", last];
}
