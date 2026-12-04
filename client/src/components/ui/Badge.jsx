const TONES = {
  safe: "bg-safe-soft text-safe border-safe-border",
  allow: "bg-safe-soft text-safe border-safe-border",
  resolved: "bg-safe-soft text-safe border-safe-border",
  active: "bg-safe-soft text-safe border-safe-border",
  info: "bg-info-soft text-info border-info-border",
  phishing: "bg-danger-soft text-danger border-danger-border",
  block: "bg-danger-soft text-danger border-danger-border",
  open: "bg-warning-soft text-warning border-warning-border",
  dismissed: "bg-elevated text-text-muted border-border-subtle",
  neutral: "bg-elevated text-text-secondary border-border-subtle",
};

export function Badge({ tone = "neutral", children, className = "" }) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold capitalize whitespace-nowrap ${TONES[tone] || TONES.neutral} ${className}`}
    >
      {children}
    </span>
  );
}
