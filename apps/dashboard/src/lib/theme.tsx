import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";

export type ThemeMode = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

const STORAGE_KEY = "genthub.theme";

interface ThemeContextValue {
  /** What the user picked. */
  mode: ThemeMode;
  /** What is actually applied right now. */
  resolved: ResolvedTheme;
  setMode: (mode: ThemeMode) => void;
}

const ThemeCtx = createContext<ThemeContextValue | null>(null);

function prefersDark(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches
  );
}

/**
 * Kumo drives theming off a `data-mode` attribute on the root element
 * (`[data-mode=dark]` flips `color-scheme` and the token set), so all we have to
 * do is keep that attribute in sync with the user's choice.
 */
function apply(mode: ThemeMode): ResolvedTheme {
  const resolved: ResolvedTheme = mode === "dark" || (mode === "system" && prefersDark()) ? "dark" : "light";
  if (typeof document !== "undefined") {
    document.documentElement.dataset.mode = resolved;
  }
  return resolved;
}

function readStoredMode(): ThemeMode {
  if (typeof localStorage === "undefined") return "system";
  const value = localStorage.getItem(STORAGE_KEY);
  return value === "light" || value === "dark" || value === "system" ? value : "system";
}

/** Light / dark / system theme state, persisted to localStorage and applied to `<html>`. */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const [mode, setModeState] = useState<ThemeMode>(readStoredMode);
  const [resolved, setResolved] = useState<ResolvedTheme>(() => apply(readStoredMode()));

  useEffect(() => {
    setResolved(apply(mode));
  }, [mode]);

  // While in "system", follow the OS setting live.
  useEffect(() => {
    if (mode !== "system" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => setResolved(apply("system"));
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [mode]);

  const setMode = useCallback((next: ThemeMode) => {
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      /* storage can be unavailable (private mode); in-memory state still applies */
    }
    setModeState(next);
  }, []);

  const value = useMemo<ThemeContextValue>(() => ({ mode, resolved, setMode }), [mode, resolved, setMode]);

  return <ThemeCtx.Provider value={value}>{children}</ThemeCtx.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeCtx);
  if (!ctx) throw new Error("useTheme must be used within a ThemeProvider");
  return ctx;
}
