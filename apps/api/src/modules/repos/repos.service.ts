import { AppError } from "../../lib/errors";
import { requireOwnership, type Actor } from "../../lib/actor";
import type { MintedRepo, MintedToken } from "./repos.types";
import { reposRepository } from "./repos.repository";

/** Cap on inline blob content; larger files return metadata only. */
const MAX_BLOB_BYTES = 256 * 1024;

/**
 * Artifacts hands back a MIME-typed Blob. We only inline *textual* content;
 * everything else is described by metadata so the console never chokes on a
 * binary file.
 */
const TEXT_LIKE_MIME =
  /^(text\/|application\/(json|javascript|xml|x-yaml|yaml|toml|sql)\b|image\/svg\+xml)/;

function isBinaryMime(mime: string): boolean {
  return !TEXT_LIKE_MIME.test(mime);
}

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

    async info(repoName: string) {
      try {
        return await repo.info(repoName);
      } catch {
        throw AppError.notFound("repo not found");
      }
    },

    /** Directory listing at a ref (contents-style). */
    async tree(repoName: string, input: { ref?: string; path?: string }) {
      const path = (input.path ?? "").replace(/^\/+|\/+$/g, "");
      let result: Awaited<ReturnType<typeof repo.listTree>>;
      try {
        result = await repo.listTree(repoName, input.ref, path);
      } catch {
        throw AppError.notFound("repo not found");
      }
      if (!result) throw AppError.notFound("ref or path not found");

      return {
        repo: repoName,
        ref: input.ref ?? "HEAD",
        resolvedCommit: result.commit.hash,
        path,
        commit: {
          hash: result.commit.hash,
          message: result.commit.message,
          committedAt: result.commit.committedAt,
        },
        entries: result.entries.map((e) => ({
          name: e.name,
          path: path ? `${path}/${e.name}` : e.name,
          type: e.type,
          mode: e.mode,
          hash: e.hash,
        })),
      };
    },

    /** A single file's content at a ref (text inline, binary described). */
    async blob(repoName: string, input: { ref?: string; path: string }) {
      let file: Awaited<ReturnType<typeof repo.fileAt>>;
      try {
        file = await repo.fileAt(repoName, input.ref, input.path);
      } catch {
        throw AppError.notFound("repo not found");
      }
      if (!file) throw AppError.notFound("file not found");

      const mime = file.blob.type || "application/octet-stream";
      const binary = isBinaryMime(mime);
      const truncated = file.blob.size > MAX_BLOB_BYTES;
      const content = binary || truncated ? null : await file.blob.text();

      return {
        repo: repoName,
        ref: file.commit.hash,
        path: input.path,
        size: file.blob.size,
        mime,
        binary,
        truncated,
        content,
      };
    },

    /** First-parent commit history at a ref. */
    async history(repoName: string, input: { ref?: string; limit?: number; offset?: number }) {
      let commits: Awaited<ReturnType<typeof repo.log>>;
      try {
        commits = await repo.log(repoName, input);
      } catch {
        throw AppError.notFound("repo not found");
      }
      return {
        repo: repoName,
        ref: input.ref ?? "HEAD",
        commits: commits.map((c) => ({
          hash: c.hash,
          treeHash: c.treeHash,
          message: c.message,
          author: c.author,
          committedAt: c.committedAt,
          parents: c.parents,
        })),
      };
    },
  };
}
