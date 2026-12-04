import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Plus, RefreshCw, Search, Trash2, X } from "lucide-react";
import { useAuth } from "../../context/AuthContext";
import { useToast } from "../../context/ToastContext";
import { createListEntry, deleteListEntry, fetchLists } from "../../api/lists";
import { useElementInView } from "../../hooks/useElementInView";
import { useStickyHeader } from "../../hooks/useStickyHeader";
import { HighlightText } from "../../components/HighlightText";
import { PageHeader } from "../../components/layout/PageHeader";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Card, CardHeader } from "../../components/ui/Card";
import { ConfirmModal } from "../../components/ui/ConfirmModal";
import { DataTable } from "../../components/ui/DataTable";
import { Input, Select } from "../../components/ui/Input";
import { Pagination, paginateItems } from "../../components/ui/Pagination";
import { formatTimestamp } from "../../utils/formatters";
import {
  buildAuthScope,
  buildCacheKey,
  getCachedData,
  hasPayloadChanged,
  invalidateCache,
  setCachedData,
} from "../../utils/queryCache";

export function ListsView({ onListsChanged = null }) {
  const { serverUrl, apiKey } = useAuth();
  const toast = useToast();
  const [entries, setEntries] = useState([]);
  const [filterType, setFilterType] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");

  const [listType, setListType] = useState("allow");
  const [matchType, setMatchType] = useState("domain");
  const [pattern, setPattern] = useState("");
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const [pendingRemove, setPendingRemove] = useState(null);
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState("");
  const { sentinelRef, isHeaderStuck } = useStickyHeader();
  const tableContainerRef = useRef(null);
  const requestSeqRef = useRef(0);
  const isTableInView = useElementInView(tableContainerRef);

  const loadEntries = useCallback(
    async ({ force = false } = {}) => {
      const reqId = ++requestSeqRef.current;
      const scope = buildAuthScope({ serverUrl, apiKey });
      const cacheKey = buildCacheKey("/api/lists", { list_type: filterType || undefined });
      const cached = force ? null : getCachedData(cacheKey, { scope });

      if (cached) {
        setEntries(cached.data || []);
        setLoading(false);
      } else if (!force) {
        setLoading(true);
      }
      if (force) {
        setRefreshing(true);
      }
      setError("");

      try {
        const data = await fetchLists(
          { serverUrl, apiKey },
          { listType: filterType || undefined }
        );
        if (reqId !== requestSeqRef.current) return;
        const normalized = data || [];
        setCachedData(cacheKey, normalized, { scope });
        if (!cached || hasPayloadChanged(cached.data, normalized)) {
          setEntries(normalized);
        }
      } catch (err) {
        if (reqId !== requestSeqRef.current) return;
        if (!cached) {
          setError(err instanceof Error ? err.message : "Failed to load allow/block lists.");
        }
      } finally {
        if (reqId === requestSeqRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [serverUrl, apiKey, filterType]
  );

  useEffect(() => {
    loadEntries();
  }, [loadEntries]);

  const handleAdd = async (event) => {
    event.preventDefault();
    const trimmedPattern = pattern.trim();
    if (!trimmedPattern) return;

    setError("");
    setSubmitting(true);
    try {
      const created = await createListEntry(
        { serverUrl, apiKey },
        {
          list_type: listType,
          match_type: matchType,
          pattern: trimmedPattern,
          note: note.trim(),
          created_by: "admin",
        }
      );
      invalidateCache("/api/lists");
      invalidateCache("/api/verdicts");
      invalidateCache("/api/reports");

      setPattern("");
      setNote("");
      setPage(1);
      const listLabel = listType === "allow" ? "Allow List" : "Block List";
      if (created?.already_covered) {
        toast.info(`Already covered by Domain rule: ${created.pattern}`);
      } else if (created?.replaced_rule_type) {
        const prevLabel = created.replaced_rule_type === "block" ? "Block" : "Allow";
        toast.success(
          `Replaced ${prevLabel} rule and added ${created.pattern} to ${listLabel}`
        );
      } else {
        toast.success(`${created?.pattern || trimmedPattern} added to ${listLabel}`);
      }
      await Promise.all([
        loadEntries({ force: true }),
        onListsChanged ? onListsChanged() : Promise.resolve(),
      ]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not add rule.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmRemove = async () => {
    if (!pendingRemove) return;
    setRemoving(true);
    setRemoveError("");
    setError("");
    try {
      await deleteListEntry({ serverUrl, apiKey }, pendingRemove.id);
      invalidateCache("/api/lists");
      invalidateCache("/api/verdicts");
      invalidateCache("/api/reports");
      const removedPattern = pendingRemove.pattern;
      setPendingRemove(null);
      toast.success(`Removed ${removedPattern} from override rules`);
      await Promise.all([
        loadEntries({ force: true }),
        onListsChanged ? onListsChanged() : Promise.resolve(),
      ]);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not remove rule.";
      setRemoveError(message);
      toast.error(message);
    } finally {
      setRemoving(false);
    }
  };

  const filteredEntries = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return entries;
    return entries.filter((row) => {
      const patternText = String(row.pattern || "").toLowerCase();
      const noteText = String(row.note || "").toLowerCase();
      return patternText.includes(query) || noteText.includes(query);
    });
  }, [entries, searchQuery]);

  const columns = [
    {
      key: "list_type",
      label: "List",
      render: (row) => <Badge tone={row.list_type}>{row.list_type}</Badge>,
    },
    {
      key: "match_type",
      label: "Scope",
      render: (row) => (
        <span className="inline-flex items-center rounded-md border border-[#E4E4E7] bg-[#F4F4F5] px-2 py-0.5 text-xs font-medium text-[#3F3F46] dark:border-[#2E2E34] dark:bg-[#1E1E22] dark:text-[#A1A1AA]">
          {row.match_type === "url" ? "URL" : "Domain"}
        </span>
      ),
    },
    {
      key: "pattern",
      label: "Domain or URL Pattern",
      render: (row) => (
        <span className="font-mono text-xs font-medium text-text-primary break-all">
          <HighlightText text={row.pattern} query={searchQuery} />
        </span>
      ),
    },
    {
      key: "note",
      label: "Admin Note",
      render: (row) => (
        <span className="text-xs text-text-secondary">
          {row.note ? <HighlightText text={row.note} query={searchQuery} /> : "—"}
        </span>
      ),
    },
    {
      key: "created_at",
      label: "Added",
      render: (row) => (
        <span
          className="text-xs text-text-muted tabular-nums whitespace-nowrap"
          title={row.created_at || undefined}
        >
          {formatTimestamp(row.created_at, { includeSeconds: true })}
        </span>
      ),
    },
    {
      key: "actions",
      label: "Actions",
      headerClassName: "text-right pr-5 whitespace-nowrap",
      cellClassName: "text-right last:pr-0 whitespace-nowrap",
      render: (row) => (
        <div className="flex items-center justify-end pr-5">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setRemoveError("");
              setPendingRemove(row);
            }}
            title={`Remove ${row.pattern}`}
          >
            <Trash2 className="h-3.5 w-3.5 text-danger" />
            Remove
          </Button>
        </div>
      ),
    },
  ];

  const {
    pagedItems: pagedEntries,
    totalItems: totalEntries,
    safePage,
  } = paginateItems(filteredEntries, page, pageSize);

  const canSubmit = Boolean(pattern.trim()) && !submitting;

  return (
    <div className="pb-24">
      <PageHeader
        title="Allow & Block Lists"
        description="Manage organization-wide policy overrides. Block rules stop threats immediately; Allow rules bypass automated ML warnings."
        action={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => loadEntries({ force: true })}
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

      <Card className="mb-6">
        <CardHeader
          title="Add Override Rule"
          description="Use Domain scope for an entire site (e.g. youtube.com) or URL scope for one exact link."
        />
        <form onSubmit={handleAdd} className="flex flex-col gap-3 p-5 lg:flex-row lg:items-end">
          <div className="w-full shrink-0 lg:w-36">
            <Select
              id="list-type-select"
              label="Rule Type"
              size="compact"
              value={listType}
              onChange={(e) => setListType(e.target.value)}
            >
              <option value="allow">Allow (Safe)</option>
              <option value="block">Block (Unsafe)</option>
            </Select>
          </div>
          <div className="w-full shrink-0 lg:w-32">
            <Select
              id="match-type-select"
              label="Match Scope"
              size="compact"
              value={matchType}
              onChange={(e) => setMatchType(e.target.value)}
            >
              <option value="domain">Domain</option>
              <option value="url">URL</option>
            </Select>
          </div>
          <div className="w-full min-w-0 flex-1">
            <Input
              id="pattern-input"
              label={matchType === "domain" ? "Domain" : "URL"}
              size="compact"
              required
              value={pattern}
              onChange={(e) => setPattern(e.target.value)}
              placeholder={
                matchType === "domain" ? "company-portal.com" : "https://example.com/path"
              }
            />
          </div>
          <div className="w-full shrink-0 lg:w-48 xl:w-56">
            <Input
              id="note-input"
              label="Admin Note (Optional)"
              size="compact"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Approved SaaS vendor"
            />
          </div>
          <Button type="submit" size="compact" disabled={!canSubmit} className="w-full shrink-0 lg:w-auto">
            <Plus className="h-4 w-4" />
            {submitting ? "Adding..." : "Add Rule"}
          </Button>
        </form>
      </Card>

      {error ? (
        <div className="mb-5 rounded-xl border border-danger-border bg-danger-soft px-4 py-3 text-sm text-danger">
          {error}
        </div>
      ) : null}

      <Card sticky>
        <CardHeader
          title="Active Override Rules"
          action={
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="relative flex w-full items-center sm:w-64">
                <Search
                  className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-text-muted"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setPage(1);
                  }}
                  placeholder="Search domain, URL, or note..."
                  aria-label="Search active override rules"
                  className="h-9 w-full rounded-xl border border-border-strong bg-surface pl-8 pr-8 text-xs text-text-primary placeholder:text-text-muted transition-colors focus:border-accent focus:outline-none focus:ring-3 focus:ring-accent/15"
                />
                {searchQuery ? (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery("");
                      setPage(1);
                    }}
                    aria-label="Clear search"
                    className="absolute right-1.5 flex h-6 w-6 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-elevated hover:text-text-primary cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                ) : null}
              </div>

              <div className="flex gap-1.5">
                {[
                  { id: "", label: "All" },
                  { id: "allow", label: "Allow" },
                  { id: "block", label: "Block" },
                ].map((tab) => (
                  <Button
                    key={tab.id || "all"}
                    variant={filterType === tab.id ? "primary" : "secondary"}
                    size="sm"
                    onClick={() => {
                      setFilterType(tab.id);
                      setPage(1);
                    }}
                  >
                    {tab.label}
                  </Button>
                ))}
              </div>
            </div>
          }
        />
        <div ref={sentinelRef} className="pointer-events-none -mt-px h-px w-full" aria-hidden="true" />
        <DataTable
          columns={columns}
          rows={pagedEntries}
          rowKey={(row) => row.id}
          loading={loading}
          stickyHeader
          isStuck={isHeaderStuck}
          compact
          tableRef={tableContainerRef}
          emptyTitle={searchQuery.trim() ? "No matching override rules" : "No rules in this list"}
          emptyDescription={
            searchQuery.trim()
              ? "Try a different domain, URL, or note search term."
              : "Add a domain or URL above to override ML verdicts."
          }
        />
      </Card>

      <Pagination
        totalItems={totalEntries}
        page={safePage}
        pageSize={pageSize}
        onPageChange={setPage}
        onPageSizeChange={(next) => {
          setPageSize(next);
          setPage(1);
        }}
        itemLabel="rules"
        loading={loading}
        visible={isTableInView}
      />

      <ConfirmModal
        open={Boolean(pendingRemove)}
        actionType="remove"
        domain={pendingRemove?.pattern || ""}
        loading={removing}
        error={removeError}
        onConfirm={handleConfirmRemove}
        onClose={() => {
          if (removing) return;
          setPendingRemove(null);
          setRemoveError("");
        }}
      />
    </div>
  );
}
