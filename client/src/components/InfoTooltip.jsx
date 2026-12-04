import { useId } from "react";
import { Info } from "lucide-react";

const ALIGN_CLASSES = {
  center: {
    popover: "left-1/2 -translate-x-1/2",
    notch: "left-1/2 -translate-x-1/2",
  },
  right: {
    popover: "right-0",
    notch: "right-1.5",
  },
  left: {
    popover: "left-0",
    notch: "left-1.5",
  },
};

export function InfoTooltip({
  text,
  align = "center",
  ariaLabel = "More information",
}) {
  const tooltipId = useId();
  if (!text) return null;

  const placement = ALIGN_CLASSES[align] || ALIGN_CLASSES.center;

  return (
    <span className="group/info-tip relative inline-flex shrink-0 items-center">
      <button
        type="button"
        aria-label={ariaLabel}
        aria-describedby={tooltipId}
        className="inline-flex h-4 w-4 items-center justify-center rounded-full text-text-muted transition-colors hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 cursor-help"
      >
        <Info className="h-3.5 w-3.5" aria-hidden="true" />
      </button>

      <span
        id={tooltipId}
        role="tooltip"
        className={`pointer-events-none invisible absolute top-full z-50 mt-2 w-64 translate-y-1 whitespace-normal rounded-xl border border-border-subtle bg-surface/95 px-3 py-2.5 text-left text-xs font-normal normal-case tracking-normal leading-relaxed text-text-secondary opacity-0 shadow-lg backdrop-blur-sm transition-all duration-150 group-hover/info-tip:visible group-hover/info-tip:translate-y-0 group-hover/info-tip:opacity-100 group-focus-within/info-tip:visible group-focus-within/info-tip:translate-y-0 group-focus-within/info-tip:opacity-100 ${placement.popover}`}
      >
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute -top-1 h-2 w-2 rotate-45 border-l border-t border-border-subtle bg-surface ${placement.notch}`}
        />
        {text}
      </span>
    </span>
  );
}
