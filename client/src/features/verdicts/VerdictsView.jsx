import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  Ban,
  Check,
  CheckCircle2,
  ChevronRight,
  Copy,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  User,
  X,
} from "lucide-react";
import { useAuth } from "../../context/AuthContext";
import { useToast } from "../../context/ToastContext";
import { fetchLists, upsertDomainRule } from "../../api/lists";
import { fetchVerdicts } from "../../api/verdicts";
import { useElementInView } from "../../hooks/useElementInView";
import { useStickyHeader } from "../../hooks/useStickyHeader";
import { HighlightText } from "../../components/HighlightText";
import { InfoTooltip } from "../../components/InfoTooltip";
import { PageHeader } from "../../components/layout/PageHeader";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { ConfirmModal } from "../../components/ui/ConfirmModal";
import { DataTable } from "../../components/ui/DataTable";
import { Input, Select } from "../../components/ui/Input";
import { Pagination } from "../../components/ui/Pagination";
import {
  formatPercent,
  formatSourceLabel,
  formatTimestamp,
  parseVerdictReasons,
  SOURCE_BADGE_TONE,
} from "../../utils/formatters";
import {
  getActiveRuleForVerdict,
  isRuleStillActive,
  normalizeDomainValue,
} from "../../utils/ruleMatcher";
import {
  buildAuthScope,
  buildCacheKey,
  getCachedData,
  hasPayloadChanged,
  invalidateCache,
  setCachedData,
} from "../../utils/queryCache";

export function VerdictsView({ prefill = null, onNavigate = null, onVerdictsChanged = null }) {
  const { serverUrl, apiKey } = useAuth();
  const toast = useToast();
  const initialSearch = prefill?.search || "";
  const initialVerdict = prefill?.verdict || "";
  const initialSource = prefill?.source || "";
  const [items, setItems] = useState([]);
  const [activeRules, setActiveRules] = useState([]);
  const [rulesLoaded, setRulesLoaded] = useState(false);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [verdictFilter, setVerdictFilter] = useState(initialVerdict);
  const [sourceFilter, setSourceFilter] = useState(initialSource);
  const [searchInput, setSearchInput] = useState(initialSearch);
  const [appliedSearch, setAppliedSearch] = useState(initialSearch);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [expandedIds, setExpandedIds] = useState({});
  const [copiedId, setCopiedId] = useState("");
  const [copiedRefId, setCopiedRefId] = useState("");
  const [modalState, setModalState] = useState(null);
  const [modalSubmitting, setModalSubmitting] = useState(false);
  const [modalError, setModalError] = useState("");
  const [showScrollTop, setShowScrollTop] = useState(false);
  const { sentinelRef, isHeaderStuck } = useStickyHeader();
  const copyTimerRef = useRef(null);
  const refTimerRef = useRef(null);
  const pageTopRef = useRef(null);
  const tableContainerRef = useRef(null);
  const requestSeqRef = useRef(0);
  const isTableInView = useElementInView(tableContainerRef);

  useEffect(() => {
    if (!prefill) return;
    const nextSearch = prefill.search || "";
    setSearchInput(nextSearch);
    setAppliedSearch(nextSearch);
    setVerdictFilter(prefill.verdict || "");
    setSourceFilter(prefill.source || "");
    setPage(1);
  }, [prefill]);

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
      if (refTimerRef.current) clearTimeout(refTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const mainEl = pageTopRef.current?.closest("main");
    const target = mainEl || window;

    const handleScroll = () => {
      const currentTop = mainEl
        ? mainEl.scrollTop
        : window.scrollY || document.documentElement.scrollTop;
      setShowScrollTop(currentTop > 300);
    };

    handleScroll();
    target.addEventListener("scroll", handleScroll, { passive: true });
    return () => target.removeEventListener("scroll", handleScroll);
  }, []);

  const scrollToPageTop = useCallback((behavior = "smooth") => {
    const mainEl = pageTopRef.current?.closest("main");
    if (mainEl) {
      mainEl.scrollTo({ top: 0, behavior });
    } else {
      window.scrollTo({ top: 0, behavior });
    }
  }, []);

  const loadVerdicts = useCallback(
    async ({ force = false } = {}) => {
      const reqId = ++requestSeqRef.current;
      const isAll = pageSize === "all";
      const offset = isAll ? 0 : (page - 1) * pageSize;
      const scope = buildAuthScope({ serverUrl, apiKey });
      const verdictParams = {
        page: isAll ? "all" : page,
        limit: isAll ? undefined : pageSize,
        offset: isAll ? undefined : offset,
        all: isAll ? true : undefined,
        verdict: verdictFilter || undefined,
        source: sourceFilter || undefined,
        search: appliedSearch || undefined,
      };
      const verdictsKey = buildCacheKey("/api/verdicts", verdictParams);
      const listsKey = buildCacheKey("/api/lists");
      const cachedVerdicts = force ? null : getCachedData(verdictsKey, { scope });
      const cachedLists = force ? null : getCachedData(listsKey, { scope });

      if (cachedVerdicts) {
        setItems(cachedVerdicts.data?.items || []);
        setTotal(cachedVerdicts.data?.total || 0);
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
        const [data, rulesData] = await Promise.all([
          fetchVerdicts(
            { serverUrl, apiKey },
            {
              limit: isAll ? undefined : pageSize,
              offset,
              all: isAll,
              verdict: verdictFilter || undefined,
              source: sourceFilter || undefined,
              search: appliedSearch || undefined,
            }
          ),
          fetchLists({ serverUrl, apiKey }).catch(() => null),
        ]);
        if (reqId !== requestSeqRef.current) return;

        setCachedData(verdictsKey, data, { scope });
        if (!cachedVerdicts || hasPayloadChanged(cachedVerdicts.data, data)) {
          setItems(data.items || []);
          setTotal(data.total || 0);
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
        if (!cachedVerdicts) {
          setError(err instanceof Error ? err.message : "Failed to load verdict history.");
        }
      } finally {
        if (reqId === requestSeqRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [serverUrl, apiKey, page, pageSize, verdictFilter, sourceFilter, appliedSearch]
  );

  useEffect(() => {
    loadVerdicts();
  }, [loadVerdicts]);

  const handleSearchSubmit = (event) => {
    event.preventDefault();
    const trimmed = searchInput.trim();
    if (trimmed !== appliedSearch) {
      setAppliedSearch(trimmed);
      setPage(1);
    }
  };

  const handleClearSearch = () => {
    setSearchInput("");
    setAppliedSearch("");
    setPage(1);
  };

  const handleResetFilters = () => {
    setSearchInput("");
    setAppliedSearch("");
    setVerdictFilter("");
    setSourceFilter("");
    setPage(1);
  };

  const toggleRowExpanded = (verdictId) => {
    setExpandedIds((prev) => ({ ...prev, [verdictId]: !prev[verdictId] }));
  };

  const handleCopyUrl = async (row) => {
    const value = row.normalized_url || "";
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(row.verdict_id);
      toast.success("URL copied to clipboard");
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedId(""), 2000);
    } catch {
      toast.error("Could not copy URL to clipboard.");
    }
  };

  const handleCopyRef = async (row) => {
    if (!row.verdict_id) return;
    try {
      await navigator.clipboard.writeText(row.verdict_id);
      setCopiedRefId(row.verdict_id);
      toast.success("Reference ID copied to clipboard");
      if (refTimerRef.current) clearTimeout(refTimerRef.current);
      refTimerRef.current = setTimeout(() => setCopiedRefId(""), 2000);
    } catch {
      toast.error("Could not copy reference ID to clipboard.");
    }
  };

  const handleConfirmTriage = async (note) => {
    if (!modalState) return;
    const { domain, actionType } = modalState;
    setModalSubmitting(true);
    setModalError("");
    setError("");

    try {
      const result = await upsertDomainRule(
        { serverUrl, apiKey },
        {
          domain,
          listType: actionType,
          note,
          createdBy: "admin",
        }
      );

      if (result?.entry) {
        const normalizedTarget = normalizeDomainValue(domain);
        setActiveRules((prev) => {
          const withoutDuplicate = (prev || []).filter((rule) => {
            const scope = String(rule.match_type ?? rule.scope ?? "")
              .trim()
              .toLowerCase();
            return !(
              scope === "domain" &&
              normalizeDomainValue(rule.pattern ?? rule.value) === normalizedTarget
            );
          });
          return [result.entry, ...withoutDuplicate];
        });
        setRulesLoaded(true);
      }

      invalidateCache("/api/verdicts");
      invalidateCache("/api/lists");
      invalidateCache("/api/reports");

      const listLabel = actionType === "allow" ? "Allow List" : "Block List";
      const otherLabel = actionType === "allow" ? "Block List" : "Allow List";
      if (result.status === "moved") {
        toast.success(`${domain} moved from ${otherLabel} to ${listLabel}`);
      } else if (result.status === "exists") {
        toast.info(`${domain} is already on the ${listLabel}`);
      } else {
        toast.success(`${domain} added to ${listLabel}`);
      }
      setModalState(null);
      await Promise.all([
        loadVerdicts({ force: true }),
        onVerdictsChanged ? onVerdictsChanged() : Promise.resolve(),
      ]);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : `Could not add '${domain}' to ${actionType} list.`;
      setModalError(message);
      toast.error(message);
    } finally {
      setModalSubmitting(false);
    }
  };

  const activeHighlightQuery = searchInput.trim() || appliedSearch;

  const hasActiveFilters = Boolean(
    searchInput.trim() || appliedSearch || verdictFilter || sourceFilter
  );

  const renderSourcePill = (row, { detailed = false } = {}) => {
    const isOverride = row.source === "allow_list" || row.source === "block_list";
    if (!isOverride) {
      const label =
        detailed && row.source === "cache"
          ? "Cached Result"
          : detailed && row.source === "ml_model"
            ? "ML Model · Live Evaluation"
            : formatSourceLabel(row.source);
      return (
        <Badge tone={SOURCE_BADGE_TONE[row.source] || "neutral"}>
          {detailed ? <span className="normal-case">{label}</span> : label}
        </Badge>
      );
    }

    const stillActive = !rulesLoaded || isRuleStillActive(row, activeRules);
    if (!stillActive) {
      const removedLabel =
        row.source === "allow_list" ? "Allow List · Removed" : "Block List · Removed";
      return (
        <span
          title="This override rule was active at scan time and was later removed."
          className="inline-flex items-center rounded-full border border-[#E4E4E7] bg-[#F4F4F5] px-2 py-0.5 text-xs font-semibold whitespace-nowrap text-[#71717A] dark:border-[#2E2E34] dark:bg-[#1E1E22] dark:text-[#A1A1AA]"
        >
          {removedLabel}
        </span>
      );
    }

    const activeTone =
      row.source === "allow_list"
        ? "border-[#E4E4E7] bg-[#F4F4F5] text-[#3F3F46] hover:bg-[#E4E4E7]/70 dark:border-[#2E2E34] dark:bg-[#1E1E22] dark:text-[#A1A1AA] dark:hover:bg-[#27272C]"
        : "border-danger-border bg-danger-soft text-danger hover:opacity-90";

    return (
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          if (onNavigate) onNavigate("lists");
        }}
        title="Active override rule — click to view in Allow & Block Lists"
        className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${activeTone}`}
      >
        {formatSourceLabel(row.source)}
      </button>
    );
  };

  const columns = [
    {
      key: "checked_at",
      label: "Time",
      headerClassName: "w-[148px] whitespace-nowrap",
      cellClassName: "w-[148px] whitespace-nowrap",
      render: (row) => {
        const isExpanded = Boolean(expandedIds[row.verdict_id]);
        return (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                toggleRowExpanded(row.verdict_id);
              }}
              aria-expanded={isExpanded}
              title={isExpanded ? "Hide detection summary" : "View detection summary"}
              aria-label="View detection summary"
              className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-text-muted transition-colors group-hover/row:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 cursor-pointer"
            >
              <ChevronRight
                className={`h-3.5 w-3.5 transition-transform duration-150 ${
                  isExpanded ? "rotate-90 text-text-primary" : ""
                }`}
              />
            </button>
            <span
              className="text-xs text-text-secondary tabular-nums whitespace-nowrap"
              title={row.checked_at || undefined}
            >
              {formatTimestamp(row.checked_at, { includeSeconds: true })}
            </span>
          </div>
        );
      },
    },
    {
      key: "user_id",
      label: "User",
      headerClassName: "w-[164px] whitespace-nowrap",
      cellClassName: "w-[164px] max-w-[164px] whitespace-nowrap",
      render: (row) => {
        const isAnon = !row.user_id || row.user_id.trim().toLowerCase() === "anonymous";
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
            title={row.user_id}
          >
            <User className="h-3 w-3 shrink-0 text-text-muted" />
            <span className="truncate">
              <HighlightText text={row.user_id} query={activeHighlightQuery} />
            </span>
          </span>
        );
      },
    },
    {
      key: "url",
      label: "URL & Domain",
      headerClassName: "w-auto min-w-0",
      cellClassName: "min-w-0",
      render: (row) => {
        const isCopied = copiedId === row.verdict_id;
        return (
          <div className="w-full min-w-0 max-w-[260px] xl:max-w-[360px]">
            <div className="flex items-center gap-1.5">
              <p
                className="min-w-0 flex-1 truncate font-mono text-sm font-medium text-text-primary"
                title={row.normalized_url}
              >
                <HighlightText text={row.normalized_url} query={activeHighlightQuery} />
              </p>
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  handleCopyUrl(row);
                }}
                aria-label="Copy normalized URL"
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
            <p className="mt-0.5 truncate text-xs text-text-muted" title={row.domain}>
              <HighlightText text={row.domain} query={activeHighlightQuery} />
            </p>
          </div>
        );
      },
    },
    {
      key: "verdict",
      label: "Verdict",
      headerClassName: "w-[92px] whitespace-nowrap",
      cellClassName: "w-[92px] whitespace-nowrap",
      render: (row) => <Badge tone={row.verdict}>{row.verdict}</Badge>,
    },
    {
      key: "source",
      label: "Source",
      headerClassName: "w-[158px] whitespace-nowrap",
      cellClassName: "w-[158px] whitespace-nowrap",
      render: (row) => renderSourcePill(row),
    },
    {
      key: "confidence",
      label: (
        <span className="inline-flex items-center justify-center gap-1">
          <span>Confidence</span>
          <InfoTooltip
            align="right"
            text="Model certainty in the assigned verdict (50%–100%)."
            ariaLabel="Confidence score explanation"
          />
        </span>
      ),
      headerClassName: "w-[114px] px-2 text-center whitespace-nowrap",
      cellClassName: "w-[114px] px-2 text-center whitespace-nowrap",
      render: (row) => {
        const isBorderline = typeof row.confidence === "number" && row.confidence < 0.75;
        return (
          <span
            className={`text-xs font-semibold tabular-nums ${
              isBorderline ? "text-amber-600 dark:text-amber-400" : "text-text-primary"
            }`}
          >
            {formatPercent(row.confidence, 0)}
          </span>
        );
      },
    },
    {
      key: "actions",
      label: "Actions",
      headerClassName: "w-[120px] text-right pr-5 whitespace-nowrap",
      cellClassName: "w-[120px] text-right last:pr-0 whitespace-nowrap",
      render: (row) => {
        const activeRule = rulesLoaded ? getActiveRuleForVerdict(row, activeRules) : null;

        if (activeRule?.list_type === "allow") {
          return (
            <div
              className="flex items-center justify-end pr-5"
              onClick={(event) => event.stopPropagation()}
            >
              <button
                type="button"
                onClick={() => {
                  if (onNavigate) onNavigate("lists");
                }}
                title="Active in Allow List — click to manage in Allow & Block Lists"
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200/80 bg-emerald-50/80 px-2.5 py-1 text-xs font-medium text-emerald-700 transition-colors hover:bg-emerald-100/80 dark:border-emerald-500/20 dark:bg-emerald-500/10 dark:text-emerald-400 dark:hover:bg-emerald-500/20 cursor-pointer"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                Allowed
              </button>
            </div>
          );
        }

        if (activeRule?.list_type === "block") {
          return (
            <div
              className="flex items-center justify-end pr-5"
              onClick={(event) => event.stopPropagation()}
            >
              <button
                type="button"
                onClick={() => {
                  if (onNavigate) onNavigate("lists");
                }}
                title="Active in Block List — click to manage in Allow & Block Lists"
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200/80 bg-rose-50/80 px-2.5 py-1 text-xs font-medium text-rose-700 transition-colors hover:bg-rose-100/80 dark:border-rose-500/20 dark:bg-rose-500/10 dark:text-rose-400 dark:hover:bg-rose-500/20 cursor-pointer"
              >
                <Ban className="h-3.5 w-3.5" />
                Blocked
              </button>
            </div>
          );
        }

        const isCurrentlyAllowed = row.verdict === "safe";
        const actionType = isCurrentlyAllowed ? "block" : "allow";
        const ActionIcon = isCurrentlyAllowed ? Ban : ShieldCheck;
        const actionLabel = isCurrentlyAllowed ? "Block" : "Allow";
        const actionToneClass = isCurrentlyAllowed
          ? "border-rose-200 bg-rose-50/70 text-rose-700 hover:bg-rose-100 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-400 dark:hover:bg-rose-500/20"
          : "border-emerald-200 bg-emerald-50/70 text-emerald-700 hover:bg-emerald-100 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-400 dark:hover:bg-emerald-500/20";

        return (
          <div
            className="flex items-center justify-end pr-5"
            onClick={(event) => event.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => {
                setModalError("");
                setModalState({ domain: row.domain, actionType });
              }}
              title={`${actionLabel} ${row.domain}`}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${actionToneClass}`}
            >
              <ActionIcon className="h-3.5 w-3.5" />
              {actionLabel}
            </button>
          </div>
        );
      },
    },
  ];

  const renderExpandedDetails = (row) => {
    const isCopied = copiedId === row.verdict_id;
    const isRefCopied = copiedRefId === row.verdict_id;
    const isOverride = row.source === "allow_list" || row.source === "block_list";
    const isRemovedOverride = isOverride && rulesLoaded && !isRuleStillActive(row, activeRules);
    const { bullets, adminNotes } = parseVerdictReasons(row.reasons, row.source);
    const dotColor = row.verdict === "phishing" ? "bg-red-500" : "bg-emerald-500";

    return (
      <div className="flex flex-col gap-3.5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold uppercase tracking-wider text-text-muted">
              Full Checked URL
            </p>
            <p className="mt-1 break-all font-mono text-xs text-text-primary">
              <HighlightText text={row.normalized_url} query={activeHighlightQuery} />
            </p>
          </div>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => handleCopyUrl(row)}
            className="shrink-0"
          >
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

        <div className="flex flex-wrap items-center gap-2">
          {renderSourcePill(row, { detailed: true })}
          {row.model_version ? (
            <Badge tone="neutral">
              <span className="font-mono normal-case">Model: {row.model_version}</span>
            </Badge>
          ) : null}
          <Badge tone="neutral">
            <span className="tabular-nums normal-case">
              Checked: {formatTimestamp(row.checked_at)}
            </span>
          </Badge>
          <button
            type="button"
            onClick={() => handleCopyRef(row)}
            title={row.verdict_id}
            aria-label={`Copy full verdict reference ${row.verdict_id}`}
            className="ml-auto inline-flex items-center gap-1 rounded-md border border-border-subtle bg-surface px-2 py-0.5 font-mono text-xs text-text-muted transition-colors hover:border-border-strong hover:text-text-primary cursor-pointer"
          >
            {isRefCopied ? (
              <>
                <Check className="h-3 w-3 text-safe" />
                Copied
              </>
            ) : (
              <>Ref: {String(row.verdict_id || "").slice(0, 8)}</>
            )}
          </button>
        </div>

        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-text-muted">
            Detection Summary
          </h3>
          <ul className="mt-2 space-y-1.5">
            {bullets.map((reason, idx) => (
              <li
                key={idx}
                className="flex items-start gap-2.5 text-sm leading-relaxed text-text-primary"
              >
                <span
                  aria-hidden="true"
                  className={`mt-2 h-1.5 w-1.5 shrink-0 rounded-full ${dotColor}`}
                />
                <span>{reason}</span>
              </li>
            ))}
          </ul>

          {adminNotes.length > 0 ? (
            <div className="mt-2.5 flex flex-wrap gap-2">
              {adminNotes.map((note, idx) => (
                <span
                  key={idx}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-border-subtle bg-surface px-2.5 py-1 text-xs text-text-secondary"
                >
                  <span className="font-semibold text-text-primary">Admin Note:</span>
                  <span>{note}</span>
                </span>
              ))}
            </div>
          ) : null}

          {isRemovedOverride ? (
            <p className="mt-2.5 text-xs text-text-muted">
              Historical override rule — no longer active in Allow &amp; Block Lists
            </p>
          ) : null}
        </div>
      </div>
    );
  };

  return (
    <div ref={pageTopRef} className="pb-24">
      <PageHeader
        title="Verdict History"
        description="Inspect checked links, confidence scores, and the factors behind each verdict."
        action={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => loadVerdicts({ force: true })}
            disabled={loading || refreshing}
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loading || refreshing ? "animate-spin" : ""}`}
            />
            Refresh
          </Button>
        }
      />

      <Card className="mb-5 p-4">
        <form
          onSubmit={handleSearchSubmit}
          className="flex flex-col gap-3 lg:flex-row lg:items-end"
        >
          <div className="min-w-0 flex-1">
            <Input
              id="verdict-search"
              label="Search URL, Domain, or User"
              icon={Search}
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search URL, domain, or employee email..."
              rightElement={
                searchInput ? (
                  <button
                    type="button"
                    onClick={handleClearSearch}
                    aria-label="Clear search"
                    className="flex h-8 w-8 items-center justify-center rounded-lg text-text-muted transition-colors hover:bg-elevated hover:text-text-primary cursor-pointer"
                  >
                    <X className="h-4 w-4" />
                  </button>
                ) : null
              }
            />
          </div>

          <div className="w-full lg:w-44">
            <Select
              id="verdict-filter"
              label="Verdict"
              value={verdictFilter}
              onChange={(e) => {
                setPage(1);
                setVerdictFilter(e.target.value);
              }}
            >
              <option value="">All Verdicts</option>
              <option value="phishing">Phishing</option>
              <option value="safe">Safe</option>
            </Select>
          </div>

          <div className="w-full lg:w-48">
            <Select
              id="source-filter"
              label="Decision Source"
              value={sourceFilter}
              onChange={(e) => {
                setPage(1);
                setSourceFilter(e.target.value);
              }}
            >
              <option value="">All Sources</option>
              <option value="ml_model">ML Model</option>
              <option value="cache">Cache</option>
              <option value="allow_list">Allow List</option>
              <option value="block_list">Block List</option>
            </Select>
          </div>

          {hasActiveFilters ? (
            <Button
              variant="ghost"
              onClick={handleResetFilters}
              className="shrink-0"
            >
              <RotateCcw className="h-4 w-4" />
              Reset
            </Button>
          ) : null}
        </form>
      </Card>

      {error ? (
        <div className="mb-5 rounded-xl border border-danger-border bg-danger-soft px-4 py-3 text-sm text-danger">
          {error}
        </div>
      ) : null}

      <div ref={sentinelRef} className="h-px w-full" aria-hidden="true" />
      <Card sticky flatTop={isHeaderStuck}>
        <DataTable
          columns={columns}
          rows={items}
          rowKey={(row) => row.verdict_id}
          loading={loading}
          stickyHeader
          isStuck={isHeaderStuck}
          fixedLayout
          compact
          tableClassName="min-w-[920px]"
          tableRef={tableContainerRef}
          onRowClick={(row) => toggleRowExpanded(row.verdict_id)}
          isRowExpanded={(row) => Boolean(expandedIds[row.verdict_id])}
          getExpandedCellClassName={(row) =>
            row.verdict === "phishing"
              ? "border-l-[3px] border-l-red-500"
              : "border-l-[3px] border-l-emerald-500"
          }
          renderExpandedRow={renderExpandedDetails}
          emptyTitle="No matching verdicts"
          emptyDescription="Click a verdict row once checks are logged to inspect its detection summary."
        />
      </Card>

      <Pagination
        totalItems={total}
        page={page}
        pageSize={pageSize}
        onPageChange={(nextPage) => {
          setPage(nextPage);
          scrollToPageTop("smooth");
        }}
        onPageSizeChange={(next) => {
          setPageSize(next);
          setPage(1);
          scrollToPageTop("smooth");
        }}
        itemLabel="checks"
        loading={loading}
        visible={isTableInView}
      />

      <button
        type="button"
        title="Back to top"
        aria-label="Scroll to top of table"
        onClick={() => scrollToPageTop("smooth")}
        className={`fixed bottom-20 right-6 z-30 flex h-9 w-9 items-center justify-center rounded-full border border-border-subtle bg-surface text-text-secondary shadow-md transition-all duration-200 hover:border-accent hover:text-text-primary cursor-pointer ${
          showScrollTop
            ? "opacity-100 translate-y-0"
            : "pointer-events-none translate-y-2 opacity-0"
        }`}
      >
        <ArrowUp className="h-4 w-4" />
      </button>

      <ConfirmModal
        open={Boolean(modalState)}
        actionType={modalState?.actionType || "allow"}
        domain={modalState?.domain || ""}
        loading={modalSubmitting}
        error={modalError}
        onConfirm={handleConfirmTriage}
        onClose={() => {
          if (modalSubmitting) return;
          setModalState(null);
          setModalError("");
        }}
      />
    </div>
  );
}
