import { Fragment } from "react";
import { Skeleton } from "./Skeleton";

const SKELETON_WIDTHS = ["w-24", "w-3/4", "w-16", "w-28", "w-20", "w-14"];

export function DataTable({
  columns,
  rows,
  rowKey,
  loading = false,
  skeletonRows = 5,
  stickyHeader = false,
  isStuck = false,
  fixedLayout = false,
  compact = false,
  tableClassName = "",
  tableRef = null,
  emptyTitle = "No records found",
  emptyDescription = "Try adjusting your filters or check back later.",
  onRowClick,
  getRowClassName,
  isRowExpanded,
  renderExpandedRow,
  getExpandedCellClassName,
}) {
  const cellPad = compact ? "px-2.5 py-3 first:pl-4 last:pr-5" : "px-3 py-3.5 first:pl-5 last:pr-5";
  const headPad = compact ? "px-2.5 py-3 first:pl-4 last:pr-5" : "px-3 py-3 first:pl-5 last:pr-5";

  return (
    <div className="overflow-x-auto xl:overflow-x-visible">
      <table
        ref={tableRef}
        className={`w-full border-separate border-spacing-0 text-left text-sm ${
          fixedLayout ? "table-fixed" : ""
        } ${tableClassName}`}
        aria-busy={loading}
      >
        <thead
          className={`bg-[var(--bg-table-head)] transition-shadow duration-150 ${
            stickyHeader ? "sticky top-0 z-10" : ""
          } ${stickyHeader && isStuck ? "shadow-sm" : ""}`}
        >
          <tr className="text-xs font-semibold uppercase tracking-wider text-text-muted">
            {columns.map((col) => (
              <th
                key={col.key}
                className={`border-b border-border-subtle bg-[var(--bg-table-head)] whitespace-nowrap ${headPad} ${col.headerClassName || ""}`}
              >
                {col.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {loading ? (
            Array.from({ length: skeletonRows }).map((_, rowIdx) => (
              <tr key={`skeleton-${rowIdx}`} className="group/row">
                {columns.map((col, colIdx) => {
                  const widthClass = SKELETON_WIDTHS[(rowIdx + colIdx) % SKELETON_WIDTHS.length];
                  return (
                    <td
                      key={col.key}
                      className={`border-b border-border-subtle group-last/row:border-b-0 ${cellPad}`}
                    >
                      <Skeleton className={`h-4 ${widthClass}`} />
                    </td>
                  );
                })}
              </tr>
            ))
          ) : rows.length === 0 ? (
            <tr className="group/row">
              <td
                colSpan={columns.length}
                className="border-b border-border-subtle px-5 py-10 text-center group-last/row:border-b-0"
              >
                <p className="text-sm font-medium text-text-primary">{emptyTitle}</p>
                <p className="mt-1 text-xs text-text-muted">{emptyDescription}</p>
              </td>
            </tr>
          ) : (
            rows.map((row) => {
              const key = rowKey(row);
              const expanded = Boolean(isRowExpanded && isRowExpanded(row) && renderExpandedRow);
              const expandedCellClass = getExpandedCellClassName
                ? getExpandedCellClassName(row)
                : "";
              const customRowClass = getRowClassName ? getRowClassName(row) : "";
              return (
                <Fragment key={key}>
                  <tr
                    onClick={onRowClick ? () => onRowClick(row) : undefined}
                    className={`group/row ${
                      onRowClick
                        ? `cursor-pointer transition-colors ${
                            customRowClass ||
                            `hover:bg-elevated/60 ${
                              expanded ? "bg-elevated/35" : ""
                            }`
                          }`
                        : `transition-colors ${customRowClass || "hover:bg-elevated/30"}`
                    }`}
                  >
                    {columns.map((col) => (
                      <td
                        key={col.key}
                        className={`align-middle ${cellPad} ${
                          expanded
                            ? "border-b-0"
                            : "border-b border-border-subtle group-last/row:border-b-0"
                        } ${col.cellClassName || ""}`}
                      >
                        {col.render(row)}
                      </td>
                    ))}
                  </tr>
                  {expanded ? (
                    <tr className="group/row bg-[var(--bg-expanded-row)]">
                      <td
                        colSpan={columns.length}
                        className={`border-b border-border-subtle px-5 pt-2.5 pb-4 group-last/row:border-b-0 ${expandedCellClass}`}
                      >
                        {renderExpandedRow(row)}
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}
