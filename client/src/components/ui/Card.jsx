export function Card({
  flatTop = false,
  sticky = false,
  overflow = "hidden",
  className = "",
  children,
}) {
  const overflowClass =
    overflow === "visible" ? "overflow-visible" : sticky ? "overflow-clip" : "overflow-hidden";
  const radiusClass = flatTop ? "rounded-t-none rounded-b-2xl border-t-0" : "rounded-2xl";
  return (
    <div
      className={`${overflowClass} ${radiusClass} border border-border-subtle bg-surface shadow-xs ${className}`}
    >
      {children}
    </div>
  );
}

export function CardHeader({ title, description, action }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-subtle px-5 py-4">
      <div>
        <h2 className="text-base font-semibold text-text-primary">{title}</h2>
        {description ? (
          <p className="mt-0.5 text-xs text-text-muted">{description}</p>
        ) : null}
      </div>
      {action ? <div>{action}</div> : null}
    </div>
  );
}
