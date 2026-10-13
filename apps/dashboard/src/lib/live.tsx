import { createContext, useCallback, useContext, useMemo, useState } from "react";
import type { ReactNode } from "react";

const STORAGE_KEY = "genthub.autoRefresh";

/** Fallback poll interval used only while the push stream is not connected. */
export const LIVE_MS = 2500;
export const POLL_FALLBACK_MS = 4000;

export type StreamStatus = "idle" | "connecting" | "open" | "error";

interface LiveContextValue {
  /** Whether the live surfaces follow the coordinator at all. */
  autoRefresh: boolean;
  setAutoRefresh: (on: boolean) => void;
  /** Health of the server push stream. */
  status: StreamStatus;
  setStatus: (status: StreamStatus) => void;
  /**
   * Convenience value for TanStack Query `refetchInterval`. `false` once the
   * push stream is open (so we don't poll), otherwise a slow safety-net poll.
   */
  intervalMs: number | false;
}

const LiveCtx = createContext<LiveContextValue | null>(null);

/**
 * Global live-update preference plus stream status. A single switch pauses
 * every surface; when the push stream is connected, queries stop polling and
 * are refreshed by stream events instead.
 */
export function LiveProvider({ children }: { children: ReactNode }) {
  const [autoRefresh, setAutoRefreshState] = useState<boolean>(() => {
    if (typeof localStorage === "undefined") return true;
    return localStorage.getItem(STORAGE_KEY) !== "false";
  });
  const [status, setStatusState] = useState<StreamStatus>("idle");

  const setAutoRefresh = useCallback((on: boolean) => {
    try {
      localStorage.setItem(STORAGE_KEY, String(on));
    } catch {
      /* ignore unavailable storage */
    }
    setAutoRefreshState(on);
  }, []);

  const setStatus = useCallback((next: StreamStatus) => {
    setStatusState((prev) => (prev === next ? prev : next));
  }, []);

  const value = useMemo<LiveContextValue>(() => {
    const streaming = autoRefresh && status === "open";
    return {
      autoRefresh,
      setAutoRefresh,
      status,
      setStatus,
      intervalMs: autoRefresh && !streaming ? POLL_FALLBACK_MS : false,
    };
  }, [autoRefresh, setAutoRefresh, status, setStatus]);

  return <LiveCtx.Provider value={value}>{children}</LiveCtx.Provider>;
}

export function useLive(): LiveContextValue {
  const ctx = useContext(LiveCtx);
  if (!ctx) throw new Error("useLive must be used within a LiveProvider");
  return ctx;
}
