import { useQuery } from "@tanstack/react-query";
import { LIVE_MS, useLive } from "../live";
import { apiFetch, qs } from "./client";
import type {
  Agent,
  Change,
  Health,
  LeaseEvents,
  LeaseList,
  RepoSummary,
  Task,
} from "./types";

/** Central query-key factory — one place to invalidate from. */
export const queryKeys = {
  health: ["health"] as const,
  repos: ["repos"] as const,
  tasks: ["tasks"] as const,
  agents: ["agents"] as const,
  changes: (repo?: string, status?: string) => ["changes", repo ?? "*", status ?? "*"] as const,
  leases: (repo: string) => ["leases", repo] as const,
  events: (repo: string, limit = 50) => ["events", repo, limit] as const,
  /** Prefix for the events cache regardless of limit — used for invalidation. */
  eventsRoot: (repo: string) => ["events", repo] as const,
};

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

export { LIVE_MS };
