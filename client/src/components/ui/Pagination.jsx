import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "./Button";
import { Skeleton } from "./Skeleton";

export const DEFAULT_PAGE_SIZE_OPTIONS = [5, 10, 20, 30, 50, "all"];

export function paginateItems(items, page, pageSize) {
  const list = Array.isArray(items) ? items : [];
  if (pageSize === "all") {
    return {
      pagedItems: list,
      totalItems: list.length,
      totalPages: 1,
      safePage: 1,
    };
  }
  const size = Math.max(Number(pageSize) || 10, 1);
  const totalItems = list.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / size));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const start = (safePage - 1) * size;
  return {
    pagedItems: list.slice(start, start + size),
    totalItems,
    totalPages,
    safePage,
  };
}

function buildPageRange(currentPage, totalPages, siblingCount) {
  const totalSlots = siblingCount * 2 + 5;
  if (totalPages <= totalSlots) {
    return Array.from({ length: totalPages }, (_, idx) => idx + 1);
  }

  const leftSibling = Math.max(currentPage - siblingCount, 1);
  const rightSibling = Math.min(currentPage + siblingCount, totalPages);

  const showLeftDots = leftSibling > 2;
  const showRightDots = rightSibling < totalPages - 1;

  if (!showLeftDots && showRightDots) {
    const leftCount = 3 + siblingCount * 2;
    const leftRange = Array.from({ length: leftCount }, (_, idx) => idx + 1);
    return [...leftRange, "ellipsis-right", totalPages];
  }

  if (showLeftDots && !showRightDots) {
    const rightCount = 3 + siblingCount * 2;
    const start = totalPages - rightCount + 1;
    const rightRange = Array.from({ length: rightCount }, (_, idx) => start + idx);
    return [1, "ellipsis-left", ...rightRange];
  }

  const middleRange = Array.from(
    { length: rightSibling - leftSibling + 1 },
    (_, idx) => leftSibling + idx
  );
  return [1, "ellipsis-left", ...middleRange, "ellipsis-right", totalPages];
}

export function Pagination({
  totalItems,
  page,
  pageSize,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions = DEFAULT_PAGE_SIZE_OPTIONS,
  siblingCount = 1,
  itemLabel = "items",
  loading = false,
  hideWhenSinglePage = false,
  visible = true,
}) {
  const isAll = pageSize === "all";
  const effectiveSize = isAll ? Math.max(totalItems, 1) : Math.max(Number(pageSize) || 10, 1);
  const totalPages =
    isAll || totalItems === 0 ? 1 : Math.max(1, Math.ceil(totalItems / effectiveSize));
  const safePage = Math.min(Math.max(1, page), totalPages);

  if (hideWhenSinglePage && totalPages <= 1 && !loading) {
    return null;
  }

  const showPagination = visible && totalItems > 0 && !loading;
  const startItem = totalItems === 0 ? 0 : isAll ? 1 : (safePage - 1) * effectiveSize + 1;
  const endItem = totalItems === 0 ? 0 : isAll ? totalItems : Math.min(totalItems, safePage * effectiveSize);
  const pageTokens = buildPageRange(safePage, totalPages, siblingCount);

  return (
    <div
      aria-hidden={!showPagination}
      className={`sticky bottom-4 z-20 mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border-subtle bg-surface/95 px-5 py-3 text-xs text-text-muted shadow-lg backdrop-blur-md transition-all duration-200 ease-out ${
        showPagination
          ? "opacity-100 translate-y-0 pointer-events-auto"
          : "opacity-0 translate-y-3 pointer-events-none"
      }`}
    >
      <div>
        {loading && totalItems === 0 ? (
          <Skeleton className="h-4 w-48" />
        ) : totalItems === 0 ? (
          <span>No {itemLabel} found</span>
        ) : (
          <span className="tabular-nums">
            Showing {startItem}–{endItem} of {totalItems} {itemLabel}
          </span>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        {onPageSizeChange ? (
          <label className="inline-flex items-center gap-2 text-xs text-text-muted">
            <span>Rows:</span>
            <div className="relative flex items-center">
              <select
                aria-label="Rows per page"
                value={String(pageSize)}
                disabled={loading}
                onChange={(event) => {
                  const raw = event.target.value;
                  onPageSizeChange(raw === "all" ? "all" : Number(raw));
                }}
                className="h-8 appearance-none rounded-lg border border-border-strong bg-surface pl-2.5 pr-7 text-xs font-medium text-text-primary transition-colors focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/15 disabled:opacity-55 cursor-pointer"
              >
                {pageSizeOptions.map((option) => (
                  <option key={String(option)} value={String(option)}>
                    {option === "all" ? "All" : option}
                  </option>
                ))}
              </select>
              <ChevronDown
                className="pointer-events-none absolute right-2 h-3.5 w-3.5 text-text-muted"
                aria-hidden="true"
              />
            </div>
          </label>
        ) : null}

        <nav className="flex items-center gap-1.5" aria-label="Pagination">
          <Button
            variant="secondary"
            size="sm"
            disabled={loading || safePage <= 1}
            onClick={() => onPageChange(safePage - 1)}
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            Previous
          </Button>

          <div className="hidden items-center gap-1 sm:flex">
            {pageTokens.map((token) =>
              typeof token === "string" ? (
                <span key={token} className="px-1.5 text-text-muted select-none">
                  ...
                </span>
              ) : (
                <button
                  key={token}
                  type="button"
                  disabled={loading}
                  aria-current={token === safePage ? "page" : undefined}
                  onClick={() => onPageChange(token)}
                  className={`inline-flex h-8 min-w-8 items-center justify-center rounded-lg border px-2 text-xs font-medium tabular-nums transition-colors cursor-pointer disabled:cursor-not-allowed ${
                    token === safePage
                      ? "border-accent bg-accent text-white"
                      : "border-border-subtle bg-surface text-text-secondary hover:bg-elevated hover:text-text-primary"
                  }`}
                >
                  {token}
                </button>
              )
            )}
          </div>

          <span className="px-1.5 text-xs tabular-nums text-text-secondary sm:hidden">
            Page {safePage} of {totalPages}
          </span>

          <Button
            variant="secondary"
            size="sm"
            disabled={loading || safePage >= totalPages}
            onClick={() => onPageChange(safePage + 1)}
          >
            Next
            <ChevronRight className="h-3.5 w-3.5" />
          </Button>
        </nav>
      </div>
    </div>
  );
}
