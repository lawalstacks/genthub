import { AppError } from "../../lib/errors";
import { requireOwnership, type Actor } from "../../lib/actor";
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

    async create(
      input: {
        name: string;
        description?: string;
        readOnly?: boolean;
      },
      createdBy?: string,
    ): Promise<MintedRepo> {
      try {
        const minted = await repo.create(input.name, {
          description: input.description,
          readOnly: input.readOnly,
        });
        try {
          await repo.recordRepository(input.name, createdBy);
        } catch {
          /* ownership mirror is best-effort */
        }
        return minted;
      } catch (e) {
        throw AppError.badRequest((e as Error).message, "repo_create_failed");
      }
    },

    async fork(
      source: string,
      input: { name: string; description?: string },
      createdBy?: string,
    ): Promise<MintedRepo> {
      try {
        const minted = await repo.fork(source, input.name, {
          description: input.description,
          defaultBranchOnly: true,
        });
        try {
          await repo.recordRepository(input.name, createdBy);
        } catch {
          /* ownership mirror is best-effort */
        }
        return minted;
      } catch (e) {
        throw AppError.badRequest((e as Error).message, "repo_fork_failed");
      }
    },

    async mintToken(
      repoName: string,
      scope: "read" | "write",
      ttlSeconds?: number,
      actor?: Actor,
    ): Promise<MintedToken & { ttlSeconds: number }> {
      // Write tokens steer the repo — owner-only (admin break-glass). Read
      // tokens are public, matching the playground's "watch everything" scope.
      if (scope === "write") {
        const [row] = await repo.findRepository(repoName);
        requireOwnership(actor, row?.createdBy ?? null);
      }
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
