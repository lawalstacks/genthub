import type { RepoAccess, RepoRef } from "@genthub/contracts";

/** Artifacts repo name rules: lowercase alphanumeric + dashes. */
const REPO_NAME_RE = /^[a-z0-9][a-z0-9-]{0,127}$/;

export function isValidRepoName(name: string): boolean {
  return REPO_NAME_RE.test(name);
}

export interface MintedRepo extends RepoRef {
  token: string;
}

/** Create a repo in the bound Artifacts namespace. */
export async function createRepo(
  env: Env,
  name: string,
  opts: { description?: string; readOnly?: boolean } = {},
): Promise<MintedRepo> {
  if (!isValidRepoName(name)) {
    throw new Error("invalid repo name");
  }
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
}

/** Fork an existing repo into a new isolated working copy (GitHub-style). */
export async function forkRepo(
  env: Env,
  source: string,
  target: string,
  opts: { description?: string; readOnly?: boolean; defaultBranchOnly?: boolean } = {},
): Promise<MintedRepo> {
  if (!isValidRepoName(source) || !isValidRepoName(target)) {
    throw new Error("invalid repo name");
  }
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
}

/** Mint a short-lived repo-scoped token. */
export async function mintToken(
  env: Env,
  repoName: string,
  scope: RepoAccess,
  ttlSeconds: number,
): Promise<{ token: string; expiresAt: string }> {
  const handle = await env.ARTIFACTS.get(repoName);
  const result = await handle.createToken(scope, ttlSeconds);
  return { token: result.plaintext, expiresAt: result.expiresAt };
}

/** List repos in the namespace. */
export async function listRepos(
  env: Env,
  limit = 100,
): Promise<unknown[]> {
  const page = await env.ARTIFACTS.list({ limit });
  return page.repos;
}