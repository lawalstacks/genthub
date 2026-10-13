import type { RepoAccess } from "@genthub/contracts";
import type { MintedRepo, MintedToken } from "./repos.types";

/**
 * Repos repository — the ONLY place that talks to the Cloudflare Artifacts
 * binding. Everything above it (service/route) is storage-agnostic.
 */
export function reposRepository(env: Env) {
  return {
    async list(limit = 100): Promise<unknown[]> {
      const page = await env.ARTIFACTS.list({ limit });
      return page.repos;
    },

    async create(
      name: string,
      opts: { description?: string; readOnly?: boolean } = {},
    ): Promise<MintedRepo> {
      const created = await env.ARTIFACTS.create(name, {
        description: opts.description,
        readOnly: opts.readOnly ?? false,
        setDefaultBranch: "main",
      });
      return {
        name: created.name,
        remote: created.remote,
        defaultBranch: created.defaultBranch ?? "main",
        token: created.token,
      };
    },

    async fork(
      source: string,
      target: string,
      opts: { description?: string; readOnly?: boolean; defaultBranchOnly?: boolean } = {},
    ): Promise<MintedRepo> {
      const handle = await env.ARTIFACTS.get(source);
      const forked = await handle.fork(target, {
        description: opts.description,
        readOnly: opts.readOnly ?? false,
        defaultBranchOnly: opts.defaultBranchOnly ?? true,
      });
      return {
        name: forked.name,
        remote: forked.remote,
        defaultBranch: forked.defaultBranch ?? "main",
        token: forked.token,
      };
    },

    async mintToken(
      repoName: string,
      scope: RepoAccess,
      ttlSeconds: number,
    ): Promise<MintedToken> {
      const handle = await env.ARTIFACTS.get(repoName);
      const result = await handle.createToken(scope, ttlSeconds);
      return { token: result.plaintext, expiresAt: result.expiresAt };
    },
  };
}
