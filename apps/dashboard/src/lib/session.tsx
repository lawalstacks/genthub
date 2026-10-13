import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { ApiError, apiFetch } from "./api/client";

export interface SessionUser {
  id: string;
  email: string;
  handle: string;
  createdAt: number;
}

export interface SessionInfo {
  user: SessionUser | null;
  providers: { magicLink: boolean; github: boolean };
}

type RequestCodeResult =
  | { ok: true; mode: "dev" | "delivered"; code?: string }
  | { ok: false; error: string; reason?: string };

export interface SessionContextValue {
  status: "loading" | "ready";
  user: SessionUser | null;
  providers: { magicLink: boolean; github: boolean };
  /** Email a one-time sign-in code. Resolves the returned `code` when the deployment is in dev mode. */
  requestCode: (email: string) => Promise<RequestCodeResult>;
  /** Exchange a code for a session. Returns the signed-in user. */
  signIn: (email: string, code: string) => Promise<SessionUser>;
  /** Clear the session cookie + local state. */
  signOut: () => Promise<void>;
}

const SessionContext = createContext<SessionContextValue | null>(null);

function errorReason(err: unknown): { error: string; reason?: string } {
  if (err instanceof ApiError) {
    const body = (err.body ?? {}) as { code?: string; error?: string };
    return { error: err.message, reason: body.code };
  }
  return { error: err instanceof Error ? err.message : "Unexpected error" };
}

/**
 * Session state for the console — who am I, what providers are available, and
 * the magic-link sign-in/sign-out actions. Reads `/v1/session` on mount; the
 * cookie (HttpOnly, same-origin) is what actually proves identity on the API.
 */
export function SessionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<"loading" | "ready">("loading");
  const [user, setUser] = useState<SessionUser | null>(null);
  const [providers, setProviders] = useState<{ magicLink: boolean; github: boolean }>({
    magicLink: false,
    github: false,
  });

  useEffect(() => {
    let cancelled = false;
    apiFetch<SessionInfo>("/session")
      .then((info) => {
        if (cancelled) return;
        setUser(info.user);
        setProviders(info.providers);
      })
      .catch(() => {
        /* offline / not configured — treat as anonymous */
      })
      .finally(() => {
        if (!cancelled) setStatus("ready");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const requestCode = useCallback(async (email: string): Promise<RequestCodeResult> => {
    try {
      return await apiFetch<RequestCodeResult>("/auth/magic-link/request", {
        method: "POST",
        body: JSON.stringify({ email }),
      });
    } catch (err) {
      return { ok: false, ...errorReason(err) };
    }
  }, []);

  const signIn = useCallback(async (email: string, code: string): Promise<SessionUser> => {
    const result = await apiFetch<{ user: SessionUser }>("/auth/magic-link/verify", {
      method: "POST",
      body: JSON.stringify({ email, code }),
    });
    setUser(result.user);
    return result.user;
  }, []);

  const signOut = useCallback(async () => {
    try {
      await apiFetch<{ ok: boolean }>("/auth/logout", { method: "POST" });
    } catch {
      /* best-effort — clear locally regardless */
    }
    setUser(null);
  }, []);

  const value = useMemo(
    () => ({ status, user, providers, requestCode, signIn, signOut }),
    [status, user, providers, requestCode, signIn, signOut],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("useSession must be used within SessionProvider");
  return ctx;
}