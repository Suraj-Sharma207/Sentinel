import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  Copy,
  RefreshCw,
  RotateCcw,
  Search,
  User,
  X,
} from "lucide-react";
import { useAuth } from "../../context/AuthContext";
import { useToast } from "../../context/ToastContext";
import { fetchLists } from "../../api/lists";
import { fetchReports, resolveReport } from "../../api/reports";
import { useElementInView } from "../../hooks/useElementInView";
import { useStickyHeader } from "../../hooks/useStickyHeader";
import { HighlightText, sliceMatchedSnippet } from "../../components/HighlightText";
import { PageHeader } from "../../components/layout/PageHeader";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Card, CardHeader } from "../../components/ui/Card";
import { ConfirmModal } from "../../components/ui/ConfirmModal";
import { DataTable } from "../../components/ui/DataTable";
import { Pagination, paginateItems } from "../../components/ui/Pagination";
import {
  formatPercent,
  formatSourceLabel,
  formatTimestamp,
  splitDisplayUrl,
} from "../../utils/formatters";
import { getActiveRuleForTarget, normalizeDomainValue } from "../../utils/ruleMatcher";
import {
  buildAuthScope,
  buildCacheKey,
  getCachedData,
  hasPayloadChanged,
  invalidateCache,
  setCachedData,
} from "../../utils/queryCache";

export function ReportsView({ onNavigate = null, onReportsChanged }) {
  const { serverUrl, apiKey } = useAuth();
  const toast = useToast();
  const [reports, setReports] = useState([]);
  const [activeRules, setActiveRules] = useState([]);
  const [rulesLoaded, setRulesLoaded] = useState(false);
  const [statusFilter, setStatusFilter] = useState("open");
  const [searchInput, setSearchInput] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [expandedIds, setExpandedIds] = useState({});
  const [copiedId, setCopiedId] = useState("");
  const [modalState, setModalState] = useState(null);
  const [modalSubmitting, setModalSubmitting] = useState(false);
  const [modalError, setModalError] = useState("");
  const { sentinelRef, isHeaderStuck } = useStickyHeader();
  const copyTimerRef = useRef(null);
  const tableContainerRef = useRef(null);
  const requestSeqRef = useRef(0);
  const isTableInView = useElementInView(tableContainerRef);

  useEffect(() => {
    const trimmed = searchInput.trim();
    if (trimmed === appliedSearch) return undefined;
    const timer = setTimeout(() => {
      setAppliedSearch(trimmed);
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput, appliedSearch]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const loadReports = useCallback(
    async ({ force = false } = {}) => {
      const reqId = ++requestSeqRef.current;
      const scope = buildAuthScope({ serverUrl, apiKey });
      const reportsKey = buildCacheKey("/api/reports", {
        search: appliedSearch || undefined,
      });
      const listsKey = buildCacheKey("/api/lists");
      const cachedReports = force ? null : getCachedData(reportsKey, { scope });
      const cachedLists = force ? null : getCachedData(listsKey, { scope });

      if (cachedReports) {
        setReports(cachedReports.data || []);
        setLoading(false);
      } else if (!force) {
        setLoading(true);
      }
      if (cachedLists && Array.isArray(cachedLists.data)) {
        setActiveRules(cachedLists.data);
        setRulesLoaded(true);
      }
      if (force) {
        setRefreshing(true);
      }
      setError("");

      try {
        const [reportsData, rulesData] = await Promise.all([
          fetchReports({ serverUrl, apiKey }, { q: appliedSearch || undefined }),
          fetchLists({ serverUrl, apiKey }).catch(() => null),
        ]);
        if (reqId !== requestSeqRef.current) return;

        const normalizedReports = reportsData || [];
        setCachedData(reportsKey, normalizedReports, { scope });
        if (!cachedReports || hasPayloadChanged(cachedReports.data, normalizedReports)) {
          setReports(normalizedReports);
        }

        if (Array.isArray(rulesData)) {
          setCachedData(listsKey, rulesData, { scope });
          if (!cachedLists || hasPayloadChanged(cachedLists.data, rulesData)) {
            setActiveRules(rulesData);
            setRulesLoaded(true);
          }
        }
      } catch (err) {
        if (reqId !== requestSeqRef.current) return;
        if (!cachedReports) {
          setError(
            err instanceof Error ? err.message : "Failed to load false-positive reports."
          );
        }
      } finally {
        if (reqId === requestSeqRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [serverUrl, apiKey, appliedSearch]
  );

  useEffect(() => {
    loadReports();
  }, [loadReports]);

  const statusCounts = useMemo(() => {
    const counts = { open: 0, resolved: 0, dismissed: 0, all: reports.length };
    for (const row of reports) {
      if (row.status === "open") counts.open += 1;
      else if (row.status === "resolved") counts.resolved += 1;
      else if (row.status === "dismissed") counts.dismissed += 1;
    }
    return counts;
  }, [reports]);

  const filteredReports = useMemo(() => {
    if (!statusFilter) return reports;
    return reports.filter((row) => row.status === statusFilter);
  }, [reports, statusFilter]);

  const activeHighlightQuery = searchInput.trim() || appliedSearch;

  const toggleRowExpanded = (reportId) => {
    setExpandedIds((prev) => ({ ...prev, [reportId]: !prev[reportId] }));
  };

  const handleCopyUrl = async (row) => {
    const value = row.normalized_url || "";
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(row.id);
      toast.success("URL copied to clipboard");
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedId(""), 2000);
    } catch {
      toast.error("Could not copy URL to clipboard.");
    }
  };

  const handleConfirmDecision = async (note) => {
    if (!modalState) return;
    const { report, actionType, targetLabel, alreadyBlocked } = modalState;
    setModalSubmitting(true);
    setModalError("");
    setError("");

    const isApproveNew = actionType === "approve";
    const isResolveExisting = actionType === "resolve_existing";
    const isResolved = isApproveNew || isResolveExisting;

    try {
      await resolveReport({ serverUrl, apiKey }, report.id, {
        status: isResolved ? "resolved" : "dismissed",
        add_to_allow_list: isApproveNew,
        match_type: isApproveNew ? "domain" : "url",
        note,
        resolved_by: "admin",
      });

      if (isApproveNew) {
        const normalizedTarget = normalizeDomainValue(targetLabel);
        if (normalizedTarget) {
          setActiveRules((prev) => {
            const withoutConflict = (prev || []).filter((rule) => {
              const scope = String(rule.match_type ?? rule.scope ?? "")
                .trim()
                .toLowerCase();
              return !(
                scope === "domain" &&
                normalizeDomainValue(rule.pattern ?? rule.value) === normalizedTarget
              );
            });
            return [
              {
                id: `optimistic-${normalizedTarget}`,
                list_type: "allow",
                match_type: "domain",
                pattern: normalizedTarget,
                note: note || "",
                created_by: "admin",
                created_at: new Date().toISOString(),
              },
              ...withoutConflict,
            ];
          });
          setRulesLoaded(true);
        }
      }

      invalidateCache("/api/reports");
      invalidateCache("/api/lists");
      invalidateCache("/api/verdicts");

      setModalState(null);
      if (isResolveExisting) {
        toast.success(`Resolved report (${targetLabel} was already in Allow List)`);
      } else if (isApproveNew) {
        toast.success(`Resolved report and added ${targetLabel} to Allow List`);
      } else if (alreadyBlocked) {
        toast.success(`Dismissed report (${targetLabel} remains on Block List)`);
      } else {
        toast.success(`Dismissed report for ${targetLabel}`);
      }

      await Promise.all([
        loadReports({ force: true }),
        onReportsChanged ? onReportsChanged() : Promise.resolve(),
      ]);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to update report.";
      setModalError(message);
      toast.error(message);
    } finally {
      setModalSubmitting(false);
    }
  };

  const renderOverrideStatusPill = (activeRule) => {
    if (!activeRule) return null;
    const isAllow = activeRule.list_type === "allow";
    return (
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          if (onNavigate) onNavigate("lists");
        }}
        title="Active override rule — click to manage in Allow & Block Lists"
        className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap transition-colors cursor-pointer ${
          isAllow
            ? "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100/80 dark:border-emerald-500/25 dark:bg-emerald-500/10 dark:text-emerald-400 dark:hover:bg-emerald-500/20"
            : "border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100/80 dark:border-rose-500/25 dark:bg-rose-500/10 dark:text-rose-400 dark:hover:bg-rose-500/20"
        }`}
      >
        {isAllow ? "Already in Allow List" : "Already in Block List"}
      </button>
    );
  };

  const columns = [
    {
      key: "created_at",
      label: "Reported",
      headerClassName: "w-[136px] whitespace-nowrap",
      cellClassName: "w-[136px] whitespace-nowrap",
      render: (row) => (
        <span
          className="text-xs text-text-secondary tabular-nums whitespace-nowrap"
          title={row.created_at || undefined}
        >
          {formatTimestamp(row.created_at, { includeSeconds: true })}
        </span>
      ),
    },
    {
      key: "reported_by",
      label: "Employee",
      headerClassName: "w-[178px] whitespace-nowrap",
      cellClassName: "w-[178px] max-w-[178px] whitespace-nowrap",
      render: (row) => {
        const isAnon =
          !row.reported_by || row.reported_by.trim().toLowerCase() === "anonymous";
        if (isAnon) {
          return (
            <span
              className="inline-flex h-6 max-w-full items-center gap-1.5 rounded-md border border-[#E4E4E7] bg-[#F4F4F5] px-2 text-xs font-medium text-[#3F3F46] dark:border-[#2E2E34] dark:bg-[#1E1E22] dark:text-[#A1A1AA]"
              title="Anonymous"
            >
              <User className="h-3 w-3 shrink-0 opacity-75" />
              <span className="truncate">Anonymous</span>
            </span>
          );
        }
        return (
          <span
            className="inline-flex h-6 max-w-full items-center gap-1.5 rounded-md border border-transparent px-1 text-xs font-medium text-text-primary"
            title={row.reported_by}
          >
            <User className="h-3 w-3 shrink-0 text-text-muted" />
            <span className="truncate">
              <HighlightText text={row.reported_by} query={activeHighlightQuery} />
            </span>
          </span>
        );
      },
    },
    {
      key: "normalized_url",
      label: "Reported URL & Comment",
      headerClassName: "w-auto min-w-0",
      cellClassName: "min-w-0",
      render: (row) => {
        const isCopied = copiedId === row.id;
        const { prefix, domain, suffix } = splitDisplayUrl(row.normalized_url);
        const trimmedQuery = activeHighlightQuery.trim().toLowerCase();
        const spansSegments =
          Boolean(trimmedQuery) &&
          String(row.normalized_url || "").toLowerCase().includes(trimmedQuery) &&
          !prefix.toLowerCase().includes(trimmedQuery) &&
          !domain.toLowerCase().includes(trimmedQuery) &&
          !suffix.toLowerCase().includes(trimmedQuery);
        const commentSnippet = row.reason
          ? sliceMatchedSnippet(row.reason, activeHighlightQuery)
          : "";
        const activeRule =
          row.status === "open" && rulesLoaded
            ? getActiveRuleForTarget(row.normalized_url, row.domain, activeRules)
            : null;
        return (
          <div className="w-full min-w-0 max-w-[420px] xl:max-w-[540px]">
            <div className="flex items-center gap-1.5">
              <p
                className="min-w-0 flex-1 truncate font-mono text-xs"
                title={row.normalized_url}
              >
                {spansSegments ? (
                  <span className="text-text-primary">
                    <HighlightText text={row.normalized_url} query={activeHighlightQuery} />
                  </span>
                ) : (
                  <>
                    <span className="text-text-secondary">
                      <HighlightText text={prefix} query={activeHighlightQuery} />
                    </span>
                    <span className="font-semibold text-text-primary">
                      <HighlightText text={domain} query={activeHighlightQuery} />
                    </span>
                    <span className="text-text-muted">
                      <HighlightText text={suffix} query={activeHighlightQuery} />
                    </span>
                  </>
                )}
              </p>
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  handleCopyUrl(row);
                }}
                aria-label="Copy reported URL"
                title={isCopied ? "Copied" : "Copy URL"}
                className={`inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-xs font-medium transition-opacity hover:bg-elevated cursor-pointer ${
                  isCopied
                    ? "opacity-100 text-safe"
                    : "text-text-muted opacity-0 hover:text-text-primary group-hover/row:opacity-100 focus:opacity-100"
                }`}
              >
                {isCopied ? (
                  <>
                    <Check className="h-3.5 w-3.5" />
                    <span>Copied</span>
                  </>
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
              </button>
            </div>
            <p
              className="mt-0.5 truncate text-xs text-text-secondary"
              title={row.reason || undefined}
            >
              {commentSnippet ? (
                <HighlightText text={commentSnippet} query={activeHighlightQuery} />
              ) : (
                "No comment provided."
              )}
            </p>
            {activeRule ? <div className="mt-1.5">{renderOverrideStatusPill(activeRule)}</div> : null}
          </div>
        );
      },
    },
    {
      key: "status",
      label: "Status",
      headerClassName: "w-[120px] pr-6 whitespace-nowrap",
      cellClassName: "w-[120px] pr-6 whitespace-nowrap",
      render: (row) => <Badge tone={row.status}>{row.status}</Badge>,
    },
    {
      key: "actions",
      label: "Actions",
      headerClassName: "w-[116px] text-right pr-5 whitespace-nowrap",
      cellClassName: "w-[116px] text-right last:pr-0 whitespace-nowrap",
      render: (row) => {
        const isExpanded = Boolean(expandedIds[row.id]);
        return (
          <div
            className="flex items-center justify-end pr-5"
            onClick={(event) => event.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => toggleRowExpanded(row.id)}
              aria-expanded={isExpanded}
              className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-border-subtle bg-surface px-3 text-xs font-medium text-text-primary whitespace-nowrap transition-colors hover:bg-elevated cursor-pointer"
            >
              <span>{isExpanded ? "Close" : "Review"}</span>
              <ChevronDown
                className={`h-3.5 w-3.5 transition-transform duration-150 ${
                  isExpanded ? "rotate-180" : ""
                }`}
              />
            </button>
          </div>
        );
      },
    },
  ];

  const renderExpandedDetails = (row) => {
    const isCopied = copiedId === row.id;
    const targetDomain = row.domain || splitDisplayUrl(row.normalized_url).domain;
    const activeRule =
      row.status === "open" && rulesLoaded
        ? getActiveRuleForTarget(row.normalized_url, row.domain, activeRules)
        : null;
    const isAlreadyAllowed = activeRule?.list_type === "allow";
    const isAlreadyBlocked = activeRule?.list_type === "block";

    return (
      <div className="flex flex-col gap-3.5">
        <div className="rounded-xl border border-border-subtle bg-elevated/60 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-text-muted">
              Staff Report Details
            </p>
            <p className="text-xs text-text-secondary tabular-nums">
              Submitted by{" "}
              <span className="font-medium text-text-primary">
                {row.reported_by || "anonymous"}
              </span>{" "}
              ·{" "}
              <span title={row.created_at || undefined}>
                {formatTimestamp(row.created_at, { includeSeconds: true })}
              </span>
            </p>
          </div>
          <p className="mt-2 text-sm leading-relaxed text-text-primary">
            {row.reason ? (
              <HighlightText text={row.reason} query={activeHighlightQuery} />
            ) : (
              "No additional explanation provided by the employee."
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-text-muted">
                Full Reported URL
              </p>
              {renderOverrideStatusPill(activeRule)}
            </div>
            <p className="mt-1 break-all font-mono text-xs text-text-primary">
              <HighlightText text={row.normalized_url} query={activeHighlightQuery} />
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {onNavigate ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() =>
                  onNavigate("verdicts", { search: row.domain || row.normalized_url })
                }
              >
                View in Verdict History
                <ArrowUpRight className="h-3.5 w-3.5" />
              </Button>
            ) : null}
            <Button variant="secondary" size="sm" onClick={() => handleCopyUrl(row)}>
              {isCopied ? (
                <>
                  <Check className="h-3.5 w-3.5 text-safe" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  Copy URL
                </>
              )}
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-text-secondary">
          <span className="font-medium text-text-muted">Original Verdict:</span>
          {row.verdict ? (
            <>
              <span
                className={`font-semibold capitalize ${
                  row.verdict === "phishing"
                    ? "text-danger"
                    : row.verdict === "safe"
                      ? "text-safe"
                      : "text-text-primary"
                }`}
              >
                {row.verdict}
              </span>
              {row.source ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{formatSourceLabel(row.source)}</span>
                </>
              ) : null}
              {typeof row.confidence === "number" ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">
                    {formatPercent(row.confidence, 0)} confidence
                  </span>
                </>
              ) : null}
              {row.verdict_id ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono text-text-muted" title={row.verdict_id}>
                    Ref: {String(row.verdict_id).slice(0, 8)}
                  </span>
                </>
              ) : null}
            </>
          ) : (
            <span className="text-text-muted">No recorded automated check linked</span>
          )}
        </div>

        {row.status === "open" ? (
          <div className="mt-1 flex items-center justify-end gap-2.5 border-t border-border-subtle pt-3">
            <button
              type="button"
              onClick={() => {
                setModalError("");
                setModalState({
                  report: row,
                  actionType: "dismiss",
                  targetLabel: targetDomain || row.normalized_url,
                  alreadyBlocked: isAlreadyBlocked,
                });
              }}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border-strong bg-surface px-3 text-xs font-medium text-text-secondary whitespace-nowrap transition-colors hover:bg-elevated hover:text-text-primary cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
              {isAlreadyBlocked ? "Dismiss (Already Blocked)" : "Dismiss"}
            </button>
            <button
              type="button"
              onClick={() => {
                setModalError("");
                setModalState({
                  report: row,
                  actionType: isAlreadyAllowed ? "resolve_existing" : "approve",
                  targetLabel: targetDomain || row.normalized_url,
                  alreadyBlocked: false,
                });
              }}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50/80 px-3 text-xs font-medium text-emerald-700 whitespace-nowrap transition-colors hover:bg-emerald-100 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-400 dark:hover:bg-emerald-500/20 cursor-pointer"
            >
              <Check className="h-3.5 w-3.5" />
              {isAlreadyAllowed ? "Resolve (Already Allowed)" : "Approve & Allow"}
            </button>
          </div>
        ) : (
          <div className="mt-1 flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle pt-3 text-xs">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <span className="text-text-secondary">
                Outcome:{" "}
                <span className="font-semibold capitalize text-text-primary">{row.status}</span>
              </span>
              <span className="text-text-secondary">
                Admin Note:{" "}
                <span className="text-text-primary">{row.admin_note || "—"}</span>
              </span>
            </div>
            {row.resolved_at ? (
              <span className="text-text-muted tabular-nums" title={row.resolved_at}>
                Resolved {formatTimestamp(row.resolved_at, { includeSeconds: true })}
              </span>
            ) : null}
          </div>
        )}
      </div>
    );
  };

  const {
    pagedItems: pagedReports,
    totalItems: totalReports,
    safePage,
  } = paginateItems(filteredReports, page, pageSize);

  return (
    <div className="pb-24">
      <PageHeader
        title="Staff False-Positive Reports"
        description="Review links flagged by employees and approve safe domains onto the Allow List."
        action={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => loadReports({ force: true })}
            disabled={loading || refreshing}
            className="h-9 rounded-xl px-3"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loading || refreshing ? "animate-spin" : ""}`}
            />
            Refresh
          </Button>
        }
      />

      {error ? (
        <div className="mb-5 rounded-xl border border-danger-border bg-danger-soft px-4 py-3 text-sm text-danger">
          {error}
        </div>
      ) : null}

      <Card sticky>
        <CardHeader
          title="Report Queue"
          action={
            <div className="flex flex-wrap gap-1.5">
              {[
                { id: "open", label: "Open", count: statusCounts.open },
                { id: "resolved", label: "Resolved", count: statusCounts.resolved },
                { id: "dismissed", label: "Dismissed", count: statusCounts.dismissed },
                { id: "", label: "All", count: statusCounts.all },
              ].map((tab) => (
                <Button
                  key={tab.id || "all"}
                  variant={statusFilter === tab.id ? "primary" : "secondary"}
                  size="sm"
                  onClick={() => {
                    setStatusFilter(tab.id);
                    setPage(1);
                  }}
                  className="tabular-nums"
                >
                  {tab.label} ({tab.count})
                </Button>
              ))}
            </div>
          }
        />

        <div className="border-b border-border-subtle px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative flex min-w-[280px] flex-1 items-center">
              <Search
                className="pointer-events-none absolute left-3.5 h-4 w-4 text-text-muted"
                aria-hidden="true"
              />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search employee, URL, domain, or comment..."
                aria-label="Search false-positive reports"
                className="h-10 w-full rounded-xl border border-border-strong bg-surface pl-10 pr-10 text-sm text-text-primary placeholder:text-text-muted transition-colors focus:border-accent focus:outline-none focus:ring-4 focus:ring-accent/15"
              />
              {searchInput ? (
                <button
                  type="button"
                  onClick={() => {
                    setSearchInput("");
                    setAppliedSearch("");
                    setPage(1);
                  }}
                  aria-label="Clear search"
                  className="absolute right-2 flex h-7 w-7 items-center justify-center rounded-lg text-text-muted transition-colors hover:bg-elevated hover:text-text-primary cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              ) : null}
            </div>
            {searchInput || appliedSearch || statusFilter !== "open" ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setSearchInput("");
                  setAppliedSearch("");
                  setStatusFilter("open");
                  setPage(1);
                }}
                className="h-10 shrink-0 px-3"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset
              </Button>
            ) : null}
          </div>

          {activeHighlightQuery ? (
            <p className="mt-2 text-xs text-text-muted">
              Showing matches for{" "}
              <span className="font-medium text-text-primary">
                &ldquo;{activeHighlightQuery}&rdquo;
              </span>{" "}
              <span aria-hidden="true">·</span>{" "}
              <button
                type="button"
                onClick={() => {
                  setSearchInput("");
                  setAppliedSearch("");
                  setPage(1);
                }}
                className="font-medium text-accent hover:underline cursor-pointer"
              >
                Clear
              </button>
            </p>
          ) : null}
        </div>
        <div ref={sentinelRef} className="pointer-events-none -mt-px h-px w-full" aria-hidden="true" />
        <DataTable
          columns={columns}
          rows={pagedReports}
          rowKey={(row) => row.id}
          loading={loading}
          stickyHeader
          isStuck={isHeaderStuck}
          fixedLayout
          compact
          tableClassName="min-w-[920px]"
          tableRef={tableContainerRef}
          onRowClick={(row) => toggleRowExpanded(row.id)}
          isRowExpanded={(row) => Boolean(expandedIds[row.id])}
          getExpandedCellClassName={(row) =>
            row.verdict === "phishing"
              ? "border-l-[3px] border-l-red-500"
              : row.verdict === "safe"
                ? "border-l-[3px] border-l-emerald-500"
                : "border-l-[3px] border-l-[#71717A]"
          }
          renderExpandedRow={renderExpandedDetails}
          emptyTitle={appliedSearch ? "No matching reports" : "No reports in this view"}
          emptyDescription={
            appliedSearch
              ? "Try a different employee email, URL, or comment search term."
              : "Staff false-positive submissions from the browser warning page appear here."
          }
        />
      </Card>

      <Pagination
        totalItems={totalReports}
        page={safePage}
        pageSize={pageSize}
        onPageChange={setPage}
        onPageSizeChange={(next) => {
          setPageSize(next);
          setPage(1);
        }}
        itemLabel="reports"
        loading={loading}
        visible={isTableInView}
      />

      <ConfirmModal
        open={Boolean(modalState)}
        actionType={modalState?.actionType || "approve"}
        domain={modalState?.targetLabel || ""}
        loading={modalSubmitting}
        error={modalError}
        onConfirm={handleConfirmDecision}
        onClose={() => {
          if (modalSubmitting) return;
          setModalState(null);
          setModalError("");
        }}
      />
    </div>
  );
}
