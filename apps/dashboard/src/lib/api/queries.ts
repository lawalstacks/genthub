import { useQuery } from "@tanstack/react-query";
import { LIVE_MS, useLive } from "../live";
import { apiFetch, qs } from "./client";
import type {
  Activity,
  Agent,
  Change,
  CothinkSession,
  CothinkTurn,
  Health,
  LeaseEvents,
  LeaseList,
  ModelSettings,
  RepoBlob,
  RepoBranches,
  RepoCommitDetail,
  RepoEntries,
  RepoHistory,
  RepoInfo,
  RepoSummary,
  RepoTree,
  ReviewRequest,
  Run,
  SupervisorSettings,
  Task,
} from "./types";

/** Central query-key factory — one place to invalidate from. */
export const queryKeys = {
  health: ["health"] as const,
  repos: ["repos"] as const,
  tasks: ["tasks"] as const,
  agents: ["agents"] as const,
  changes: (repo?: string, status?: string) => ["changes", repo ?? "*", status ?? "*"] as const,
  /** A change's second-party review requests (Phase 3). */
  reviews: (changeId: string) => ["reviews", changeId] as const,
  leases: (repo: string) => ["leases", repo] as const,
  events: (repo: string, limit = 50) => ["events", repo, limit] as const,
  /** Prefix for the events cache regardless of limit — used for invalidation. */
  eventsRoot: (repo: string) => ["events", repo] as const,
  activity: (repo?: string, limit = 50) => ["activity", repo ?? "*", limit] as const,
  /** Prefix for the activity cache regardless of limit — used for invalidation. */
  activityRoot: (repo?: string) => ["activity", repo ?? "*"] as const,
  /** The platform supervisor's stream (Cothink) — under the activity prefix so repo-stream invalidation covers it. */
  supervisor: (repo: string) => ["activity", repo, "supervisor"] as const,
  /** Managed runs — keyed by optional task filter. */
  runs: (taskId?: string) => ["runs", taskId ?? "*"] as const,
  /** Platform model configuration (BYOK). */
  modelSettings: ["settings", "model"] as const,
  /** Supervisor (Thinker) connection — hosted-Thinker bridge. */
  supervisorSettings: ["settings", "supervisor"] as const,
  /** Durable operator↔Thinker conversation. */
  cothinkHistory: ["cothink", "history"] as const,
  /** The signed-in actor's cothink session list. */
  cothinkSessions: ["cothink", "sessions"] as const,
  /** Content read surface — keyed by repo + path so navigation caches cleanly. */
  repo: (name: string) => ["repo", name] as const,
  repoTree: (name: string, path: string, ref?: string) =>
    ["repo", name, "tree", ref ?? "", path] as const,
  repoBlob: (name: string, path: string, ref?: string) =>
    ["repo", name, "blob", ref ?? "", path] as const,
  repoLog: (name: string, limit: number) => ["repo", name, "log", limit] as const,
  repoEntries: (name: string) => ["repo", name, "entries"] as const,
  repoBranches: (name: string) => ["repo", name, "branches"] as const,
  repoCommit: (name: string, hash: string) => ["repo", name, "commit", hash] as const,
};

/** Repo content is immutable per ref — no live polling; cache generously. */
const CONTENT_STALE_MS = 60_000;

/** Health is checked less aggressively than coordination traffic. */
const HEALTH_MS = 15_000;

export function useHealth() {
  const { autoRefresh } = useLive();
  return useQuery({
    queryKey: queryKeys.health,
    queryFn: () => apiFetch<Health>("/health"),
    refetchInterval: autoRefresh ? HEALTH_MS : false,
  });
}

/** The platform model configuration — read-only for anonymous viewers. */
export function useModelSettings() {
  return useQuery({
    queryKey: queryKeys.modelSettings,
    queryFn: () => apiFetch<ModelSettings>("/settings/model"),
    staleTime: 30_000,
  });
}

export function useRepos() {
  const { intervalMs } = useLive();
  return useQuery({
    queryKey: queryKeys.repos,
    queryFn: () => apiFetch<{ repos: RepoSummary[] }>("/repos").then((r) => r.repos),
    staleTime: 30_000,
    refetchInterval: intervalMs,
  });
}

export function useTasks() {
  const { intervalMs } = useLive();
  return useQuery({
    queryKey: queryKeys.tasks,
    queryFn: () => apiFetch<{ tasks: Task[] }>("/tasks").then((r) => r.tasks),
    refetchInterval: intervalMs,
  });
}

export function useAgents() {
  const { intervalMs } = useLive();
  return useQuery({
    queryKey: queryKeys.agents,
    queryFn: () => apiFetch<{ agents: Agent[] }>("/agents").then((r) => r.agents),
    refetchInterval: intervalMs,
  });
}

/**
 * Managed runs (optionally filtered to one task). Polls on the live cadence so
 * a dispatch shows queued → running → done without a manual refresh.
 */
export function useRuns(taskId?: string) {
  const { intervalMs } = useLive();
  return useQuery({
    queryKey: queryKeys.runs(taskId),
    queryFn: () =>
      apiFetch<{ runs: Run[] }>(`/runs${qs({ taskId, limit: 100 })}`).then((r) => r.runs),
    refetchInterval: intervalMs,
  });
}

export function useChanges(repo?: string, status?: string) {
  const { intervalMs } = useLive();
  return useQuery({
    queryKey: queryKeys.changes(repo, status),
    queryFn: () =>
      apiFetch<{ changes: Change[] }>(`/changes${qs({ repo, status, limit: 100 })}`).then(
        (r) => r.changes,
      ),
    refetchInterval: intervalMs,
  });
}

/** A change's second-party review requests (Phase 3), polled live. */
export function useChangeReviews(changeId: string, enabled = true) {
  const { intervalMs } = useLive();
  return useQuery({
    queryKey: queryKeys.reviews(changeId),
    queryFn: () =>
      apiFetch<{ reviews: ReviewRequest[] }>(`/reviews/change/${changeId}`).then(
        (r) => r.reviews,
      ),
    refetchInterval: intervalMs,
    enabled,
  });
}

export function useLeases(repo: string) {
  const { intervalMs } = useLive();
  return useQuery({
    queryKey: queryKeys.leases(repo),
    queryFn: () => apiFetch<LeaseList>(`/leases${qs({ repo })}`),
    enabled: Boolean(repo),
    refetchInterval: intervalMs,
  });
}

export function useEvents(repo: string, limit = 50) {
  const { intervalMs } = useLive();
  return useQuery({
    queryKey: queryKeys.events(repo, limit),
    queryFn: () => apiFetch<LeaseEvents>(`/leases/events${qs({ repo, limit })}`),
    enabled: Boolean(repo),
    refetchInterval: intervalMs,
  });
}

/**
 * Recent agent work activity for a repo (public). This is the high-frequency
 * layer under coordination: the steps agents report while they work, distinct
 * from the coordinator's lease decisions.
 */
export function useActivity(repo?: string, limit = 50) {
  const { intervalMs } = useLive();
  return useQuery({
    queryKey: queryKeys.activity(repo, limit),
    queryFn: () =>
      apiFetch<{ activity: Activity[] }>(`/activity${qs({ repo, limit })}`).then((r) => r.activity),
    enabled: Boolean(repo),
    refetchInterval: intervalMs,
  });
}

/** The platform supervisor's stream for a repo — supervisor.* verdicts/notes (Cothink panel). */
export function useSupervisorFeed(repo?: string, limit = 20) {
  const { intervalMs } = useLive();
  return useQuery({
    queryKey: queryKeys.supervisor(repo ?? "*"),
    queryFn: () =>
      apiFetch<{ activity: Activity[] }>(
        `/activity${qs({ repo, type: "supervisor.", limit })}`,
      ).then((r) => r.activity),
    enabled: Boolean(repo),
    refetchInterval: intervalMs,
  });
}

/** Whether (and how) a Thinker is connected — drives the Cothink connect card. */
export function useSupervisorSettings() {
  return useQuery({
    queryKey: queryKeys.supervisorSettings,
    queryFn: () => apiFetch<SupervisorSettings>("/settings/supervisor"),
  });
}

/** Durable operator↔Thinker conversation, replayed from the Thinker's memory. */
export function useCothinkHistory(enabled: boolean, sessionId?: string) {
  return useQuery({
    queryKey: [...queryKeys.cothinkHistory, sessionId ?? "latest"],
    queryFn: () =>
      apiFetch<{ turns: CothinkTurn[] }>(`/cothink/history${qs({ sessionId })}`).then((r) => r.turns),
    enabled,
    retry: false,
  });
}

/** The signed-in actor's session list — panel session history (pure D1, no Thinker needed). */
export function useCothinkSessions(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.cothinkSessions,
    queryFn: () =>
      apiFetch<{ sessions: CothinkSession[] }>("/cothink/sessions").then((r) => r.sessions),
    enabled,
    retry: false,
  });
}

export function useRepo(name: string) {
  return useQuery({
    queryKey: queryKeys.repo(name),
    queryFn: () => apiFetch<RepoInfo>(`/repos/${name}`),
    enabled: Boolean(name),
    staleTime: CONTENT_STALE_MS,
  });
}

export function useRepoTree(name: string, path: string, ref?: string) {
  return useQuery({
    queryKey: queryKeys.repoTree(name, path, ref),
    queryFn: () => apiFetch<RepoTree>(`/repos/${name}/tree${qs({ path, ref })}`),
    enabled: Boolean(name),
    staleTime: CONTENT_STALE_MS,
  });
}

export function useRepoBlob(name: string, path: string | null, ref?: string) {
  return useQuery({
    queryKey: queryKeys.repoBlob(name, path ?? "", ref),
    queryFn: () => apiFetch<RepoBlob>(`/repos/${name}/blob${qs({ path, ref })}`),
    enabled: Boolean(name) && Boolean(path),
    staleTime: CONTENT_STALE_MS,
  });
}

/** Repo-wide flat path list — only fetched once the file finder is opened. */
export function useRepoEntries(name: string, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.repoEntries(name),
    queryFn: () => apiFetch<RepoEntries>(`/repos/${name}/entries`),
    enabled: Boolean(name) && enabled,
    staleTime: CONTENT_STALE_MS,
  });
}

/** Branches — enumerated from the git ref advertisement. */
export function useRepoBranches(name: string) {
  return useQuery({
    queryKey: queryKeys.repoBranches(name),
    queryFn: () => apiFetch<RepoBranches>(`/repos/${name}/branches`),
    enabled: Boolean(name),
    staleTime: CONTENT_STALE_MS,
  });
}

export function useRepoLog(name: string, limit = 20) {
  return useQuery({
    queryKey: queryKeys.repoLog(name, limit),
    queryFn: () => apiFetch<RepoHistory>(`/repos/${name}/log${qs({ limit })}`),
    enabled: Boolean(name),
    staleTime: CONTENT_STALE_MS,
  });
}

/** A single commit's metadata + changed files — fetched only when opened. */
export function useRepoCommit(name: string, hash: string | null) {
  return useQuery({
    queryKey: queryKeys.repoCommit(name, hash ?? ""),
    queryFn: () => apiFetch<RepoCommitDetail>(`/repos/${name}/commits/${hash}`),
    enabled: Boolean(name) && Boolean(hash),
    staleTime: CONTENT_STALE_MS,
  });
}

export { LIVE_MS };
