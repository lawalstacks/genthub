import { AppError } from "../../lib/errors";
import type { MintedRepo, MintedToken } from "./repos.types";
import { reposRepository } from "./repos.repository";

/**
 * Repos service — business rules atop the Artifacts repository.
 * Names are already validated by the route's Zod schema; here we translate
 * Artifacts failures into typed AppErrors for a clean HTTP surface.
 */
export function reposService(env: Env) {
  const repo = reposRepository(env);

  return {
    async list(limit?: number): Promise<unknown[]> {
      return repo.list(limit ?? 100);
    },

    async create(input: {
      name: string;
      description?: string;
      readOnly?: boolean;
    }): Promise<MintedRepo> {
      try {
        return await repo.create(input.name, {
          description: input.description,
          readOnly: input.readOnly,
        });
      } catch (e) {
        throw AppError.badRequest((e as Error).message, "repo_create_failed");
      }
    },

    async fork(
      source: string,
      input: { name: string; description?: string },
    ): Promise<MintedRepo> {
      try {
        return await repo.fork(source, input.name, {
          description: input.description,
          defaultBranchOnly: true,
        });
      } catch (e) {
        throw AppError.badRequest((e as Error).message, "repo_fork_failed");
      }
    },

    async mintToken(
      repoName: string,
      scope: "read" | "write",
      ttlSeconds?: number,
    ): Promise<MintedToken & { ttlSeconds: number }> {
      const ttl = Math.min(Math.max(ttlSeconds ?? 3600, 60), 86_400);
      try {
        const minted = await repo.mintToken(repoName, scope, ttl);
        return { ...minted, ttlSeconds: ttl };
      } catch (e) {
        throw AppError.badRequest((e as Error).message, "token_mint_failed");
      }
    },
  };
}
