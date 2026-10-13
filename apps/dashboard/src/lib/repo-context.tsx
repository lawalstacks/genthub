import { createContext, useContext, useEffect, useMemo } from "react";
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
  const paramRepo = params.get("repo") ?? "";
  const stored =
    typeof localStorage !== "undefined" ? (localStorage.getItem(STORAGE_KEY) ?? "") : "";

  const repo = useMemo(() => {
    if (paramRepo) return paramRepo;
    if (stored && repos.some((r) => r.name === stored)) return stored;
    return repos[0]?.name ?? "";
  }, [paramRepo, stored, repos]);

  // Reflect the resolved default into the URL once repos have loaded.
  useEffect(() => {
    if (repo && !paramRepo) {
      const next = new URLSearchParams(params);
      next.set("repo", repo);
      setParams(next, { replace: true });
    }
  }, [repo, paramRepo, params, setParams]);

  const value = useMemo<RepoContextValue>(
    () => ({
      repos,
      repo,
      isLoading: reposQuery.isLoading,
      setRepo: (name: string) => {
        localStorage.setItem(STORAGE_KEY, name);
        const next = new URLSearchParams(params);
        next.set("repo", name);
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
