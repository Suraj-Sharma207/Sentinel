const VARIANTS = {
  primary:
    "bg-accent text-white hover:bg-accent-hover border-transparent disabled:bg-[var(--btn-disabled-bg)] disabled:text-[var(--btn-disabled-text)] disabled:border-[var(--btn-disabled-border)]",
  secondary:
    "bg-surface text-text-primary border-border-strong hover:bg-elevated disabled:opacity-55",
  danger:
    "bg-danger text-white hover:bg-danger-hover border-transparent disabled:opacity-55",
  ghost:
    "bg-transparent text-text-secondary border-transparent hover:bg-elevated hover:text-text-primary disabled:opacity-55",
};

const SIZES = {
  sm: "h-9 rounded-lg px-3 text-xs font-medium",
  compact: "h-11 rounded-xl px-4 text-sm font-semibold whitespace-nowrap",
  md: "h-12 rounded-xl px-5 text-base font-semibold",
};

export function Button({
  variant = "primary",
  size = "md",
  className = "",
  type = "button",
  children,
  ...props
}) {
  return (
    <button
      type={type}
      className={`inline-flex items-center justify-center gap-2 border transition-colors duration-150 cursor-pointer disabled:cursor-not-allowed ${VARIANTS[variant] || VARIANTS.primary} ${SIZES[size] || SIZES.md} ${className}`}
      {...props}
    >
      {children}
    </button>
  );
}
