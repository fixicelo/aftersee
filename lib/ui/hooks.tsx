import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocale } from "@/lib/i18n";
import { timeAgo } from "@/lib/time";

export interface ToastAction {
  label: string;
  onAction: () => void;
}

export interface ToastOptions {
  /** A single action, e.g. Undo. */
  action?: ToastAction;
  /** How long the toast stays. Actions get a longer default so they stay clickable. */
  duration?: number;
}

interface ToastState {
  message: string;
  action?: ToastAction;
}

const PLAIN_TOAST_MS = 2_400;
const ACTION_TOAST_MS = 9_000;

export function useToast(): { toast: (message: string, options?: ToastOptions) => void; node: ReactNode } {
  const [state, setState] = useState<ToastState | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const dismiss = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setState(null);
  }, []);

  const toast = useCallback((message: string, options?: ToastOptions) => {
    setState({ message, action: options?.action });
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(
      () => setState(null),
      options?.duration ?? (options?.action ? ACTION_TOAST_MS : PLAIN_TOAST_MS),
    );
  }, []);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const action = state?.action;
  return {
    toast,
    node: state ? (
      <div className="toast" role="status" aria-live="polite">
        <span className="toast-text">{state.message}</span>
        {action ? (
          <button
            type="button"
            className="toast-action"
            onClick={() => {
              dismiss();
              action.onAction();
            }}
          >
            {action.label}
          </button>
        ) : null}
      </div>
    ) : null,
  };
}

export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia?.(query)?.matches ?? false);
  useEffect(() => {
    const list = window.matchMedia?.(query);
    if (!list) return;
    const handler = () => setMatches(list.matches);
    list.addEventListener("change", handler);
    return () => list.removeEventListener("change", handler);
  }, [query]);
  return matches;
}

/**
 * Relative time in the current UI language: "just now" → "剛剛". Every surface
 * that prints a timestamp uses this so a Chinese UI never leaks English words.
 */
export function useAgo(): (timestamp: number, now?: number) => string {
  const { locale } = useLocale();
  return useMemo(() => (timestamp: number, now = Date.now()) => timeAgo(timestamp, now, locale), [locale]);
}
