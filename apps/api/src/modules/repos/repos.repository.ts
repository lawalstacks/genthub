import { drizzle } from "drizzle-orm/d1";
import { eq } from "drizzle-orm";
import { repositories } from "../../db/schema";
import type { RepoAccess } from "@genthub/contracts";
import type { MintedRepo, MintedToken } from "./repos.types";

/** A ref line from a Git ref advertisement. */
export interface GitRef {
  name: string;
  hash: string;
}

export interface RefAdvertisement {
  /** Commit id HEAD resolves to, if advertised. */
  head: string | null;
  /** Branch HEAD points at, read from the `symref=HEAD:refs/heads/…` capability. */
  defaultBranch: string | null;
  refs: GitRef[];
}

/**
 * Parse a v0/v1 Git `info/refs?service=git-upload-pack` advertisement.
 *
 * Refs live in the Git protocol's *data plane*, which the Artifacts binding
 * cannot reach — so branches are enumerated here, from the same pkt-line
 * stream `git ls-remote` consumes. Smart HTTP prefixes a `# service=…` banner
 * pkt; each ref pkt is `<sha> <refname>`, and the first also carries
 * NUL-separated capabilities (including `symref=HEAD:refs/heads/<default>`).
 */
export function parseRefAdvertisement(body: string): RefAdvertisement {
  const refs: GitRef[] = [];
  let head: string | null = null;
  let defaultBranch: string | null = null;

  let i = 0;
  while (i + 4 <= body.length) {
    const len = Number.parseInt(body.slice(i, i + 4), 16);
    if (!Number.isFinite(len)) break; // not a pkt-line
    if (len === 0) {
      i += 4; // flush-pkt: separates the banner from the refs, and ends the stream
      continue;
    }
    if (len < 4) break; // malformed length
    const payload = body.slice(i + 4, i + len);
    i += len;

    if (payload.startsWith("#")) continue; // "# service=git-upload-pack\n"

    const [refPart, caps = ""] = payload.split("\0");
    const symref = /\bsymref=HEAD:refs\/heads\/([^\s]+)/.exec(caps);
    if (symref) defaultBranch = symref[1];

    const text = refPart.trim();
    const space = text.indexOf(" ");
    if (space < 0) continue;
    const hash = text.slice(0, space);
    const name = text.slice(space + 1);
    if (name === "HEAD") head = hash;
    else if (name.startsWith("refs/")) refs.push({ name, hash });
  }

  return { head, defaultBranch, refs };
}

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

/** How a path changed between two trees. */
export type DiffStatus = "added" | "removed" | "modified";

export interface DiffEntry {
  path: string;
  status: DiffStatus;
}

/** Depth-first enumeration of every blob under a tree, each tagged `status`. */
async function collectTree(
  handle: TreeReader,
  treeHash: string,
  prefix: string,
  status: DiffStatus,
  out: DiffEntry[],
): Promise<void> {
  const children = await handle.readTree(treeHash);
  if (!children) return;
  for (const e of children) {
    const path = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.type === "tree") await collectTree(handle, e.hash, path, status, out);
    else out.push({ path, status });
  }
}

/**
 * File-level name-status diff between two trees.
 *
 * Unlike `diffTrees` (which prunes a whole added/removed subtree to a single
 * directory path so scope checks can match a declared directory), this expands
 * added/removed subtrees into individual files, so the console can render a
 * commit's changed-file list the way GitHub does.
 */
async function diffTreeEntries(
  handle: TreeReader,
  fromTree: string | null,
  toTree: string | null,
  prefix: string,
  out: DiffEntry[],
): Promise<void> {
  const [from, to] = await Promise.all([
    fromTree ? handle.readTree(fromTree) : Promise.resolve(null),
    toTree ? handle.readTree(toTree) : Promise.resolve(null),
  ]);
  const before = new Map((from ?? []).map((e) => [e.name, e]));
  const after = new Map((to ?? []).map((e) => [e.name, e]));

  for (const name of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(name);
    const b = after.get(name);
    const path = prefix ? `${prefix}/${name}` : name;
    if (a && b && a.hash === b.hash) continue;
    if (a?.type === "tree" && b?.type === "tree") {
      await diffTreeEntries(handle, a.hash, b.hash, path, out);
    } else if (a?.type === "tree") {
      // A directory was removed, or replaced by a file.
      await collectTree(handle, a.hash, path, "removed", out);
      if (b) out.push({ path, status: "added" });
    } else if (b?.type === "tree") {
      // A directory was added, or replaced a file.
      if (a) out.push({ path, status: "removed" });
      await collectTree(handle, b.hash, path, "added", out);
    } else if (a && b) {
      out.push({ path, status: "modified" });
    } else if (b) {
      out.push({ path, status: "added" });
    } else {
      out.push({ path, status: "removed" });
    }
  }
}

/**
 * Resolve a ref (branch, tag, or commit id) to a commit. `log` resolves any ref
 * to its first-parent history and defaults to HEAD, so it is the single door to
 * a commit regardless of what the caller passes.
 */
async function resolveHead(
  handle: ArtifactsRepo,
  ref?: string,
): Promise<ArtifactsCommitMetadata | null> {
  const [head] = await handle.log(ref ? { ref, limit: 1 } : { limit: 1 });
  return head ?? null;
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

    /** Drop the D1 ownership mirror for a repo. */
    forgetRepository(name: string): Promise<unknown> {
      const db = drizzle(env.DB);
      return db.delete(repositories).where(eq(repositories.name, name));
    },

    /**
     * Upsert the mirror row's description. The Artifacts binding has no
     * update method, so editable settings live here; the mirror row is
     * created on first edit for repos seeded before it existed.
     */
    async describeRepository(name: string, description: string): Promise<void> {
      const db = drizzle(env.DB);
      await db
        .insert(repositories)
        .values({ name, description, createdAt: Date.now() })
        .onConflictDoUpdate({ target: repositories.name, set: { description } });
    },

    /** Every mirror row's name + description — overlays the Artifacts list. */
    async repositoryNotes(): Promise<Array<{ name: string; description: string | null }>> {
      const db = drizzle(env.DB);
      return db
        .select({ name: repositories.name, description: repositories.description })
        .from(repositories);
    },

    /** Delete the Artifacts repo (and its tokens). False when it does not exist. */
    async remove(name: string): Promise<boolean> {
      return env.ARTIFACTS.delete(name);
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

    /**
     * Import a public git remote (e.g. GitHub) as a new Artifacts repo. The
     * binding is public-HTTPS only — there is no credential parameter, so a
     * private remote surfaces as REMOTE_AUTH_REQUIRED.
     */
    async importRepo(
      source: { url: string; branch?: string; depth?: number },
      target: { name: string; description?: string; readOnly?: boolean },
    ): Promise<MintedRepo> {
      const imported = await env.ARTIFACTS.import({
        source: { url: source.url, branch: source.branch, depth: source.depth },
        target: {
          name: target.name,
          opts: { description: target.description, readOnly: target.readOnly ?? false },
        },
      });
      return {
        name: imported.name,
        remote: imported.remote,
        defaultBranch: imported.defaultBranch ?? "main",
        token: imported.token,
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
    async log(repoName: string, opts: { ref?: string; limit?: number; offset?: number } = {}) {
      const handle = await env.ARTIFACTS.get(repoName);
      return handle.log(opts);
    },

    /** Current repo metadata (Artifacts is the source of truth). */
    async info(repoName: string) {
      const handle = await env.ARTIFACTS.get(repoName);
      return handle.info();
    },

    /**
     * Branches of a repo, enumerated from the Git protocol's ref advertisement
     * (the Artifacts binding can read a ref but neither list nor write them).
     * A short-lived read token authorizes the `info/refs` request; the default
     * branch comes from the HEAD symref, falling back to repo metadata.
     */
    async listBranches(
      repoName: string,
      ttlSeconds = 300,
    ): Promise<{
      defaultBranch: string;
      head: string | null;
      branches: { name: string; hash: string }[];
    } | null> {
      let handle: ArtifactsRepo;
      let info: ArtifactsRepoInfo;
      try {
        handle = await env.ARTIFACTS.get(repoName);
        info = await handle.info();
      } catch {
        return null; // repo lookup is the only "not found" source; treat it as absent
      }

      const { plaintext } = await handle.createToken("read", ttlSeconds);
      const res = await fetch(`${info.remote}/info/refs?service=git-upload-pack`, {
        headers: {
          Authorization: `Basic ${btoa(`x:${plaintext}`)}`,
          Accept: "application/x-git-upload-pack-advertisement",
        },
      });
      if (!res.ok) throw new Error(`git advertisement failed (${res.status})`);

      const ad = parseRefAdvertisement(await res.text());
      const branches = ad.refs
        .filter((r) => r.name.startsWith("refs/heads/"))
        .map((r) => ({ name: r.name.slice("refs/heads/".length), hash: r.hash }))
        .sort((a, b) => a.name.localeCompare(b.name));

      return {
        defaultBranch: ad.defaultBranch ?? info.defaultBranch,
        head: ad.head,
        branches,
      };
    },

    /**
     * Is the repo seeded — does it have at least one commit?
     *
     * A freshly created Artifacts repo is a valid repo with zero commits, and an
     * agent run cannot merge into a ref that does not exist yet. This is the
     * server-side probe for that precondition; seeding itself is a git write the
     * API cannot perform (a Worker), so it is an explicit operator step.
     *
     * Uses the Artifacts binding's `log()` rather than a git ref advertisement:
     * a direct binding call, no network round-trip, and an unseeded repo simply
     * reports an empty history.
     */
    async isSeeded(repoName: string): Promise<boolean> {
      try {
        const commits = await env.ARTIFACTS.get(repoName).then((h) => h.log({ limit: 1 }));
        return commits.length > 0;
      } catch {
        return false; // repo lookup failed: treat as absent (and therefore unseeded)
      }
    },

    /**
     * List a directory at a ref. Resolves the ref to a commit, walks the path
     * segments to the target tree, and returns its immediate children. Returns
     * null when the ref or any path segment cannot be resolved.
     */
    async listTree(
      repoName: string,
      ref: string | undefined,
      path: string,
    ): Promise<{ commit: ArtifactsCommitMetadata; entries: ArtifactsTreeEntry[] } | null> {
      const handle = await env.ARTIFACTS.get(repoName);
      const commit = await resolveHead(handle, ref);
      if (!commit) return null;

      let treeHash = commit.treeHash;
      for (const segment of path.split("/").filter(Boolean)) {
        const children = await handle.readTree(treeHash);
        const child = children?.find((e) => e.name === segment && e.type === "tree");
        if (!child) return null;
        treeHash = child.hash;
      }
      const entries = await handle.readTree(treeHash);
      if (!entries) return null;
      return { commit, entries };
    },

    /**
     * Flat, recursive listing of every path at a ref — the console's file
     * finder. Artifacts exposes only immediate tree children, so we walk the
     * whole tree depth-first. Bounded by `limit` so a pathological repo can't
     * exhaust the Worker; `truncated` reports when the cap was hit.
     */
    async walkTree(
      repoName: string,
      ref: string | undefined,
      limit: number,
    ): Promise<{
      commit: ArtifactsCommitMetadata;
      entries: { path: string; type: ArtifactsTreeEntry["type"] }[];
      truncated: boolean;
    } | null> {
      const handle = await env.ARTIFACTS.get(repoName);
      const commit = await resolveHead(handle, ref);
      if (!commit) return null;

      const entries: { path: string; type: ArtifactsTreeEntry["type"] }[] = [];
      let truncated = false;
      const walk = async (treeHash: string, prefix: string): Promise<void> => {
        if (entries.length >= limit) {
          truncated = true;
          return;
        }
        const children = await handle.readTree(treeHash);
        if (!children) return;
        for (const e of children) {
          if (entries.length >= limit) {
            truncated = true;
            return;
          }
          const path = prefix ? `${prefix}/${e.name}` : e.name;
          entries.push({ path, type: e.type });
          if (e.type === "tree") await walk(e.hash, path);
        }
      };
      await walk(commit.treeHash, "");
      return { commit, entries, truncated };
    },

    /**
     * Read a file at a ref. Resolves the ref to a commit first, then reads the
     * blob at that commit (Artifacts' `readFile` accepts a ref, but pinning to
     * the resolved hash keeps a listing and its file read consistent).
     */
    async fileAt(
      repoName: string,
      ref: string | undefined,
      path: string,
    ): Promise<{ commit: ArtifactsCommitMetadata; blob: Blob } | null> {
      const handle = await env.ARTIFACTS.get(repoName);
      const commit = await resolveHead(handle, ref);
      if (!commit) return null;
      const blob = await handle.readFile({ ref: commit.hash, path });
      return blob ? { commit, blob } : null;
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

    /**
     * A single commit plus its file-level name-status diff against its first
     * parent (null for a root commit). Returns null for an unknown commit.
     */
    async commitDiff(
      repoName: string,
      hash: string,
    ): Promise<{
      commit: ArtifactsCommitMetadata;
      parent: ArtifactsCommitMetadata | null;
      changes: DiffEntry[];
    } | null> {
      const handle = await env.ARTIFACTS.get(repoName);
      const commit = await handle.readCommit(hash);
      if (!commit) return null;
      const parent = commit.parents[0] ? await handle.readCommit(commit.parents[0]) : null;
      const changes: DiffEntry[] = [];
      await diffTreeEntries(handle, parent?.treeHash ?? null, commit.treeHash, "", changes);
      changes.sort((a, b) => a.path.localeCompare(b.path));
      return { commit, parent, changes };
    },
  };
}
