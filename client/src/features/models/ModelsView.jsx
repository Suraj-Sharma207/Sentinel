import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Award,
  Check,
  CheckCircle2,
  Cpu,
  Eye,
  Loader2,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Target,
} from "lucide-react";
import { useAuth } from "../../context/AuthContext";
import { useToast } from "../../context/ToastContext";
import {
  activateModel,
  fetchModels,
  fetchRetrainStatus,
  triggerRetrain,
} from "../../api/models";
import { useElementInView } from "../../hooks/useElementInView";
import { useStickyHeader } from "../../hooks/useStickyHeader";
import { InfoTooltip } from "../../components/InfoTooltip";
import { PageHeader } from "../../components/layout/PageHeader";
import { Button } from "../../components/ui/Button";
import { Card, CardHeader } from "../../components/ui/Card";
import { ConfirmModal } from "../../components/ui/ConfirmModal";
import { DataTable } from "../../components/ui/DataTable";
import { MetricCard } from "../../components/ui/MetricCard";
import { Pagination, paginateItems } from "../../components/ui/Pagination";
import { MetricCardSkeleton, Skeleton } from "../../components/ui/Skeleton";
import { formatPercent, formatTimestamp } from "../../utils/formatters";
import {
  buildAuthScope,
  buildCacheKey,
  getCachedData,
  hasPayloadChanged,
  invalidateCache,
  setCachedData,
} from "../../utils/queryCache";

export function ModelsView({ onModelsChanged = null }) {
  const { serverUrl, apiKey } = useAuth();
  const toast = useToast();
  const [models, setModels] = useState([]);
  const [inspectedId, setInspectedId] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [pendingActivate, setPendingActivate] = useState(null);
  const [activating, setActivating] = useState(false);
  const [activateError, setActivateError] = useState("");
  const [retrainState, setRetrainState] = useState({
    status: "idle",
    new_version: null,
    message: null,
    error: null,
    progress: 0,
    stage: null,
    new_verified_samples: 0,
    total_verified_samples: 0,
  });
  const [trainProgress, setTrainProgress] = useState(0);
  const [completingVisual, setCompletingVisual] = useState(false);
  const [retrainConfirmOpen, setRetrainConfirmOpen] = useState(false);
  const [retrainingStarting, setRetrainingStarting] = useState(false);
  const [retrainModalError, setRetrainModalError] = useState("");
  const wasRetrainRunningRef = useRef(false);
  const backendProgressRef = useRef(0);
  const completeTimeoutRef = useRef(null);
  const { sentinelRef, isHeaderStuck } = useStickyHeader();
  const matrixRef = useRef(null);
  const tableContainerRef = useRef(null);
  const requestSeqRef = useRef(0);
  const isTableInView = useElementInView(tableContainerRef);

  useEffect(() => {
    return () => {
      if (completeTimeoutRef.current) {
        window.clearTimeout(completeTimeoutRef.current);
      }
    };
  }, []);

  const loadModels = useCallback(
    async ({ focusVersion = "", force = false } = {}) => {
      const reqId = ++requestSeqRef.current;
      const scope = buildAuthScope({ serverUrl, apiKey });
      const modelsKey = buildCacheKey("/api/models");
      const statusKey = buildCacheKey("/api/models/retrain/status");
      const cachedModels = force ? null : getCachedData(modelsKey, { scope });
      const cachedStatus = force ? null : getCachedData(statusKey, { scope });

      if (cachedModels) {
        const prevModels = cachedModels.data || [];
        setModels(prevModels);
        if (focusVersion) {
          const match = prevModels.find((m) => m.version === focusVersion);
          if (match) {
            setInspectedId(match.id);
          }
        }
        setLoading(false);
      } else if (!force) {
        setLoading(true);
      }
      if (cachedStatus?.data) {
        setRetrainState(cachedStatus.data);
      }
      if (force) {
        setRefreshing(true);
      }
      setError("");

      try {
        const [modelsResult, statusResult] = await Promise.allSettled([
          fetchModels({ serverUrl, apiKey }),
          fetchRetrainStatus({ serverUrl, apiKey }),
        ]);
        if (reqId !== requestSeqRef.current) return;

        if (modelsResult.status === "fulfilled") {
          const nextModels = modelsResult.value || [];
          setCachedData(modelsKey, nextModels, { scope });
          if (!cachedModels || hasPayloadChanged(cachedModels.data, nextModels)) {
            setModels(nextModels);
          }
          if (focusVersion) {
            const match = nextModels.find((m) => m.version === focusVersion);
            if (match) {
              setInspectedId(match.id);
            }
          }
        } else {
          throw modelsResult.reason;
        }

        if (statusResult.status === "fulfilled" && statusResult.value) {
          const nextStatus = statusResult.value;
          setCachedData(statusKey, nextStatus, { scope });
          if (!cachedStatus || hasPayloadChanged(cachedStatus.data, nextStatus)) {
            setRetrainState(nextStatus);
          }
          if (nextStatus.status === "running") {
            wasRetrainRunningRef.current = true;
            const serverPct = Math.max(8, Math.min(95, Number(nextStatus.progress || 8)));
            backendProgressRef.current = serverPct;
            setTrainProgress((prev) => Math.max(prev, serverPct));
          }
        }
      } catch (err) {
        if (reqId !== requestSeqRef.current) return;
        const message = err instanceof Error ? err.message : "Failed to load model versions.";
        if (!cachedModels) {
          setError(message);
          toast.error(message);
        }
      } finally {
        if (reqId === requestSeqRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [serverUrl, apiKey, toast]
  );

  useEffect(() => {
    loadModels();
  }, [loadModels]);

  useEffect(() => {
    backendProgressRef.current = Number(retrainState.progress || 0);
    if (retrainState.status === "running" && retrainState.progress > 0) {
      setTrainProgress((prev) => Math.max(prev, Math.min(95, Number(retrainState.progress))));
    }
  }, [retrainState.status, retrainState.progress]);

  useEffect(() => {
    if (retrainState.status !== "running") return undefined;

    setTrainProgress((prev) => Math.max(prev, Math.min(95, backendProgressRef.current || 8), 8));
    const timerId = window.setInterval(() => {
      setTrainProgress((prev) => {
        const backendPct = Math.min(95, Number(backendProgressRef.current || 0));
        const base = Math.max(prev, backendPct, 8);
        if (base >= 92) return Math.max(base, backendPct);
        const step = Math.max(0.35, (92 - base) * 0.032);
        return Math.min(92, base + step);
      });
    }, 250);

    return () => window.clearInterval(timerId);
  }, [retrainState.status]);

  useEffect(() => {
    if (retrainState.status !== "running") return undefined;

    wasRetrainRunningRef.current = true;
    let cancelled = false;

    const pollStatus = async () => {
      try {
        const nextStatus = await fetchRetrainStatus({ serverUrl, apiKey });
        if (cancelled || !nextStatus) return;
        setRetrainState(nextStatus);

        if (nextStatus.status === "completed") {
          wasRetrainRunningRef.current = false;
          if (completeTimeoutRef.current) {
            window.clearTimeout(completeTimeoutRef.current);
          }
          setCompletingVisual(true);
          setTrainProgress(100);
          completeTimeoutRef.current = window.setTimeout(() => {
            setCompletingVisual(false);
            setTrainProgress(0);
          }, 500);

          invalidateCache("/api/models");
          invalidateCache("/health");
          const versionTag = nextStatus.new_version || "new candidate";
          await loadModels({ focusVersion: nextStatus.new_version || "", force: true });
          toast.success(
            `Model ${versionTag} trained — review metrics and click Activate when ready`
          );
        } else if (nextStatus.status === "failed") {
          invalidateCache("/api/models");
          wasRetrainRunningRef.current = false;
          if (completeTimeoutRef.current) {
            window.clearTimeout(completeTimeoutRef.current);
          }
          setCompletingVisual(false);
          setTrainProgress(0);

          const rawError = String(nextStatus.error || "");
          const friendlyFailure = /below minimum threshold/i.test(rawError)
            ? "New model candidate did not meet the minimum quality threshold. The active model was kept unchanged."
            : "Model retraining could not be completed. Please try again.";
          toast.error(friendlyFailure);
        }
      } catch {
        // Transient network poll error; retry on next interval tick.
      }
    };

    const intervalId = window.setInterval(pollStatus, 2500);
    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [retrainState.status, serverUrl, apiKey, loadModels, toast]);

  const activeModel = models.find((m) => m.is_active) || models[0] || null;
  const inspectedModel =
    models.find((m) => m.id === inspectedId) || activeModel || null;
  const isInspectingOther = Boolean(
    inspectedModel && activeModel && inspectedModel.id !== activeModel.id
  );

  const chronologicalModels = useMemo(() => {
    return [...models].sort((a, b) => {
      const timeA = a?.created_at ? new Date(a.created_at).getTime() : 0;
      const timeB = b?.created_at ? new Date(b.created_at).getTime() : 0;
      if (timeB !== timeA) {
        return timeB - timeA;
      }
      return String(b?.id || "").localeCompare(String(a?.id || ""));
    });
  }, [models]);

  const sortedModels = useMemo(() => {
    return [...chronologicalModels].sort(
      (a, b) => Number(Boolean(b.is_active)) - Number(Boolean(a.is_active))
    );
  }, [chronologicalModels]);

  const {
    pagedItems: pagedModels,
    totalItems: totalModels,
    safePage,
  } = paginateItems(sortedModels, page, pageSize);

  const deltaByModelId = useMemo(() => {
    const map = {};
    for (let i = 0; i < chronologicalModels.length; i += 1) {
      const current = chronologicalModels[i];
      if (current.is_active) continue;
      const baseline =
        activeModel && activeModel.id !== current.id
          ? activeModel
          : chronologicalModels[i + 1];
      if (!baseline) continue;
      map[current.id] = {
        f1: (current.f1 - baseline.f1) * 100,
        precision: (current.precision - baseline.precision) * 100,
        recall: (current.recall - baseline.recall) * 100,
        roc_auc: (current.roc_auc - baseline.roc_auc) * 100,
      };
    }
    return map;
  }, [chronologicalModels, activeModel]);

  const renderMetricCell = (row, metricKey, strong = false) => {
    const delta = deltaByModelId[row.id]?.[metricKey];
    const showDelta = typeof delta === "number" && Math.abs(delta) >= 0.05;
    const formattedDelta = showDelta ? `${delta > 0 ? "+" : ""}${delta.toFixed(1)}%` : "";

    return (
      <div className="inline-flex flex-col items-center tabular-nums">
        <span
          className={
            strong
              ? "text-xs font-semibold text-text-primary"
              : "text-xs text-text-secondary"
          }
        >
          {formatPercent(row[metricKey], 2)}
        </span>
        {showDelta ? (
          <span
            className={`text-[11px] font-medium leading-tight ${
              delta > 0
                ? "text-emerald-600 dark:text-emerald-400"
                : "text-rose-600 dark:text-rose-400"
            }`}
          >
            {formattedDelta}
          </span>
        ) : null}
      </div>
    );
  };

  const handleInspectVersion = (modelId) => {
    setInspectedId(modelId);
    const rect = matrixRef.current?.getBoundingClientRect();
    if (rect && rect.top < 0) {
      matrixRef.current.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  };

  const handleStartRetrain = async () => {
    setRetrainingStarting(true);
    setRetrainModalError("");
    try {
      const res = await triggerRetrain({ serverUrl, apiKey });
      invalidateCache("/api/models");
      setRetrainConfirmOpen(false);
      wasRetrainRunningRef.current = true;
      if (completeTimeoutRef.current) {
        window.clearTimeout(completeTimeoutRef.current);
      }
      setCompletingVisual(false);
      const initialPct = Math.max(8, Number(res?.progress || 8));
      backendProgressRef.current = initialPct;
      setTrainProgress(initialPct);
      setRetrainState((prev) => ({
        ...prev,
        status: res?.status || "running",
        started_at: res?.started_at || prev.started_at,
        error: null,
        progress: initialPct,
        stage: res?.stage || "Starting training",
        message: res?.message || "Model retraining started in the background.",
      }));
      toast.info("Model retraining started in the background...");
    } catch (err) {
      const isNotFound =
        err?.status === 404 ||
        (err instanceof Error && /^not found$/i.test(err.message.trim()));
      const isConflict = err?.status === 409;
      const isNoFeedback = err?.status === 400;
      const message = isNotFound
        ? "Model retraining is currently unavailable on the server. Please refresh the page and try again, or contact your administrator if the issue persists."
        : isConflict
          ? "A model training job is already in progress. Please wait for the current run to finish."
          : isNoFeedback
            ? "No new verified feedback has been added since the latest model version."
            : "Unable to start model training right now. Check your server connection and try again.";
      setRetrainModalError(message);
      if (isNoFeedback) {
        loadModels();
      }
    } finally {
      setRetrainingStarting(false);
    }
  };

  const handleConfirmActivate = async () => {
    if (!pendingActivate) return;
    setActivating(true);
    setActivateError("");
    try {
      const updated = await activateModel({ serverUrl, apiKey }, pendingActivate.id);
      invalidateCache("/api/models");
      invalidateCache("/health");
      const versionLabel = updated?.version || pendingActivate.version;
      setPendingActivate(null);
      setInspectedId("");
      toast.success(`Activated model version ${versionLabel}`);
      await Promise.all([
        loadModels({ force: true }),
        onModelsChanged ? onModelsChanged() : Promise.resolve(),
      ]);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not activate model version.";
      setActivateError(message);
      toast.error(message);
    } finally {
      setActivating(false);
    }
  };

  const cm = inspectedModel?.confusion_matrix;
  const hasMatrix = Array.isArray(cm) && cm.length === 2;
  const tn = hasMatrix ? Number(cm[0][0] || 0) : 0;
  const fp = hasMatrix ? Number(cm[0][1] || 0) : 0;
  const fn = hasMatrix ? Number(cm[1][0] || 0) : 0;
  const tp = hasMatrix ? Number(cm[1][1] || 0) : 0;
  const testTotal = tn + fp + fn + tp;
  const safeDenom = tn + fp;
  const phishDenom = fn + tp;
  const datasetTotal = Number(inspectedModel?.dataset_summary?.total_samples || 0);
  const splitSubtitle =
    datasetTotal > testTotal && testTotal > 0
      ? `Evaluated on ${testTotal.toLocaleString()} held-out test samples (${Math.round(
          (testTotal / datasetTotal) * 100
        )}% split of ${datasetTotal.toLocaleString()} dataset rows)`
      : `Evaluated on ${testTotal.toLocaleString()} held-out test samples`;

  const safeAllowedPct = safeDenom > 0 ? ((tn / safeDenom) * 100).toFixed(1) : "0.0";
  const falseAlarmPct = safeDenom > 0 ? ((fp / safeDenom) * 100).toFixed(1) : "0.0";
  const missRatePct = phishDenom > 0 ? ((fn / phishDenom) * 100).toFixed(1) : "0.0";
  const phishingCaughtPct = phishDenom > 0 ? ((tp / phishDenom) * 100).toFixed(1) : "0.0";

  const columns = [
    {
      key: "version",
      label: "Version",
      headerClassName: "whitespace-nowrap",
      cellClassName: "whitespace-nowrap",
      render: (row) => (
        <span className="font-mono text-xs font-semibold text-text-primary">{row.version}</span>
      ),
    },
    {
      key: "algorithm",
      label: "Algorithm",
      render: (row) => <span className="text-xs text-text-secondary">{row.algorithm}</span>,
    },
    {
      key: "f1",
      label: "F1 Score",
      headerClassName: "text-center whitespace-nowrap",
      cellClassName: "text-center whitespace-nowrap",
      render: (row) => renderMetricCell(row, "f1", true),
    },
    {
      key: "precision",
      label: "Precision",
      headerClassName: "text-center whitespace-nowrap",
      cellClassName: "text-center whitespace-nowrap",
      render: (row) => renderMetricCell(row, "precision"),
    },
    {
      key: "recall",
      label: "Recall",
      headerClassName: "text-center whitespace-nowrap",
      cellClassName: "text-center whitespace-nowrap",
      render: (row) => renderMetricCell(row, "recall"),
    },
    {
      key: "roc_auc",
      label: "ROC-AUC",
      headerClassName: "text-center whitespace-nowrap",
      cellClassName: "text-center whitespace-nowrap",
      render: (row) => renderMetricCell(row, "roc_auc"),
    },
    {
      key: "created_at",
      label: "Registered",
      headerClassName: "whitespace-nowrap",
      cellClassName: "whitespace-nowrap",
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
      headerClassName: "w-[220px] text-right pr-5 whitespace-nowrap",
      cellClassName: "w-[220px] text-right last:pr-0 whitespace-nowrap",
      render: (row) => {
        const isInspected = inspectedModel?.id === row.id;
        return (
          <div className="inline-flex items-center justify-end gap-2 pr-5">
            {isInspected ? (
              <span className="inline-flex h-8 w-[88px] items-center justify-center gap-1.5 rounded-lg border border-blue-200 bg-[#EFF6FF] text-xs font-medium text-[#2563EB] whitespace-nowrap select-none dark:border-[#3B82F6]/30 dark:bg-[#3B82F6]/15 dark:text-[#60A5FA]">
                <Eye className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Viewing</span>
              </span>
            ) : (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handleInspectVersion(row.id);
                }}
                className="inline-flex h-8 w-[88px] items-center justify-center rounded-lg border border-border-subtle bg-surface text-xs font-medium text-text-secondary whitespace-nowrap transition-colors hover:bg-elevated hover:text-text-primary cursor-pointer"
              >
                Inspect
              </button>
            )}

            {row.is_active ? (
              <span className="inline-flex h-8 w-[96px] items-center justify-center gap-1 rounded-lg border border-safe-border bg-safe-soft text-xs font-medium text-safe whitespace-nowrap select-none">
                <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Activated</span>
              </span>
            ) : (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setActivateError("");
                  setPendingActivate(row);
                }}
                className="inline-flex h-8 w-[96px] items-center justify-center rounded-lg border border-blue-200 bg-[#EFF6FF] text-xs font-medium text-[#2563EB] whitespace-nowrap transition-colors hover:border-[#2563EB] hover:bg-[#2563EB] hover:text-white dark:border-[#3B82F6]/30 dark:bg-[#3B82F6]/10 dark:text-[#60A5FA] dark:hover:bg-[#3B82F6] dark:hover:text-white cursor-pointer"
              >
                Activate
              </button>
            )}
          </div>
        );
      },
    },
  ];

  const isRetraining = retrainState.status === "running";
  const newVerifiedSamples = Number(retrainState.new_verified_samples || 0);
  const candidateVersionLabel = useMemo(() => {
    let highest = null;
    for (const model of models) {
      const match = String(model?.version || "")
        .trim()
        .match(/^v?(\d+)\.(\d+)\.(\d+)$/);
      if (!match) continue;
      const tuple = [Number(match[1]), Number(match[2]), Number(match[3])];
      if (
        !highest ||
        tuple[0] > highest[0] ||
        (tuple[0] === highest[0] && tuple[1] > highest[1]) ||
        (tuple[0] === highest[0] && tuple[1] === highest[1] && tuple[2] > highest[2])
      ) {
        highest = tuple;
      }
    }
    return highest ? `v${highest[0]}.${highest[1]}.${highest[2] + 1}` : "v1.0.0";
  }, [models]);

  const retrainModalDescription =
    "Trains a new Random Forest candidate version by merging verified database feedback with the base dataset on an 80/20 stratified split. Live extension and API traffic stay on the active model until you review metrics and click Activate.";

  const readinessTooltip =
    "Resolve a Staff Report or add a URL-scoped Allow/Block rule to enable retraining. Domain-wide rules and pending reports are not counted.";

  const canRetrain = newVerifiedSamples > 0;
  const retrainBtnToneClass = canRetrain
    ? "border border-transparent bg-[#2563EB] text-white hover:bg-[#1D4ED8] cursor-pointer"
    : "border border-border-subtle bg-elevated text-text-muted cursor-not-allowed";

  return (
    <div className="pb-24">
      <PageHeader
        title="Models & Evaluation Metrics"
        description="Track active classifier performance, held-out test metrics, and version history."
        className="mb-4"
        action={
          <div className="flex flex-wrap items-center gap-2.5">
            {newVerifiedSamples > 0 ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50/80 px-3 py-1 text-xs font-medium text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-400">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                <span>
                  {newVerifiedSamples} new verified {newVerifiedSamples === 1 ? "sample" : "samples"}
                </span>
                <InfoTooltip
                  align="right"
                  text={readinessTooltip}
                  ariaLabel="Verified feedback readiness details"
                />
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-border-subtle bg-elevated px-3 py-1 text-xs font-medium text-text-muted">
                <span>No new feedback yet</span>
                <InfoTooltip
                  align="right"
                  text={readinessTooltip}
                  ariaLabel="Verified feedback readiness details"
                />
              </span>
            )}
            {isRetraining || completingVisual ? (
              (() => {
                const clampedPct = Math.max(
                  0,
                  Math.min(100, completingVisual ? 100 : trainProgress)
                );
                const displayPct = Math.round(clampedPct);
                const progressLabel = `Training... ${displayPct}%`;
                return (
                  <button
                    type="button"
                    disabled
                    aria-busy="true"
                    aria-label={
                      retrainState.stage
                        ? `${progressLabel} (${retrainState.stage})`
                        : progressLabel
                    }
                    className="relative inline-flex h-9 min-w-[152px] items-center justify-center overflow-hidden rounded-lg border border-blue-300 bg-blue-100/80 px-3.5 select-none cursor-wait dark:border-blue-500/40 dark:bg-blue-950/70"
                  >
                    <div
                      aria-hidden="true"
                      style={{ width: `${clampedPct}%` }}
                      className="absolute inset-y-0 left-0 bg-blue-600 transition-all duration-300 ease-out"
                    >
                      <span className="absolute inset-0 animate-pulse bg-gradient-to-r from-transparent via-white/20 to-transparent" />
                    </div>
                    <span className="relative z-10 inline-flex items-center gap-2 whitespace-nowrap text-xs font-semibold tabular-nums text-blue-800 dark:text-blue-200">
                      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                      <span>{progressLabel}</span>
                    </span>
                    <span
                      aria-hidden="true"
                      style={{ clipPath: `inset(0 ${100 - clampedPct}% 0 0)` }}
                      className="pointer-events-none absolute inset-0 z-20 inline-flex items-center justify-center gap-2 whitespace-nowrap px-3.5 text-xs font-semibold tabular-nums text-white transition-[clip-path] duration-300 ease-out"
                    >
                      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                      <span>{progressLabel}</span>
                    </span>
                  </button>
                );
              })()
            ) : (
              <button
                type="button"
                onClick={() => {
                  setRetrainModalError("");
                  setRetrainConfirmOpen(true);
                }}
                disabled={loading || !canRetrain}
                aria-label={
                  canRetrain
                    ? "Retrain Model"
                    : "Retrain Model unavailable until new verified feedback is added"
                }
                className={`inline-flex h-9 min-w-[152px] items-center justify-center gap-1.5 rounded-lg px-3.5 text-xs font-medium transition-colors disabled:cursor-not-allowed ${retrainBtnToneClass}`}
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>Retrain Model</span>
              </button>
            )}
            <Button
              variant="secondary"
              size="sm"
              onClick={() => loadModels({ force: true })}
              disabled={loading || refreshing}
              className="h-9 rounded-xl px-3"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading || refreshing ? "animate-spin" : ""}`}
              />
              Refresh
            </Button>
          </div>
        }
      />

      <div className="space-y-4">
        {error ? (
          <div className="rounded-xl border border-danger-border bg-danger-soft px-4 py-3 text-sm text-danger">
            {error}
          </div>
        ) : null}

        {loading ? (
          <>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <MetricCardSkeleton />
              <MetricCardSkeleton />
              <MetricCardSkeleton />
              <MetricCardSkeleton />
            </div>

            <Card aria-hidden="true">
              <div className="border-b border-border-subtle px-5 py-3.5">
                <Skeleton className="h-4 w-56" />
                <Skeleton className="mt-2 h-3 w-72" />
              </div>
              <div className="grid grid-cols-1 gap-3 p-5 sm:grid-cols-2">
                {Array.from({ length: 4 }).map((_, idx) => (
                  <div
                    key={`cm-skeleton-${idx}`}
                    className="rounded-lg border border-border-subtle bg-elevated/50 p-3.5"
                  >
                    <Skeleton className="h-3 w-40" />
                    <Skeleton className="mt-2 h-7 w-20 rounded-lg" />
                  </div>
                ))}
              </div>
            </Card>
          </>
        ) : inspectedModel ? (
          <>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <MetricCard
                compact
                label={isInspectingOther ? "Inspected F1 Score" : "Active F1 Score"}
                tooltip="Balanced harmonic score combining Precision and Recall on the held-out test set."
                value={formatPercent(inspectedModel.f1, 2)}
                subtext={`${
                  String(inspectedModel.version || "").startsWith("v")
                    ? inspectedModel.version
                    : `v${inspectedModel.version}`
                } · ${String(inspectedModel.algorithm || "")
                  .replace(/Classifier$/i, "")
                  .replace(/([a-z])([A-Z])/g, "$1 $2")}`}
                subtextTitle={`Version ${inspectedModel.version} · ${inspectedModel.algorithm}`}
                icon={Award}
                tone="safe"
              />
              <MetricCard
                compact
                label="Precision"
                tooltip="Share of links flagged as Phishing that were truly malicious (higher means fewer false alarms)."
                tooltipAlign="center"
                value={formatPercent(inspectedModel.precision, 2)}
                subtext="Low false-alarm rate"
                icon={Target}
                tone="accent"
              />
              <MetricCard
                compact
                label="Recall"
                tooltip="Share of actual Phishing links caught by the classifier (higher means fewer missed threats)."
                tooltipAlign="center"
                value={formatPercent(inspectedModel.recall, 2)}
                subtext="Phishing links caught"
                icon={CheckCircle2}
                tone="safe"
              />
              <MetricCard
                compact
                label="ROC-AUC"
                tooltip="Overall ability to distinguish phishing URLs from safe URLs across all threshold settings."
                tooltipAlign="right"
                value={formatPercent(inspectedModel.roc_auc, 2)}
                subtext="Safe vs. phishing separation"
                icon={Cpu}
                tone="accent"
              />
            </div>

            {hasMatrix ? (
              <div ref={matrixRef}>
                <Card>
                  <CardHeader
                    title="Held-Out Test Confusion Matrix"
                    description={splitSubtitle}
                    action={
                      <div className="flex flex-wrap items-center gap-2.5">
                        <span
                          className={`inline-flex items-center rounded-full border px-2.5 py-0.5 font-mono text-xs font-medium ${
                            inspectedModel.is_active
                              ? "border-emerald-200/80 bg-emerald-50/80 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-400"
                              : "border-blue-200/80 bg-blue-50/80 text-blue-700 dark:border-blue-500/30 dark:bg-blue-500/15 dark:text-blue-300"
                          }`}
                        >
                          Viewing {inspectedModel.version} ·{" "}
                          {inspectedModel.is_active ? "Active" : "Candidate"}
                        </span>
                        {isInspectingOther ? (
                          <button
                            type="button"
                            onClick={() => setInspectedId("")}
                            className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline cursor-pointer"
                          >
                            <RotateCcw className="h-3 w-3" />
                            Reset to Active
                          </button>
                        ) : null}
                      </div>
                    }
                  />

                  <div className="p-5">
                    <div className="grid grid-cols-1 items-center gap-x-3.5 gap-y-3 md:grid-cols-[auto_1fr_1fr]">
                      <div className="hidden md:block" aria-hidden="true" />
                      <div className="hidden md:block text-center text-[11px] font-semibold uppercase tracking-wider text-text-muted tabular-nums">
                        Predicted Safe
                      </div>
                      <div className="hidden md:block text-center text-[11px] font-semibold uppercase tracking-wider text-text-muted tabular-nums">
                        Predicted Phishing
                      </div>

                      <div className="whitespace-nowrap text-[11px] font-semibold uppercase tracking-wider text-text-muted md:text-right">
                        Actual Safe
                      </div>
                      <div className="rounded-lg border border-safe-border bg-safe-soft p-3.5">
                        <p className="text-xs font-semibold uppercase tracking-wider text-safe">
                          True Safe (Correctly Allowed)
                        </p>
                        <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                          <span className="text-2xl font-bold tabular-nums text-text-primary">
                            {tn.toLocaleString()}
                          </span>
                          <span className="text-xs font-medium tabular-nums text-safe">
                            · {safeAllowedPct}% safe allowed
                          </span>
                        </div>
                      </div>
                      <div className="rounded-lg border border-warning-border bg-warning-soft p-3.5">
                        <p className="text-xs font-semibold uppercase tracking-wider text-warning">
                          False Positive (Safe Flagged)
                        </p>
                        <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                          <span className="text-2xl font-bold tabular-nums text-text-primary">
                            {fp.toLocaleString()}
                          </span>
                          <span className="text-xs font-medium tabular-nums text-warning">
                            · {falseAlarmPct}% false-alarm rate
                          </span>
                        </div>
                      </div>

                      <div className="mt-2 whitespace-nowrap text-[11px] font-semibold uppercase tracking-wider text-text-muted md:mt-0 md:text-right">
                        Actual Phishing
                      </div>
                      <div className="rounded-lg border border-danger-border bg-danger-soft p-3.5">
                        <p className="text-xs font-semibold uppercase tracking-wider text-danger">
                          False Negative (Phishing Missed)
                        </p>
                        <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                          <span className="text-2xl font-bold tabular-nums text-text-primary">
                            {fn.toLocaleString()}
                          </span>
                          <span className="text-xs font-medium tabular-nums text-danger">
                            · {missRatePct}% miss rate
                          </span>
                        </div>
                      </div>
                      <div className="rounded-lg border border-safe-border bg-safe-soft p-3.5">
                        <p className="text-xs font-semibold uppercase tracking-wider text-safe">
                          True Phishing (Correctly Blocked)
                        </p>
                        <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                          <span className="text-2xl font-bold tabular-nums text-text-primary">
                            {tp.toLocaleString()}
                          </span>
                          <span className="text-xs font-medium tabular-nums text-safe">
                            · {phishingCaughtPct}% phishing caught
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>
                </Card>
              </div>
            ) : null}
          </>
        ) : null}

        <Card sticky>
          <CardHeader title="Registered Model Versions" />
          <div
            ref={sentinelRef}
            className="pointer-events-none -mt-px h-px w-full"
            aria-hidden="true"
          />
          <DataTable
            columns={columns}
            rows={pagedModels}
            rowKey={(row) => row.id}
            loading={loading}
            stickyHeader
            isStuck={isHeaderStuck}
            tableRef={tableContainerRef}
            onRowClick={(row) => handleInspectVersion(row.id)}
            getRowClassName={(row) => {
              if (row.is_active) {
                return "bg-emerald-50/55 hover:bg-emerald-50/80 dark:bg-emerald-500/10 dark:hover:bg-emerald-500/15";
              }
              if (inspectedModel?.id === row.id) {
                return "bg-blue-50/50 hover:bg-blue-50/70 dark:bg-blue-500/10 dark:hover:bg-blue-500/15";
              }
              return "";
            }}
            emptyTitle="No model versions registered"
            emptyDescription="Train a baseline model and restart the API server to seed model_versions."
          />
        </Card>
      </div>

      <Pagination
        totalItems={totalModels}
        page={safePage}
        pageSize={pageSize}
        onPageChange={setPage}
        onPageSizeChange={(next) => {
          setPageSize(next);
          setPage(1);
        }}
        itemLabel="models"
        loading={loading}
        visible={isTableInView}
      />

      <ConfirmModal
        open={Boolean(pendingActivate)}
        actionType="activate"
        domain={pendingActivate?.version || ""}
        titleOverride={
          pendingActivate ? `Activate Model Version ${pendingActivate.version}?` : ""
        }
        descriptionOverride={
          pendingActivate
            ? `Live browser extension and API link checks will immediately use ${pendingActivate.version} (${pendingActivate.algorithm}) for ML verdicts. You can switch back at any time.`
            : ""
        }
        loading={activating}
        error={activateError}
        onConfirm={handleConfirmActivate}
        onClose={() => {
          if (activating) return;
          setPendingActivate(null);
          setActivateError("");
        }}
      />

      <ConfirmModal
        open={retrainConfirmOpen}
        actionType="retrain"
        titleOverride="Train New Model Version?"
        descriptionOverride={retrainModalDescription}
        loading={retrainingStarting}
        error={retrainModalError}
        onConfirm={handleStartRetrain}
        onClose={() => {
          if (retrainingStarting) return;
          setRetrainConfirmOpen(false);
          setRetrainModalError("");
        }}
      >
        <div className="grid grid-cols-3 divide-x divide-border-subtle rounded-xl border border-border-subtle bg-elevated/60 px-2 py-2.5 text-center">
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-wider text-text-muted">
              CANDIDATE
            </p>
            <p className="mt-0.5 font-mono text-xs font-semibold text-text-primary">
              {candidateVersionLabel}
            </p>
          </div>
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-wider text-text-muted">
              NEW SAMPLES
            </p>
            <p className="mt-0.5 text-xs font-semibold tabular-nums text-text-primary">
              {newVerifiedSamples.toLocaleString()}
            </p>
          </div>
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-wider text-text-muted">
              EST. TIME
            </p>
            <p className="mt-0.5 text-xs font-semibold tabular-nums text-text-primary">
              ~15–30s
            </p>
          </div>
        </div>

        {newVerifiedSamples === 0 ? (
          <div className="mt-3 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 text-xs leading-relaxed text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              No new resolved reports or URL rules have been added since the latest model version.
              Retraining now will train on unchanged data.
            </span>
          </div>
        ) : null}
      </ConfirmModal>
    </div>
  );
}
