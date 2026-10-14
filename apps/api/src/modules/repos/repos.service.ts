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

/** Translate an Artifacts import failure into a typed, actionable AppError. */
function importError(e: unknown): AppError {
  const code = (e as { code?: string }).code ?? "";
  switch (code) {
    case "REMOTE_AUTH_REQUIRED":
      return new AppError(
        400,
        "That remote is private. Import a public HTTPS repo, or mirror it into the Artifacts remote yourself.",
        "remote_auth_required",
      );
    case "ALREADY_EXISTS":
      return AppError.conflict("a repo with that name already exists", "already_exists");
    case "INVALID_URL":
      return AppError.badRequest("That URL does not point to a git repository.", "invalid_url");
    case "NOT_FOUND":
      return AppError.notFound("remote repository not found");
    case "UPSTREAM_UNAVAILABLE":
      return new AppError(502, "the remote could not be reached", "upstream_unavailable");
    default:
      return AppError.badRequest((e as Error).message ?? "import failed", "repo_import_failed");
  }
}

/**
 * Repos service — business rules atop the Artifacts repository.
 * Names are already validated by the route's Zod schema; here we translate
 * Artifacts failures into typed AppErrors for a clean HTTP surface.
 */
export function reposService(env: Env) {
  const repo = reposRepository(env);

  /**
   * Mint a repo's first commit via the runner — a Worker cannot push git
   * content (the Artifacts binding is read-only for writes), so the push runs
   * in the runner's container as a dumb repo-admin job: no declare, no lease,
   * no model, so no agent ever owns a repository's root commit.
   *
   * Internal: the caller owns the access decision (the `seed` route gates on
   * ownership; `create` and `ensureSeeded` run on already-gated paths).
   * `skipInTest` is for the eager/self-heal callers only — tests mock the
   * runner for the explicit `seed` route, and create/dispatch should not
   * reach out to a runner during a unit test.
   */
  async function runnerSeed(
    repoName: string,
    targetRef: string,
    files?: Record<string, string>,
    skipInTest = false,
  ): Promise<{ ref?: string; seeded?: boolean; commit?: string }> {
    if (skipInTest && String(env.ENVIRONMENT) === "test") return {};
    let res: Response;
    try {
      res = await fetch(`${env.RUNNER_URL}/seed`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-genthub-runner-secret": env.RUNNER_SECRET ?? "",
        },
        body: JSON.stringify({ repo: repoName, targetRef, files }),
      });
    } catch (e) {
      throw new AppError(502, `seed failed: ${(e as Error).message}`, "seed_failed");
    }
    const body = (await res.json().catch(() => ({}))) as {
      error?: string;
      stderr?: string;
      ref?: string;
      seeded?: boolean;
      commit?: string;
    };
    if (!res.ok) {
      const detail = [body.error, body.stderr].filter(Boolean).join(": ");
      throw new AppError(502, `seed failed: ${detail || `runner ${res.status}`}`, "seed_failed");
    }
    return body;
  }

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
        // Auto-seed: a fresh repo needs one commit before anything can run in
        // it (runs merge into a ref), so mint the README baseline now instead
        // of failing the first dispatch with `repo_unseeded`. Best-effort —
        // dispatch retries via ensureSeeded, and the seed route stays as the
        // manual fallback if the runner is unreachable at this moment.
        try {
          await runnerSeed(input.name, minted.defaultBranch ?? "main", undefined, true);
        } catch {
          /* unseeded; ensureSeeded re-attempts at dispatch time */
        }
        return minted;
      } catch (e) {
        throw AppError.badRequest((e as Error).message, "repo_create_failed");
      }
    },

    /**
     * Permanently delete a repo. Owner (or admin) only — destructive and not
     * recoverable, so it is gated on the same ownership rule as writes. The D1
     * ownership mirror is dropped afterward, best-effort (Artifacts is the
     * source of truth).
     */
    async remove(repoName: string, actor?: Actor): Promise<{ repo: string; deleted: boolean }> {
      const [row] = await repo.findRepository(repoName);
      requireOwnership(actor, row?.createdBy ?? null);
      let deleted: boolean;
      try {
        deleted = await repo.remove(repoName);
      } catch (e) {
        throw AppError.badRequest((e as Error).message, "repo_delete_failed");
      }
      if (!deleted) throw AppError.notFound("repo not found");
      try {
        await repo.forgetRepository(repoName);
      } catch {
        /* ownership mirror is best-effort */
      }
      return { repo: repoName, deleted: true };
    },

    /**
     * Import a public git remote (e.g. GitHub) as a new repo. Public-HTTPS only:
     * the Artifacts binding has no credential parameter, so a private remote is
     * reported as `remote_auth_required` rather than silently failing.
     */
    async importRepo(
      input: {
        url: string;
        name: string;
        branch?: string;
        depth?: number;
        description?: string;
      },
      createdBy?: string,
    ): Promise<MintedRepo> {
      try {
        const minted = await repo.importRepo(
          { url: input.url, branch: input.branch, depth: input.depth },
          { name: input.name, description: input.description },
        );
        try {
          await repo.recordRepository(input.name, createdBy);
        } catch {
          /* ownership mirror is best-effort */
        }
        return minted;
      } catch (e) {
        throw importError(e);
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

    /**
     * Seed an empty repo with its first commit.
     *
     * A run merges into the target ref, so a repo with zero commits cannot be
     * dispatched — fleet/dispatch return `repo_unseeded` until it has one. A
     * Worker cannot write git content (the Artifacts binding is read-only for
     * content), so the push runs in the runner's container as a dumb repo-admin
     * job: no declare, no lease, no model, so no agent ever owns a repository's
     * root commit. This method owns the decision — existence, ownership,
     * read-only, path safety — and the runner only executes git.
     */
    async seed(
      repoName: string,
      input: { targetRef: string; files?: Record<string, string> },
      actor?: Actor,
    ): Promise<{ repo: string; ref: string; seeded: boolean; commit?: string }> {
      let info: { readOnly: boolean };
      try {
        info = await repo.info(repoName);
      } catch {
        throw AppError.notFound("repo not found");
      }
      // Seeding writes repo content — the same gate as a write token.
      const [row] = await repo.findRepository(repoName);
      requireOwnership(actor, row?.createdBy ?? null);
      if (info.readOnly) {
        throw AppError.conflict(`repo "${repoName}" is read-only`, "repo_read_only");
      }
      for (const path of Object.keys(input.files ?? {})) {
        // Mirrors the runner's own check: conservative charset, no traversal.
        if (
          !/^[A-Za-z0-9.][A-Za-z0-9._/-]*$/.test(path) ||
          path.split("/").some((seg) => seg === "." || seg === "..")
        ) {
          throw AppError.badRequest(`invalid seed file path: ${path}`, "invalid_path");
        }
      }

      const body = await runnerSeed(repoName, input.targetRef, input.files);
      return {
        repo: repoName,
        ref: body.ref ?? input.targetRef,
        seeded: body.seeded ?? false,
        ...(body.commit ? { commit: body.commit } : {}),
      };
    },

    /**
     * Make a repo dispatchable: if it has no commits yet, mint the root commit
     * via the runner (a generic README — no agent authors it) instead of
     * failing the dispatch. Returns false only when the repo is absent or
     * seeding failed, so callers keep the typed `repo_unseeded` error.
     * Internal — dispatch/fleet already gate who may run, and the root commit
     * grants no agent any scope.
     */
    async ensureSeeded(repoName: string): Promise<boolean> {
      if (await repo.isSeeded(repoName)) return true;
      try {
        await repo.info(repoName);
      } catch {
        return false; // repo doesn't exist — callers report the typed error
      }
      try {
        await runnerSeed(repoName, "main", undefined, true);
      } catch {
        /* fall through to the recheck; the typed error stays with the caller */
      }
      return repo.isSeeded(repoName);
    },

    async info(repoName: string) {
      try {
        return await repo.info(repoName);
      } catch {
        throw AppError.notFound("repo not found");
      }
    },

    /**
     * Branches of a repo (public read). Enumerated over the Git protocol, so a
     * transport failure is a 502 (not a misleading "repo not found").
     */
    async branches(repoName: string) {
      let result: Awaited<ReturnType<typeof repo.listBranches>>;
      try {
        result = await repo.listBranches(repoName);
      } catch (e) {
        throw new AppError(502, `could not read branches: ${(e as Error).message}`, "git_error");
      }
      if (!result) throw AppError.notFound("repo not found");
      return {
        repo: repoName,
        defaultBranch: result.defaultBranch,
        head: result.head,
        branches: result.branches,
      };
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

    /** Flat, recursive path listing at a ref — powers the file finder. */
    async entries(repoName: string, input: { ref?: string }, limit = 5000) {
      let result: Awaited<ReturnType<typeof repo.walkTree>>;
      try {
        result = await repo.walkTree(repoName, input.ref, limit);
      } catch {
        throw AppError.notFound("repo not found");
      }
      if (!result) throw AppError.notFound("ref not found");
      return {
        repo: repoName,
        ref: input.ref ?? "HEAD",
        resolvedCommit: result.commit.hash,
        truncated: result.truncated,
        entries: result.entries,
      };
    },

    /** A single commit plus its file-level diff against its first parent. */
    async commit(repoName: string, hash: string) {
      let result: Awaited<ReturnType<typeof repo.commitDiff>>;
      try {
        result = await repo.commitDiff(repoName, hash);
      } catch {
        throw AppError.notFound("repo not found");
      }
      if (!result) throw AppError.notFound("commit not found");
      return {
        repo: repoName,
        commit: {
          hash: result.commit.hash,
          treeHash: result.commit.treeHash,
          message: result.commit.message,
          author: result.commit.author,
          committedAt: result.commit.committedAt,
          parents: result.commit.parents,
        },
        parent: result.parent?.hash ?? null,
        changes: result.changes,
      };
    },

    /** First-parent commit history at a ref. */
    async history(repoName: string, input: { ref?: string; limit?: number; offset?: number }) {      let commits: Awaited<ReturnType<typeof repo.log>>;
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
