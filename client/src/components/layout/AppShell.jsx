import { Sidebar } from "./Sidebar";
import { TopBar } from "./TopBar";

export function AppShell({
  activePage,
  onNavigate,
  openReportsCount,
  health,
  healthLoading,
  children,
}) {
  return (
    <div className="flex h-screen flex-col overflow-hidden bg-canvas text-text-primary lg:flex-row">
      <Sidebar
        activePage={activePage}
        onNavigate={onNavigate}
        openReportsCount={openReportsCount}
      />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <TopBar health={health} healthLoading={healthLoading} />
        <main className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-7xl p-6">{children}</div>
        </main>
      </div>
    </div>
  );
}
