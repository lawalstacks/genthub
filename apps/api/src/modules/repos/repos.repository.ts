import { drizzle } from "drizzle-orm/d1";
import { eq } from "drizzle-orm";
import { repositories } from "../../db/schema";
import type { RepoAccess } from "@genthub/contracts";
import type { MintedRepo, MintedToken } from "./repos.types";

/** Just the tree-read capability the diff walker needs. */
type TreeReader = { readTree(hash: string): Promise<ArtifactsTreeEntry[] | null> };

/**
 * Recursively collect repo-relative paths that differ between two trees.
 *
 * Artifacts exposes only immediate tree children (no server-side diff), so we
 * walk both trees in lockstep: identical object ids prune whole subtrees, and
 * anything added, removed, modified, or whose directory/file-ness changed is
 * recorded. An absent `fromTree` (root commit) means "everything is new".
 */
async function diffTrees(
  handle: TreeReader,
  fromTree: string | null,
  toTree: string,
  prefix: string,
  out: string[],
): Promise<void> {
  const [from, to] = await Promise.all([
    fromTree ? handle.readTree(fromTree) : Promise.resolve([] as ArtifactsTreeEntry[]),
    handle.readTree(toTree),
  ]);
  const before = new Map((from ?? []).map((e) => [e.name, e]));
  const after = new Map((to ?? []).map((e) => [e.name, e]));

  for (const name of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(name);
    const b = after.get(name);
    const path = prefix ? `${prefix}/${name}` : name;
    if (a && b && a.hash === b.hash) continue;
    if (a?.type === "tree" && b?.type === "tree") {
      await diffTrees(handle, a.hash, b.hash, path, out);
    } else {
      out.push(path);
    }
  }
}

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

    /**
     * D1 mirror row for ownership/visibility seeds. Best-effort: Artifacts is
     * the source of truth, so a failed insert never fails the operation.
     */
    recordRepository(name: string, createdBy: string | undefined): Promise<unknown> {
      const db = drizzle(env.DB);
      return db
        .insert(repositories)
        .values({ name, createdBy: createdBy ?? null, createdAt: Date.now() })
        .onConflictDoNothing();
    },

    /** D1 ownership row for a repo (Artifacts is still the source of truth). */
    findRepository(name: string) {
      const db = drizzle(env.DB);
      return db.select().from(repositories).where(eq(repositories.name, name)).limit(1);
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

    /** Decode a commit by object id. Returns null for an unknown commit. */
    async readCommit(repoName: string, hash: string) {
      const handle = await env.ARTIFACTS.get(repoName);
      return handle.readCommit(hash);
    },

    /** Immediate children of a tree object. Returns null for an unknown tree. */
    async readTree(repoName: string, hash: string) {
      const handle = await env.ARTIFACTS.get(repoName);
      return handle.readTree(hash);
    },

    /** First-parent commit history for a ref (newest first). */
    async log(repoName: string, opts: { ref?: string; limit?: number } = {}) {
      const handle = await env.ARTIFACTS.get(repoName);
      return handle.log(opts);
    },

    /**
     * Repo-relative paths changed by a commit, computed against its first
     * parent. Push-time validation uses this when the caller does not supply
     * the diff. Best-effort: an unknown commit yields [].
     */
    async changedPaths(repoName: string, commitHash: string): Promise<string[]> {
      const handle = await env.ARTIFACTS.get(repoName);
      const commit = await handle.readCommit(commitHash);
      if (!commit) return [];
      const parent = commit.parents[0]
        ? await handle.readCommit(commit.parents[0])
        : null;
      const out: string[] = [];
      await diffTrees(handle, parent?.treeHash ?? null, commit.treeHash, "", out);
      return out.sort();
    },
  };
}
