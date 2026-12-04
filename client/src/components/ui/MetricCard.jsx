import { ArrowUpRight } from "lucide-react";
import { InfoTooltip } from "../InfoTooltip";
import { Card } from "./Card";
import { Skeleton } from "./Skeleton";

const ICON_TONES = {
  accent: "bg-[#F4F4F5] text-[#3F3F46] dark:bg-[#1E1E22] dark:text-[#A1A1AA]",
  safe: "bg-safe-soft text-safe",
  danger: "bg-danger-soft text-danger",
  warning: "bg-warning-soft text-warning",
};

const SUBTEXT_TONES = {
  neutral: "text-text-secondary",
  safe: "text-safe",
  warning: "text-warning",
  danger: "text-danger",
};

export function MetricCard({
  label,
  value,
  subtext,
  subtextTone = "neutral",
  subtextTitle,
  tooltip,
  tooltipAlign = "left",
  icon: Icon,
  tone = "accent",
  loading = false,
  compact = false,
  onClick,
  actionTitle,
}) {
  const isInteractive = typeof onClick === "function";

  const content = (
    <div className={`flex h-full flex-col justify-between ${compact ? "gap-2" : "gap-3"}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <p className="truncate text-xs font-medium uppercase tracking-wider text-text-muted">
              {label}
            </p>
            {tooltip ? (
              <InfoTooltip
                text={tooltip}
                align={tooltipAlign}
                ariaLabel={`${label} info`}
              />
            ) : null}
          </div>
          {loading ? (
            <Skeleton className={`${compact ? "mt-1.5" : "mt-2.5"} h-10 w-24 rounded-lg`} />
          ) : (
            <p className={`${compact ? "mt-1" : "mt-2"} text-4xl font-bold tabular-nums text-text-primary`}>
              {value}
            </p>
          )}
        </div>
        {Icon ? (
          <div
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${ICON_TONES[tone] || ICON_TONES.accent}`}
          >
            <Icon className="h-5 w-5" />
          </div>
        ) : null}
      </div>

      {subtext || isInteractive ? (
        <div className="flex items-center justify-between gap-2">
          {subtext ? (
            <p
              title={subtextTitle}
              className={`truncate text-xs font-medium ${
                SUBTEXT_TONES[subtextTone] || SUBTEXT_TONES.neutral
              }`}
            >
              {subtext}
            </p>
          ) : (
            <span />
          )}
          {isInteractive ? (
            <ArrowUpRight
              aria-hidden="true"
              className="h-3.5 w-3.5 shrink-0 text-text-muted opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );

  const cardPadding = compact ? "p-4" : "min-h-[144px] p-5";

  if (isInteractive) {
    return (
      <button
        type="button"
        onClick={onClick}
        title={actionTitle}
        className={`group flex w-full flex-col justify-between rounded-2xl border border-border-subtle bg-surface text-left shadow-xs transition-colors hover:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 cursor-pointer ${cardPadding}`}
      >
        {content}
      </button>
    );
  }

  return (
    <Card overflow="visible" className={`flex flex-col justify-between ${cardPadding}`}>
      {content}
    </Card>
  );
}
