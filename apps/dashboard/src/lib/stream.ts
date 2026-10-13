import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useRepo } from "./repo-context";
import { useLive } from "./live";
import { queryKeys } from "./api/queries";

/** Coalesce bursts of stream events into a single round of cache invalidation. */
const DEBOUNCE_MS = 250;

/**
 * Subscribe to the repo's Server-Sent Events stream and turn pushes into
 * TanStack Query cache invalidations.
 *
 * The transport is a push: the coordinator Durable Object streams an event the
 * moment a lease is granted/denied/released/expired, and we refetch only the
 * affected queries — no polling. When the stream is not connected, the queries
 * fall back to a slow interval (see `useLive().intervalMs`).
 */
export function useRepoStream(): void {
  const { repo } = useRepo();
  const { autoRefresh, setStatus } = useLive();
  const queryClient = useQueryClient();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!autoRefresh || !repo) {
      setStatus("idle");
      return;
    }

    setStatus("connecting");
    const source = new EventSource(`/v1/leases/stream?repo=${encodeURIComponent(repo)}`);

    const invalidate = () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.leases(repo) });
      queryClient.invalidateQueries({ queryKey: queryKeys.eventsRoot(repo) });
      queryClient.invalidateQueries({ queryKey: queryKeys.changes(repo) });
    };

    source.onopen = () => setStatus("open");
    source.onmessage = () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(invalidate, DEBOUNCE_MS);
    };
    source.onerror = () => setStatus("error");

    return () => {
      if (timer.current) clearTimeout(timer.current);
      source.close();
      setStatus("idle");
    };
  }, [autoRefresh, repo, queryClient, setStatus]);
}
