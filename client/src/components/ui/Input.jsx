import { isValidElement } from "react";
import { ChevronDown } from "lucide-react";

const CONTROL_SIZES = {
  compact: "h-11 text-sm",
  md: "h-12 text-base",
};

export function Input({
  label,
  id,
  icon,
  rightElement,
  error,
  reserveErrorSpace = false,
  required = false,
  size = "md",
  className = "",
  ...props
}) {
  const sizeClass = CONTROL_SIZES[size] || CONTROL_SIZES.md;
  const renderIcon = () => {
    if (!icon) return null;
    if (isValidElement(icon)) return icon;
    const IconComponent = icon;
    return <IconComponent className="h-4 w-4" />;
  };

  const hasIcon = Boolean(icon);
  const hasRight = Boolean(rightElement);

  return (
    <div className="flex flex-col gap-2">
      {label ? (
        <label htmlFor={id} className="text-sm font-medium text-text-primary">
          {label}
          {required ? (
            <span className="ml-0.5 text-danger" aria-hidden="true">
              *
            </span>
          ) : null}
        </label>
      ) : null}

      <div className="relative flex items-center">
        {hasIcon ? (
          <span
            className="pointer-events-none absolute left-3.5 flex items-center justify-center text-text-muted"
            aria-hidden="true"
          >
            {renderIcon()}
          </span>
        ) : null}

        <input
          id={id}
          required={required}
          aria-invalid={error ? "true" : undefined}
          className={`w-full rounded-xl border bg-surface text-text-primary placeholder:text-text-muted transition-colors focus:outline-none focus:ring-4 ${sizeClass} ${
            hasIcon ? "pl-11" : "pl-4"
          } ${hasRight ? "pr-12" : "pr-4"} ${
            error
              ? "border-danger focus:border-danger focus:ring-danger/15"
              : "border-border-strong focus:border-accent focus:ring-accent/15"
          } ${className}`}
          {...props}
        />

        {hasRight ? (
          <div className="absolute right-2 flex items-center justify-center">{rightElement}</div>
        ) : null}
      </div>

      {reserveErrorSpace ? (
        <div className="min-h-4">
          {error ? (
            <p role="alert" className="text-xs font-medium text-danger">
              {error}
            </p>
          ) : null}
        </div>
      ) : error ? (
        <p role="alert" className="text-xs font-medium text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function Select({
  label,
  id,
  required = false,
  size = "md",
  className = "",
  children,
  ...props
}) {
  const sizeClass = CONTROL_SIZES[size] || CONTROL_SIZES.md;
  return (
    <div className="flex flex-col gap-2">
      {label ? (
        <label htmlFor={id} className="text-sm font-medium text-text-primary">
          {label}
          {required ? (
            <span className="ml-0.5 text-danger" aria-hidden="true">
              *
            </span>
          ) : null}
        </label>
      ) : null}
      <div className="relative flex items-center">
        <select
          id={id}
          required={required}
          className={`w-full appearance-none rounded-xl border border-border-strong bg-surface pl-4 pr-9 text-text-primary transition-colors focus:border-accent focus:outline-none focus:ring-4 focus:ring-accent/15 cursor-pointer ${sizeClass} ${className}`}
          {...props}
        >
          {children}
        </select>
        <ChevronDown
          className="pointer-events-none absolute right-3 h-4 w-4 text-text-muted"
          aria-hidden="true"
        />
      </div>
    </div>
  );
}
