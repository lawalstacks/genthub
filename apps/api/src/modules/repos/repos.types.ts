import type { RepoRef } from "@genthub/contracts";

/** A repo plus its freshly-minted write token (returned on create/fork). */
export interface MintedRepo extends RepoRef {
  token: string;
}

/** A short-lived, repo-scoped git token. */
export interface MintedToken {
  token: string;
  expiresAt: string;
}
