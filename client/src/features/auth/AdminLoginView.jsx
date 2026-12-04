import { useState } from "react";
import {
  AlertCircle,
  ChevronDown,
  Cpu,
  Eye,
  EyeOff,
  ListFilter,
  Loader2,
  Shield,
  ShieldCheck,
} from "lucide-react";
import { useAuth } from "../../context/AuthContext";

const HIGHLIGHTS = [
  { label: "Real-time link threat scoring", icon: ShieldCheck },
  { label: "Instant Allow & Block policy overrides", icon: ListFilter },
  { label: "Versioned ML model governance", icon: Cpu },
];

function formatLoginError(err) {
  const raw = err instanceof Error ? err.message : "";
  if (/invalid access key|401|403|unauthorized|forbidden/i.test(raw)) {
    return "Invalid administrator access key. Check your key and try again.";
  }
  if (/unable to reach|failed to fetch|network/i.test(raw)) {
    return "Unable to reach the Sentinel server. Verify the backend is online and try again.";
  }
  return raw || "Invalid administrator access key. Check your key and try again.";
}

export function AdminLoginView() {
  const { signIn } = useAuth();

  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [showKeyHelp, setShowKeyHelp] = useState(false);

  const trimmedKey = apiKey.trim();
  const isDisabled = trimmedKey.length === 0 || isSubmitting;

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (!trimmedKey || isSubmitting) return;

    setError("");
    setIsSubmitting(true);
    try {
      await signIn({ apiKey: trimmedKey });
    } catch (err) {
      setError(formatLoginError(err));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#FAFAFA] px-4 py-8 text-[#09090B] transition-colors dark:bg-[#0A0A0C] dark:text-[#F4F4F5]">
      <div className="grid w-full max-w-4xl grid-cols-1 overflow-hidden rounded-2xl border border-[#E4E4E7] bg-white shadow-xl shadow-black/5 md:grid-cols-2 dark:border-[#222226] dark:bg-[#121215] dark:shadow-2xl dark:shadow-black/60">
        {/* Left Sentinel brand pane (desktop) */}
        <div className="hidden flex-col justify-between border-r border-[#E4E4E7] bg-[#F4F4F5]/70 p-10 md:flex dark:border-[#222226] dark:bg-[#0A0A0C]/60">
          <div>
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#2563EB] text-white dark:bg-[#3B82F6]">
                <Shield className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <p className="text-xl font-semibold leading-none tracking-tight text-[#09090B] dark:text-[#F4F4F5]">
                  Sentinel
                </p>
                <p className="mt-1 text-xs leading-none text-[#71717A] dark:text-[#A1A1AA]">
                  Powered by Cehpoint
                </p>
              </div>
            </div>

            <p className="mt-4 text-sm leading-relaxed text-[#52525B] dark:text-[#A1A1AA]">
              Real-time phishing defense, URL policy overrides, and ML model governance.
            </p>
          </div>

          <ul className="my-8 space-y-3">
            {HIGHLIGHTS.map(({ label, icon: Icon }) => (
              <li
                key={label}
                className="flex items-center gap-2.5 text-sm text-[#52525B] dark:text-[#D4D4D8]"
              >
                <Icon
                  className="h-4 w-4 shrink-0 text-[#2563EB] dark:text-[#3B82F6]"
                  aria-hidden="true"
                />
                <span>{label}</span>
              </li>
            ))}
          </ul>

          <p className="text-xs text-[#71717A] dark:text-[#71717A]">© 2026 Cehpoint</p>
        </div>

        {/* Right authentication form pane */}
        <div className="flex flex-col justify-center p-6 sm:p-10">
          {/* Compact mobile brand lockup */}
          <div className="mb-6 flex items-center gap-3 md:hidden">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#2563EB] text-white dark:bg-[#3B82F6]">
              <Shield className="h-4.5 w-4.5" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-semibold tracking-tight text-[#09090B] dark:text-[#F4F4F5]">
                Sentinel ·{" "}
                <span className="font-normal text-[#71717A] dark:text-[#A1A1AA]">
                  Powered by Cehpoint
                </span>
              </p>
            </div>
          </div>

          <div className="mb-7">
            <h1 className="text-2xl font-semibold tracking-tight text-[#09090B] dark:text-[#F4F4F5]">
              Welcome back
            </h1>
            <p className="mt-1 text-sm text-[#71717A] dark:text-[#A1A1AA]">
              Enter your access key to continue.
            </p>
          </div>

          <form onSubmit={handleSubmit} noValidate className="flex flex-col">
            <div>
              <label
                htmlFor="login-api-key"
                className="block text-sm font-medium text-[#09090B] dark:text-[#E4E4E7]"
              >
                Administrator Access Key
              </label>
              <div className="relative mt-2 flex items-center">
                <input
                  id="login-api-key"
                  type={showKey ? "text" : "password"}
                  value={apiKey}
                  onChange={(event) => {
                    setApiKey(event.target.value);
                    if (error) setError("");
                  }}
                  placeholder="Enter your access key"
                  autoComplete="current-password"
                  aria-invalid={error ? "true" : undefined}
                  className={`h-11 w-full rounded-xl border bg-white pl-4 pr-12 font-mono text-sm text-[#09090B] placeholder:font-sans placeholder:text-[#71717A] transition-colors focus:outline-none focus:ring-4 dark:bg-[#0A0A0C]/80 dark:text-[#F4F4F5] dark:placeholder:text-[#A1A1AA] ${
                    error
                      ? "border-red-300 focus:border-red-500 focus:ring-red-500/15 dark:border-red-500/60"
                      : "border-[#D4D4D8] focus:border-[#2563EB] focus:ring-[#2563EB]/15 dark:border-[#2E2E34] dark:focus:border-[#3B82F6] dark:focus:ring-[#3B82F6]/20"
                  }`}
                />
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={() => setShowKey((prev) => !prev)}
                  aria-label={showKey ? "Hide access key" : "Show access key"}
                  className="absolute right-2 inline-flex h-8 w-8 items-center justify-center rounded-md text-[#71717A] transition-colors hover:bg-[#F4F4F5] hover:text-[#09090B] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]/40 dark:text-[#A1A1AA] dark:hover:bg-[#1E1E22] dark:hover:text-[#F4F4F5] dark:focus-visible:ring-[#3B82F6]/40 cursor-pointer"
                >
                  {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              <p className="mt-2 text-xs text-[#71717A] dark:text-[#A1A1AA]">
                Your session stays active until you sign out.
              </p>
            </div>

            {error ? (
              <div
                role="alert"
                className="mt-4 flex items-start gap-2 rounded-xl border border-danger-border bg-danger-soft px-3.5 py-2.5 text-xs text-danger"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
            ) : null}

            <button
              type="submit"
              disabled={isDisabled}
              className={`mt-5 inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl text-sm font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]/40 dark:focus-visible:ring-[#3B82F6]/40 ${
                isDisabled
                  ? "border border-[#E4E4E7] bg-[#F4F4F5] text-[#71717A] dark:border-[#222226] dark:bg-[#1E1E22] dark:text-[#71717A] cursor-not-allowed"
                  : "border border-transparent bg-[#2563EB] text-white shadow-xs hover:bg-[#1D4ED8] cursor-pointer"
              }`}
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Signing in...
                </>
              ) : (
                "Sign in"
              )}
            </button>

            <div className="mt-4 text-center">
              <button
                type="button"
                aria-expanded={showKeyHelp}
                onClick={() => setShowKeyHelp((prev) => !prev)}
                className="inline-flex items-center gap-1 text-xs font-medium text-[#2563EB] underline underline-offset-4 transition-colors hover:text-[#1D4ED8] dark:text-[#60A5FA] dark:hover:text-[#93C5FD] cursor-pointer"
              >
                <span>Need or lost an access key?</span>
                <ChevronDown
                  className={`h-3.5 w-3.5 transition-transform duration-150 ${
                    showKeyHelp ? "rotate-180" : ""
                  }`}
                />
              </button>

              {showKeyHelp ? (
                <div className="mt-3 rounded-xl border border-[#E4E4E7] bg-[#F4F4F5]/80 p-3 text-left text-xs leading-relaxed text-[#52525B] dark:border-[#222226] dark:bg-[#0A0A0C]/60 dark:text-[#A1A1AA]">
                  Access keys are configured via <code className="font-mono">ADMIN_API_KEY</code> in
                  your Sentinel server environment. Contact your system administrator to retrieve or
                  rotate your key.
                </div>
              ) : null}
            </div>
          </form>
        </div>
      </div>
    </main>
  );
}
