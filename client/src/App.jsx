import { useCallback, useEffect, useState } from "react";
import { AuthProvider, useAuth } from "./context/AuthContext";
import { ThemeProvider } from "./context/ThemeContext";
import { ToastProvider } from "./context/ToastContext";
import { fetchHealth } from "./api/models";
import { fetchVerdictStats } from "./api/verdicts";
import { AppShell } from "./components/layout/AppShell";
import { AdminLoginView } from "./features/auth/AdminLoginView";
import { DashboardView } from "./features/dashboard/DashboardView";
import { VerdictsView } from "./features/verdicts/VerdictsView";
import { ListsView } from "./features/lists/ListsView";
import { ReportsView } from "./features/reports/ReportsView";
import { ModelsView } from "./features/models/ModelsView";
import {
  buildAuthScope,
  buildCacheKey,
  getCachedData,
  hasPayloadChanged,
  setCachedData,
} from "./utils/queryCache";

function ConsoleContent() {
  const { isAuthenticated, serverUrl, apiKey } = useAuth();
  const [activePage, setActivePage] = useState("dashboard");
  const [verdictPrefill, setVerdictPrefill] = useState(null);
  const [health, setHealth] = useState(null);
  const [healthLoading, setHealthLoading] = useState(true);
  const [openReportsCount, setOpenReportsCount] = useState(0);

  const refreshMeta = useCallback(
    async ({ force = false } = {}) => {
      if (!isAuthenticated) return;
      const scope = buildAuthScope({ serverUrl, apiKey });
      const healthKey = buildCacheKey("/health");
      const statsKey = buildCacheKey("/api/verdicts/stats");
      const cachedHealth = force ? null : getCachedData(healthKey, { scope });
      const cachedStats = force ? null : getCachedData(statsKey, { scope });

      if (cachedHealth) {
        setHealth(cachedHealth.data);
        setHealthLoading(false);
      } else {
        setHealthLoading(true);
      }
      if (cachedStats) {
        setOpenReportsCount(cachedStats.data?.open_reports || 0);
      }

      try {
        const [healthData, statsData] = await Promise.all([
          fetchHealth(serverUrl),
          fetchVerdictStats({ serverUrl, apiKey }),
        ]);
        setCachedData(healthKey, healthData, { scope });
        setCachedData(statsKey, statsData, { scope });
        if (!cachedHealth || hasPayloadChanged(cachedHealth.data, healthData)) {
          setHealth(healthData);
        }
        const nextOpen = statsData?.open_reports || 0;
        if (!cachedStats || nextOpen !== (cachedStats.data?.open_reports || 0)) {
          setOpenReportsCount(nextOpen);
        }
      } catch {
        if (!cachedHealth) {
          setHealth(null);
        }
      } finally {
        setHealthLoading(false);
      }
    },
    [isAuthenticated, serverUrl, apiKey]
  );

  useEffect(() => {
    if (!isAuthenticated) {
      setActivePage("dashboard");
      setVerdictPrefill(null);
      setHealth(null);
      setOpenReportsCount(0);
      return;
    }
    refreshMeta();
  }, [isAuthenticated, refreshMeta]);

  const handleNavigate = useCallback((page, options = {}) => {
    if (page === "verdicts") {
      setVerdictPrefill({
        search: options?.search || "",
        verdict: options?.verdict || "",
        source: options?.source || "",
        key: Date.now(),
      });
    }
    setActivePage(page);
  }, []);

  if (!isAuthenticated) {
    return <AdminLoginView />;
  }

  return (
    <AppShell
      activePage={activePage}
      onNavigate={handleNavigate}
      openReportsCount={openReportsCount}
      health={health}
      healthLoading={healthLoading}
    >
      {activePage === "dashboard" ? (
        <DashboardView
          onNavigate={handleNavigate}
          onStatsChanged={() => refreshMeta({ force: true })}
        />
      ) : null}
      {activePage === "verdicts" ? (
        <VerdictsView
          prefill={verdictPrefill}
          onNavigate={handleNavigate}
          onVerdictsChanged={() => refreshMeta({ force: true })}
        />
      ) : null}
      {activePage === "lists" ? (
        <ListsView onListsChanged={() => refreshMeta({ force: true })} />
      ) : null}
      {activePage === "reports" ? (
        <ReportsView
          onNavigate={handleNavigate}
          onReportsChanged={() => refreshMeta({ force: true })}
        />
      ) : null}
      {activePage === "models" ? (
        <ModelsView onModelsChanged={() => refreshMeta({ force: true })} />
      ) : null}
    </AppShell>
  );
}

export default function App() {
  return (
    <ThemeProvider>
      <ToastProvider>
        <AuthProvider>
          <ConsoleContent />
        </AuthProvider>
      </ToastProvider>
    </ThemeProvider>
  );
}
