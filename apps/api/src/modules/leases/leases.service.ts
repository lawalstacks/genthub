import { coordinatorFor } from "../coordinator/coordinator.client";

/**
 * Leases service — the read-side of the coordination layer. Every query is
 * scoped to a repo, which resolves to that repo's single coordinator instance.
 */
export function leasesService(env: Env) {
  return {
    async list(repo: string) {
      const coordinator = coordinatorFor(env, repo);
      const [leases, stats] = await Promise.all([
        coordinator.listActive(),
        coordinator.stats(),
      ]);
      return {
        repo,
        activeCount: leases.length,
        conflicted: stats.denied,
        stats,
        leases,
      };
    },

    async events(repo: string, limit = 50) {
      return { repo, events: await coordinatorFor(env, repo).recentEvents(limit) };
    },

    /**
     * Open the repo's live event feed: a hibernatable WebSocket when the request
     * carries `Upgrade: websocket`, otherwise Server-Sent Events. The coordinator
     * Durable Object decides which to serve.
     */
    async stream(repo: string, request: Request): Promise<Response> {
      return coordinatorFor(env, repo).fetch(request);
    },
  };
}
