import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";

const TOAST_STYLES = {
  success: {
    container:
      "border-safe-border bg-surface/95 text-text-primary",
    icon: CheckCircle2,
    iconClass: "text-safe",
  },
  info: {
    container:
      "border-border-strong bg-surface/95 text-text-primary",
    icon: Info,
    iconClass: "text-[#2563EB] dark:text-[#3B82F6]",
  },
  error: {
    container:
      "border-danger-border bg-surface/95 text-text-primary",
    icon: AlertCircle,
    iconClass: "text-danger",
  },
};

export function ToastContainer({ toasts, onDismiss, onPause, onResume }) {
  if (!toasts || toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      aria-label="Notifications"
      className="fixed top-16 right-6 z-50 flex w-full max-w-sm flex-col gap-2.5 pt-3 pointer-events-none"
    >
      {toasts.map((item) => {
        const variant = TOAST_STYLES[item.type] || TOAST_STYLES.info;
        const Icon = variant.icon;

        return (
          <div
            key={item.id}
            role={item.type === "error" ? "alert" : "status"}
            onMouseEnter={() => onPause(item.id)}
            onMouseLeave={() => onResume(item.id)}
            className={`pointer-events-auto flex items-start gap-3 rounded-xl border px-4 py-3 shadow-lg backdrop-blur-sm transition-all duration-200 ${variant.container}`}
          >
            <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${variant.iconClass}`} aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium leading-snug break-words">{item.message}</p>
              {item.subtitle ? (
                <p className="mt-0.5 text-xs text-text-muted break-words">
                  {item.subtitle}
                </p>
              ) : null}
            </div>
            <button
              type="button"
              onClick={() => onDismiss(item.id)}
              aria-label="Dismiss notification"
              className="shrink-0 rounded-md p-1 text-text-muted transition-colors hover:bg-elevated hover:text-text-primary cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
