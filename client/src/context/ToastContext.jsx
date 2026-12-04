import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { ToastContainer } from "../components/ToastContainer";

const ToastContext = createContext(null);
const MAX_TOASTS = 3;
const DEFAULT_DURATION_MS = 4000;

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const timersRef = useRef({});
  const counterRef = useRef(0);

  const clearTimer = useCallback((id) => {
    const entry = timersRef.current[id];
    if (entry?.timeoutId) {
      clearTimeout(entry.timeoutId);
    }
    delete timersRef.current[id];
  }, []);

  const dismiss = useCallback(
    (id) => {
      clearTimer(id);
      setToasts((prev) => prev.filter((item) => item.id !== id));
    },
    [clearTimer]
  );

  const startTimer = useCallback(
    (id, durationMs) => {
      if (!durationMs || durationMs <= 0) return;
      const existing = timersRef.current[id];
      if (existing?.timeoutId) {
        clearTimeout(existing.timeoutId);
      }
      const startedAt = Date.now();
      const timeoutId = setTimeout(() => {
        dismiss(id);
      }, durationMs);
      timersRef.current[id] = {
        remainingMs: durationMs,
        startedAt,
        timeoutId,
      };
    },
    [dismiss]
  );

  const pauseToast = useCallback((id) => {
    const entry = timersRef.current[id];
    if (!entry || !entry.timeoutId) return;
    clearTimeout(entry.timeoutId);
    const elapsed = Date.now() - entry.startedAt;
    entry.remainingMs = Math.max(0, entry.remainingMs - elapsed);
    entry.timeoutId = null;
  }, []);

  const resumeToast = useCallback(
    (id) => {
      const entry = timersRef.current[id];
      if (!entry || entry.timeoutId) return;
      startTimer(id, Math.max(entry.remainingMs, 300));
    },
    [startTimer]
  );

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      Object.values(timers).forEach((entry) => {
        if (entry?.timeoutId) clearTimeout(entry.timeoutId);
      });
    };
  }, []);

  const pushToast = useCallback(
    (type, message, options = {}) => {
      const id = `toast-${Date.now()}-${++counterRef.current}`;
      const isPersistent = type === "error" || options?.persistent === true;
      const durationMs = isPersistent ? null : options?.duration ?? DEFAULT_DURATION_MS;

      setToasts((prev) => {
        const next = [
          {
            id,
            type,
            message,
            subtitle: options?.subtitle || "",
          },
          ...prev,
        ];
        if (next.length > MAX_TOASTS) {
          next.slice(MAX_TOASTS).forEach((dropped) => clearTimer(dropped.id));
        }
        return next.slice(0, MAX_TOASTS);
      });

      if (durationMs) {
        startTimer(id, durationMs);
      }
      return id;
    },
    [clearTimer, startTimer]
  );

  const api = useMemo(
    () => ({
      success: (message, options) => pushToast("success", message, options),
      info: (message, options) => pushToast("info", message, options),
      error: (message, options) => pushToast("error", message, options),
      dismiss,
    }),
    [pushToast, dismiss]
  );

  return (
    <ToastContext.Provider value={api}>
      {children}
      <ToastContainer
        toasts={toasts}
        onDismiss={dismiss}
        onPause={pauseToast}
        onResume={resumeToast}
      />
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used within ToastProvider");
  return ctx;
}
