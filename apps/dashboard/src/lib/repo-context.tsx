import { createContext, useContext, useMemo } from "react";
import type { ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { useRepos } from "./api/queries";
import type { RepoSummary } from "./api/types";

const STORAGE_KEY = "genthub.repo";

interface RepoContextValue {
  repos: RepoSummary[];
  repo: string;
  setRepo: (name: string) => void;
  isLoading: boolean;
}

const RepoCtx = createContext<RepoContextValue | null>(null);

/**
 * Selected-repository state, shared by every page. The selection lives in the
 * URL (`?repo=`) so views are linkable, with localStorage as the default.
 */
export function RepoProvider({ children }: { children: ReactNode }) {
  const reposQuery = useRepos();
  const [params, setParams] = useSearchParams();

  const repos = useMemo(() => reposQuery.data ?? [], [reposQuery.data]);
  const paramRepo = params.get("repo");
  const stored =
    typeof localStorage !== "undefined" ? (localStorage.getItem(STORAGE_KEY) ?? "") : "";

  // "" = All repositories (the default). An explicit ?repo= wins; otherwise the
  // last stored pick, if it still exists; otherwise All. Never silently pin the
  // user to the first repo — a missing selection means "everything", not "one".
  const repo = useMemo(() => {
    if (paramRepo !== null) return paramRepo;
    if (stored && repos.some((r) => r.name === stored)) return stored;
    return "";
  }, [paramRepo, stored, repos]);

  const value = useMemo<RepoContextValue>(
    () => ({
      repos,
      repo,
      isLoading: reposQuery.isLoading,
      setRepo: (name: string) => {
        if (name) localStorage.setItem(STORAGE_KEY, name);
        else localStorage.removeItem(STORAGE_KEY);
        const next = new URLSearchParams(params);
        if (name) next.set("repo", name);
        else next.delete("repo");
        setParams(next);
      },
    }),
    [repos, repo, reposQuery.isLoading, params, setParams],
  );

  return <RepoCtx.Provider value={value}>{children}</RepoCtx.Provider>;
}

export function useRepo(): RepoContextValue {
  const ctx = useContext(RepoCtx);
  if (!ctx) throw new Error("useRepo must be used within a RepoProvider");
  return ctx;
}
