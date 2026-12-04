import { useState } from "react";
import {
  Activity,
  Cpu,
  Flag,
  LayoutDashboard,
  ListChecks,
  LogOut,
  Shield,
} from "lucide-react";
import { useAuth } from "../../context/AuthContext";
import { ConfirmDialog } from "../ui/ConfirmDialog";

const NAV_ITEMS = [
  { id: "dashboard", label: "Overview", icon: LayoutDashboard },
  { id: "verdicts", label: "Verdict History", icon: Activity },
  { id: "lists", label: "Allow & Block Lists", icon: ListChecks },
  { id: "reports", label: "Staff Reports", icon: Flag },
  { id: "models", label: "Models & Metrics", icon: Cpu },
];

export function Sidebar({ activePage, onNavigate, openReportsCount = 0 }) {
  const { signOut } = useAuth();
  const [confirmSignOut, setConfirmSignOut] = useState(false);

  return (
    <aside className="flex w-full shrink-0 flex-col border-b border-border-subtle bg-surface lg:h-full lg:w-64 lg:overflow-y-auto lg:border-b-0 lg:border-r">
      <div className="flex h-16 shrink-0 items-center gap-3 border-b border-border-subtle px-5">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#2563EB] text-white dark:bg-[#3B82F6]">
          <Shield className="h-5 w-5" />
        </div>
        <div className="min-w-0">
          <p className="text-base font-bold tracking-tight leading-none text-text-primary">
            Sentinel
          </p>
          <p className="mt-1 text-xs font-medium leading-none text-text-muted">
            Powered by Cehpoint
          </p>
        </div>
      </div>

      <nav className="flex flex-1 flex-row gap-1 overflow-x-auto p-3 lg:flex-col" aria-label="Primary">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = activePage === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onNavigate(item.id)}
              aria-current={isActive ? "page" : undefined}
              className={`flex shrink-0 items-center justify-between gap-2.5 rounded-xl px-3 py-2.5 text-sm font-medium transition-colors whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${
                isActive
                  ? "bg-[#EFF6FF] text-[#2563EB] dark:bg-[#3B82F6]/15 dark:text-[#60A5FA]"
                  : "text-text-secondary hover:bg-elevated hover:text-text-primary"
              }`}
            >
              <span className="flex items-center gap-2.5">
                <Icon className="h-4 w-4 shrink-0" />
                {item.label}
              </span>
              {item.id === "reports" && openReportsCount > 0 ? (
                <span className="rounded-full bg-warning-soft px-2 py-0.5 text-xs font-semibold tabular-nums text-warning border border-warning-border">
                  {openReportsCount}
                </span>
              ) : null}
            </button>
          );
        })}
      </nav>

      <div className="border-t border-border-subtle p-3">
        <p className="mb-1 px-3 text-xs font-medium text-text-muted">
          Admin Session
        </p>
        <button
          type="button"
          onClick={() => setConfirmSignOut(true)}
          className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-sm font-medium text-text-muted transition-colors hover:bg-danger-soft hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger/40 cursor-pointer"
        >
          <LogOut className="h-4 w-4 shrink-0" />
          Sign Out
        </button>
      </div>

      <ConfirmDialog
        open={confirmSignOut}
        title="Sign out of Sentinel?"
        description="You'll need to enter your administrator access key again to sign back in."
        confirmLabel="Sign Out"
        cancelLabel="Stay Signed In"
        icon={LogOut}
        onCancel={() => setConfirmSignOut(false)}
        onConfirm={() => {
          setConfirmSignOut(false);
          signOut();
        }}
      />
    </aside>
  );
}
