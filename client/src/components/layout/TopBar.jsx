import { Monitor, Moon, Sun } from "lucide-react";
import { useTheme } from "../../context/ThemeContext";
import { Skeleton } from "../ui/Skeleton";

const THEME_OPTIONS = [
  { id: "light", label: "Light", icon: Sun },
  { id: "dark", label: "Dark", icon: Moon },
  { id: "system", label: "Device", icon: Monitor },
];

export function TopBar({ health, healthLoading = false }) {
  const { themePreference, setTheme } = useTheme();
  const isOffline = !healthLoading && health === null;
  const isDegraded = Boolean(
    health && !(health.status === "ok" && health.model_loaded && health.db_connected)
  );

  return (
    <header className="flex h-16 shrink-0 items-center justify-between gap-3 border-b border-border-subtle bg-surface px-6">
      <div className="flex items-center">
        {healthLoading && !health ? (
          <Skeleton className="h-7 w-20 rounded-full" />
        ) : isOffline ? (
          <span className="inline-flex items-center gap-2 rounded-full border border-danger-border bg-danger-soft px-3 py-1 text-xs font-medium text-danger">
            <span className="h-2 w-2 rounded-full bg-red-500" />
            Offline
          </span>
        ) : isDegraded ? (
          <span className="inline-flex items-center gap-2 rounded-full border border-warning-border bg-warning-soft px-3 py-1 text-xs font-medium text-warning">
            <span className="h-2 w-2 rounded-full bg-amber-500" />
            Degraded
          </span>
        ) : (
          <span className="inline-flex items-center gap-2 rounded-full border border-safe-border bg-safe-soft px-3 py-1 text-xs font-medium text-safe">
            <span className="h-2 w-2 rounded-full bg-emerald-500" />
            Online
          </span>
        )}
      </div>

      <div
        role="group"
        aria-label="Theme mode"
        className="inline-flex items-center rounded-xl border border-border-subtle bg-elevated p-0.5"
      >
        {THEME_OPTIONS.map(({ id, label, icon: Icon }) => {
          const isActive = themePreference === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setTheme(id)}
              aria-pressed={isActive}
              aria-label={`Use ${label} theme`}
              className={`inline-flex h-7 items-center gap-1.5 rounded-[10px] px-2.5 text-xs font-medium transition-colors cursor-pointer ${
                isActive
                  ? "bg-surface text-text-primary shadow-xs"
                  : "text-text-secondary hover:text-text-primary"
              }`}
            >
              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{label}</span>
            </button>
          );
        })}
      </div>
    </header>
  );
}
