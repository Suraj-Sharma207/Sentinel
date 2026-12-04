import { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  CheckCircle2,
  Flag,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { useAuth } from "../../context/AuthContext";
import { useToast } from "../../context/ToastContext";
import { upsertDomainRule } from "../../api/lists";
import { fetchVerdictStats } from "../../api/verdicts";
import { useStickyHeader } from "../../hooks/useStickyHeader";
import { PageHeader } from "../../components/layout/PageHeader";
import { Button } from "../../components/ui/Button";
import { Card, CardHeader } from "../../components/ui/Card";
import { ConfirmModal } from "../../components/ui/ConfirmModal";
import { DataTable } from "../../components/ui/DataTable";
import { MetricCard } from "../../components/ui/MetricCard";
import { formatTimestamp } from "../../utils/formatters";
import {
  buildAuthScope,
  buildCacheKey,
  getCachedData,
  hasPayloadChanged,
  invalidateCache,
  setCachedData,
} from "../../utils/queryCache";

function formatFreshnessLabel(updatedAt, nowMs) {
  if (!updatedAt) return "";
  const elapsedSec = Math.max(0, Math.floor((nowMs - updatedAt) / 1000));
  if (elapsedSec < 45) return "Updated just now";
  const elapsedMin = Math.floor(elapsedSec / 60);
  if (elapsedMin < 60) return `Updated ${elapsedMin}m ago`;
  const elapsedHr = Math.floor(elapsedMin / 60);
  return `Updated ${elapsedHr}h ago`;
}

export function DashboardView({ onNavigate, onStatsChanged }) {
  const { serverUrl, apiKey } = useAuth();
  const toast = useToast();
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [lastUpdatedAt, setLastUpdatedAt] = useState(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [modalDomain, setModalDomain] = useState("");
  const [modalSubmitting, setModalSubmitting] = useState(false);
  const [modalError, setModalError] = useState("");
  const requestSeqRef = useRef(0);
  const { sentinelRef, isHeaderStuck } = useStickyHeader();

  const loadStats = useCallback(
    async ({ silent = false, force = false } = {}) => {
      const reqId = ++requestSeqRef.current;
      const scope = buildAuthScope({ serverUrl, apiKey });
      const cacheKey = buildCacheKey("/api/verdicts/stats");
      const cached = force ? null : getCachedData(cacheKey, { scope });

      if (cached) {
        setStats(cached.data);
        setLastUpdatedAt(cached.updatedAt);
        setNowMs(Date.now());
        setLoading(false);
      } else if (!silent && !force) {
        setLoading(true);
      }
      if (force) {
        setRefreshing(true);
      }
      setError("");

      try {
        const data = await fetchVerdictStats({ serverUrl, apiKey });
        if (reqId !== requestSeqRef.current) return;
        setCachedData(cacheKey, data, { scope });
        if (!cached || hasPayloadChanged(cached.data, data)) {
          setStats(data);
        }
        const timestamp = Date.now();
        setLastUpdatedAt(timestamp);
        setNowMs(timestamp);
      } catch (err) {
        if (reqId !== requestSeqRef.current) return;
        const message =
          err instanceof Error ? err.message : "Failed to load dashboard statistics.";
        if (!cached) {
          setError(message);
          if (!silent) {
            toast.error(message);
          }
        }
      } finally {
        if (reqId === requestSeqRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [serverUrl, apiKey]
  );

  useEffect(() => {
    loadStats();
  }, [loadStats]);

  useEffect(() => {
    if (!lastUpdatedAt) return undefined;
    const timer = setInterval(() => setNowMs(Date.now()), 30000);
    return () => clearInterval(timer);
  }, [lastUpdatedAt]);

  const handleRefresh = async () => {
    await Promise.all([
      loadStats({ force: true }),
      onStatsChanged ? onStatsChanged() : Promise.resolve(),
    ]);
  };

  const handleConfirmAllow = async (note) => {
    const domain = modalDomain;
    if (!domain) return;

    setModalSubmitting(true);
    setModalError("");
    setError("");

    try {
      const result = await upsertDomainRule(
        { serverUrl, apiKey },
        {
          domain,
          listType: "allow",
          note,
          createdBy: "admin",
        }
      );

      const normalizedTarget = domain.trim().toLowerCase();
      setStats((prev) =>
        prev
          ? {
              ...prev,
              top_flagged_domains: (prev.top_flagged_domains || []).filter(
                (item) => String(item.domain || "").trim().toLowerCase() !== normalizedTarget
              ),
            }
          : prev
      );

      invalidateCache("/api/verdicts");
      invalidateCache("/api/lists");
      invalidateCache("/api/reports");

      setModalDomain("");
      if (result.status === "moved") {
        toast.success(`${domain} moved from Block List to Allow List`);
      } else if (result.status === "exists") {
        toast.info(`${domain} is already on the Allow List`);
      } else {
        toast.success(`${domain} added to Allow List`);
      }
      await Promise.all([
        loadStats({ silent: true, force: true }),
        onStatsChanged ? onStatsChanged() : Promise.resolve(),
      ]);
    } catch (err) {
      const message = err instanceof Error ? err.message : `Could not allow '${domain}'.`;
      setModalError(message);
      toast.error(message);
    } finally {
      setModalSubmitting(false);
    }
  };

  const totalChecks = stats?.total_checks ?? 0;
  const phishingBlocked = stats?.phishing_blocked ?? 0;
  const safeChecks = stats?.safe_checks ?? 0;
  const openReports = stats?.open_reports ?? 0;

  const phishingSubtext =
    totalChecks > 0
      ? `${Math.round((phishingBlocked / totalChecks) * 100)}% of checked traffic`
      : "Stopped before page load";
  const safeSubtext =
    totalChecks > 0
      ? `${Math.round((safeChecks / totalChecks) * 100)}% verified safe`
      : "Verified safe or allow-listed";
  const reportsSubtext =
    openReports === 0 ? "No pending staff reviews" : "Awaiting IT review";

  const topDomains = (stats?.top_flagged_domains || []).slice(0, 5);
  const maxDomainCount = Math.max(...topDomains.map((item) => item.count || 0), 1);
  const freshnessLabel = formatFreshnessLabel(lastUpdatedAt, nowMs);

  const domainColumns = [
    {
      key: "domain",
      label: "Flagged Domain",
      render: (row) => (
        <span
          className="block max-w-xs truncate font-mono text-sm font-medium text-text-primary"
          title={row.domain}
        >
          {row.domain}
        </span>
      ),
    },
    {
      key: "count",
      label: "Phishing Blocks",
      render: (row) => {
        const widthPercent = Math.max(8, Math.round((row.count / maxDomainCount) * 100));
        return (
          <div className="flex items-center gap-3">
            <span className="w-8 text-right text-sm font-semibold tabular-nums text-text-primary">
              {row.count}
            </span>
            <div
              className="h-1.5 w-24 overflow-hidden rounded-full bg-[#E4E4E7] dark:bg-[#222226]"
              aria-hidden="true"
            >
              <div
                className="h-full rounded-full bg-red-600 transition-all duration-300 dark:bg-red-500"
                style={{ width: `${widthPercent}%` }}
              />
            </div>
          </div>
        );
      },
    },
    {
      key: "last_seen",
      label: "Last Flagged",
      render: (row) => (
        <span className="text-xs text-text-secondary tabular-nums whitespace-nowrap">
          {formatTimestamp(row.last_seen)}
        </span>
      ),
    },
    {
      key: "actions",
      label: "Actions",
      headerClassName: "text-right",
      cellClassName: "text-right",
      render: (row) => (
        <div className="flex items-center justify-end gap-3">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => onNavigate("verdicts", { search: row.domain })}
          >
            <Search className="h-3.5 w-3.5" />
            Inspect
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setModalError("");
              setModalDomain(row.domain);
            }}
            className="border border-transparent hover:border-emerald-200 hover:bg-emerald-50 hover:text-emerald-700 dark:hover:border-emerald-500/30 dark:hover:bg-emerald-500/10 dark:hover:text-emerald-400"
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            Allow
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div>
      <PageHeader
        title="Security Overview"
        description="Real-time all-time summary of checked staff links, blocked threats, and pending reports."
        action={
          <div className="flex items-center gap-3">
            {freshnessLabel ? (
              <span className="text-xs text-text-muted tabular-nums">{freshnessLabel}</span>
            ) : null}
            <Button
              variant="secondary"
              size="sm"
              onClick={handleRefresh}
              disabled={loading || refreshing}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading || refreshing ? "animate-spin" : ""}`}
              />
              Refresh
            </Button>
          </div>
        }
      />

      {error ? (
        <div className="mb-6 rounded-xl border border-danger-border bg-danger-soft px-4 py-3 text-sm text-danger">
          {error}
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard
          label="Total Links Checked"
          value={totalChecks}
          loading={loading}
          subtext="Extension & API scans"
          icon={Activity}
          tone="accent"
          onClick={() => onNavigate("verdicts")}
          actionTitle="View all checks in Verdict History"
        />
        <MetricCard
          label="Phishing Blocked"
          value={phishingBlocked}
          loading={loading}
          subtext={phishingSubtext}
          icon={ShieldAlert}
          tone="danger"
          onClick={() => onNavigate("verdicts", { verdict: "phishing" })}
          actionTitle="Filter Verdict History by Phishing"
        />
        <MetricCard
          label="Safe Links Allowed"
          value={safeChecks}
          loading={loading}
          subtext={safeSubtext}
          icon={CheckCircle2}
          tone="safe"
          onClick={() => onNavigate("verdicts", { verdict: "safe" })}
          actionTitle="Filter Verdict History by Safe"
        />
        <MetricCard
          label="Open Staff Reports"
          value={openReports}
          loading={loading}
          subtext={reportsSubtext}
          subtextTone={loading ? "neutral" : openReports === 0 ? "safe" : "warning"}
          icon={Flag}
          tone={openReports === 0 ? "safe" : "warning"}
          onClick={() => onNavigate("reports")}
          actionTitle="Open Staff Reports queue"
        />
      </div>

      <Card sticky className="mt-6">
        <CardHeader
          title="Top Flagged Domains"
          description="Top 5 most frequently blocked phishing domains across your organization."
          action={
            <Button variant="ghost" size="sm" onClick={() => onNavigate("verdicts")}>
              View Full History
            </Button>
          }
        />
        <div ref={sentinelRef} className="pointer-events-none -mt-px h-px w-full" aria-hidden="true" />
        <DataTable
          columns={domainColumns}
          rows={topDomains}
          rowKey={(row) => row.domain}
          loading={loading}
          stickyHeader
          isStuck={isHeaderStuck}
          emptyTitle="No phishing domains flagged yet"
          emptyDescription="Flagged domains will appear here once staff click suspicious links."
        />
      </Card>

      <ConfirmModal
        open={Boolean(modalDomain)}
        actionType="allow"
        domain={modalDomain}
        loading={modalSubmitting}
        error={modalError}
        onConfirm={handleConfirmAllow}
        onClose={() => {
          if (modalSubmitting) return;
          setModalDomain("");
          setModalError("");
        }}
      />
    </div>
  );
}
