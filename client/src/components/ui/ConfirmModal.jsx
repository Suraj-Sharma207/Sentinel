import { useEffect, useId, useState } from "react";
import { Ban, CheckCircle2, Cpu, Loader2, RefreshCw, ShieldCheck, Trash2, X } from "lucide-react";
import { Button } from "./Button";

const MODAL_VARIANTS = {
  allow: {
    title: "Allow Domain Organization-Wide?",
    descriptionPrefix: "Staff links to",
    descriptionSuffix:
      "will bypass phishing warnings across your organization. You can revoke this anytime in Allow & Block Lists.",
    showNote: true,
    noteLabel: "Admin Note (optional)",
    notePlaceholder: "e.g., Verified internal or vendor domain",
    confirmLabel: "Confirm Allow",
    loadingLabel: "Allowing...",
    icon: ShieldCheck,
    iconWrapClass:
      "border border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-400",
    domainBadgeClass:
      "border border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300",
    confirmBtnClass:
      "bg-emerald-600 text-white hover:bg-emerald-700 border-transparent disabled:opacity-60 dark:bg-emerald-600 dark:hover:bg-emerald-500",
  },
  approve: {
    title: "Approve & Allow Domain Organization-Wide?",
    descriptionPrefix: "This will mark the staff report as Resolved and add",
    descriptionSuffix:
      "to the organization-wide Allow List, bypassing future automated phishing warnings.",
    scopeLabel: "Scope: Entire Domain",
    showNote: true,
    noteLabel: "Admin Resolution Note (optional)",
    notePlaceholder: "e.g., Verified vendor portal with HR",
    confirmLabel: "Confirm Approve & Allow",
    loadingLabel: "Approving...",
    icon: CheckCircle2,
    iconWrapClass:
      "border border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-400",
    domainBadgeClass:
      "border border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300",
    confirmBtnClass:
      "bg-emerald-600 text-white hover:bg-emerald-700 border-transparent disabled:opacity-60 dark:bg-emerald-600 dark:hover:bg-emerald-500",
  },
  resolve_existing: {
    title: "Resolve Report (Already Allowed)?",
    descriptionPrefix: "",
    descriptionSuffix:
      "is already active on the organization Allow List. Confirming will mark this report as Resolved without creating a duplicate rule.",
    showNote: true,
    noteLabel: "Admin Resolution Note (optional)",
    notePlaceholder: "e.g., Confirmed existing Allow List entry covers this URL",
    confirmLabel: "Confirm Resolve",
    loadingLabel: "Resolving...",
    icon: CheckCircle2,
    iconWrapClass:
      "border border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-400",
    domainBadgeClass:
      "border border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300",
    confirmBtnClass:
      "bg-emerald-600 text-white hover:bg-emerald-700 border-transparent disabled:opacity-60 dark:bg-emerald-600 dark:hover:bg-emerald-500",
  },
  block: {
    title: "Block Domain Organization-Wide?",
    descriptionPrefix: "All future staff requests to",
    descriptionSuffix: "will be blocked immediately before page load.",
    showNote: true,
    noteLabel: "Admin Note (optional)",
    notePlaceholder: "e.g., Confirmed malicious or policy-blocked domain",
    confirmLabel: "Confirm Block",
    loadingLabel: "Blocking...",
    icon: Ban,
    iconWrapClass:
      "border border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-400",
    domainBadgeClass:
      "border border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-300",
    confirmBtnClass:
      "bg-rose-600 text-white hover:bg-rose-700 border-transparent disabled:opacity-60 dark:bg-rose-600 dark:hover:bg-rose-500",
  },
  dismiss: {
    title: "Dismiss False-Positive Report?",
    descriptionPrefix: "This report for",
    descriptionSuffix:
      "will be marked as Dismissed. The domain will remain blocked or evaluated by automated ML checks.",
    showNote: true,
    noteLabel: "Admin Resolution Note (optional)",
    notePlaceholder: "e.g., Confirmed typosquatted phishing domain",
    confirmLabel: "Confirm Dismiss",
    loadingLabel: "Dismissing...",
    icon: X,
    iconWrapClass:
      "border border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-400",
    domainBadgeClass:
      "border border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-300",
    confirmBtnClass:
      "bg-rose-600 text-white hover:bg-rose-700 border-transparent disabled:opacity-60 dark:bg-rose-600 dark:hover:bg-rose-500",
  },
  remove: {
    title: "Remove Override Rule?",
    descriptionPrefix: "This override rule will be deleted, and future checks for",
    descriptionSuffix: "will return to automated ML evaluation.",
    showNote: false,
    noteLabel: "",
    notePlaceholder: "",
    confirmLabel: "Confirm Remove",
    loadingLabel: "Removing...",
    icon: Trash2,
    iconWrapClass:
      "border border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-400",
    domainBadgeClass:
      "border border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-300",
    confirmBtnClass:
      "bg-rose-600 text-white hover:bg-rose-700 border-transparent disabled:opacity-60 dark:bg-rose-600 dark:hover:bg-rose-500",
  },
  activate: {
    title: "Activate Model Version?",
    descriptionPrefix: "Live browser extension and API link checks will immediately use",
    descriptionSuffix: "for ML verdicts. You can switch back at any time.",
    showNote: false,
    noteLabel: "",
    notePlaceholder: "",
    confirmLabel: "Confirm Activate",
    loadingLabel: "Activating...",
    icon: Cpu,
    iconWrapClass:
      "border border-blue-200 bg-blue-50 text-[#2563EB] dark:border-[#3B82F6]/30 dark:bg-[#3B82F6]/15 dark:text-[#60A5FA]",
    domainBadgeClass:
      "border border-blue-200 bg-blue-50 text-[#2563EB] dark:border-[#3B82F6]/30 dark:bg-[#3B82F6]/15 dark:text-[#60A5FA]",
    confirmBtnClass:
      "bg-accent text-white hover:bg-accent-hover border-transparent disabled:opacity-60",
  },
  retrain: {
    title: "Train New Model Version?",
    descriptionPrefix: "",
    descriptionSuffix: "",
    showNote: false,
    noteLabel: "",
    notePlaceholder: "",
    confirmLabel: "Start Training",
    loadingLabel: "Starting...",
    icon: RefreshCw,
    iconWrapClass:
      "border border-blue-200 bg-blue-50 text-[#2563EB] dark:border-[#3B82F6]/30 dark:bg-[#3B82F6]/15 dark:text-[#60A5FA]",
    domainBadgeClass:
      "border border-blue-200 bg-blue-50 text-[#2563EB] dark:border-[#3B82F6]/30 dark:bg-[#3B82F6]/15 dark:text-[#60A5FA]",
    confirmBtnClass:
      "bg-[#2563EB] text-white hover:bg-[#1D4ED8] border-transparent disabled:opacity-60",
  },
};

export function ConfirmModal({
  open,
  actionType = "allow",
  domain = "",
  titleOverride = "",
  descriptionOverride = "",
  loading = false,
  error = "",
  defaultNote = "",
  children = null,
  onConfirm,
  onClose,
}) {
  const [note, setNote] = useState(defaultNote);
  const titleId = useId();
  const descriptionId = useId();
  const noteId = useId();

  useEffect(() => {
    if (open) {
      setNote(defaultNote || "");
    }
  }, [open, domain, actionType, defaultNote]);

  useEffect(() => {
    if (!open) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === "Escape" && !loading) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, loading, onClose]);

  if (!open) return null;

  const config = MODAL_VARIANTS[actionType] || MODAL_VARIANTS.allow;
  const Icon = config.icon;

  const handleSubmit = (event) => {
    event.preventDefault();
    if (loading) return;
    onConfirm(note.trim());
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
    >
      <div
        className="fixed inset-0 bg-black/55 backdrop-blur-xs transition-opacity"
        onClick={() => {
          if (!loading) onClose();
        }}
        aria-hidden="true"
      />

      <form
        onSubmit={handleSubmit}
        className="relative z-10 w-full max-w-md rounded-2xl border border-border-subtle bg-surface p-6 shadow-xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3.5">
            <div
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${config.iconWrapClass}`}
            >
              <Icon className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2 id={titleId} className="text-base font-semibold text-text-primary">
                {titleOverride || config.title}
              </h2>
              <p
                id={descriptionId}
                className="mt-2 text-sm leading-relaxed text-text-secondary"
              >
                {descriptionOverride ? (
                  descriptionOverride
                ) : (
                  <>
                    {config.descriptionPrefix ? `${config.descriptionPrefix} ` : null}
                    <span
                      className={`inline-flex max-w-full items-center break-all rounded-md px-2 py-0.5 font-mono text-xs font-medium ${config.domainBadgeClass}`}
                    >
                      {domain}
                    </span>{" "}
                    {config.descriptionSuffix}
                  </>
                )}
              </p>
              {config.scopeLabel ? (
                <span className="mt-2 inline-flex items-center rounded-md border border-border-subtle bg-elevated px-2 py-0.5 text-xs font-medium text-text-secondary">
                  {config.scopeLabel}
                </span>
              ) : null}
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              if (!loading) onClose();
            }}
            disabled={loading}
            aria-label="Close modal"
            className="shrink-0 rounded-lg p-1.5 text-text-muted transition-colors hover:bg-elevated hover:text-text-primary disabled:opacity-50 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {children ? <div className="mt-3.5">{children}</div> : null}

        {config.showNote ? (
          <div className="mt-4">
            <label htmlFor={noteId} className="block text-xs font-medium text-text-secondary">
              {config.noteLabel || "Admin Note (optional)"}
            </label>
            <input
              id={noteId}
              type="text"
              value={note}
              onChange={(event) => setNote(event.target.value)}
              disabled={loading}
              maxLength={250}
              placeholder={config.notePlaceholder}
              className="mt-1.5 h-10 w-full rounded-xl border border-border-strong bg-surface px-3.5 text-sm text-text-primary placeholder:text-text-muted transition-colors focus:border-accent focus:outline-none focus:ring-4 focus:ring-accent/15 disabled:opacity-60"
            />
          </div>
        ) : null}

        {error ? (
          <div
            role="alert"
            className="mt-3 rounded-xl border border-danger-border bg-danger-soft px-3.5 py-2.5 text-xs font-medium text-danger"
          >
            {error}
          </div>
        ) : null}

        <div className="mt-6 flex items-center justify-end gap-2.5">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={loading}
            onClick={onClose}
            className="px-4"
          >
            Cancel
          </Button>
          <button
            type="submit"
            disabled={loading}
            className={`inline-flex h-9 items-center justify-center gap-2 rounded-lg border px-4 text-xs font-semibold transition-colors duration-150 cursor-pointer disabled:cursor-not-allowed ${config.confirmBtnClass}`}
          >
            {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
            {loading ? config.loadingLabel : config.confirmLabel}
          </button>
        </div>
      </form>
    </div>
  );
}
