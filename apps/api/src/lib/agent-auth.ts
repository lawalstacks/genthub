import { timingSafeEqual } from "./auth";

/**
 * Agent credentials — bearer tokens for non-human actors.
 *
 * Format: `agt_<prefix>_<secret>` where `prefix` is a non-secret token id (for
 * lookup + display in the dashboard) and `secret` is 32 random bytes (hex).
 *
 * We persist only the SHA-256 of the secret, so a leaked database row cannot be
 * replayed as a bearer token. The prefix is indexed so resolving an actor is a
 * single D1 lookup regardless of how agents are named.
 */

const TOKEN_PREFIX = "agt_";
const PREFIX_BYTES = 6; // 12 hex chars
const SECRET_BYTES = 32; // 64 hex chars

function toHex(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}

export interface MintedAgentToken {
  /** Full bearer token — returned to the caller once, never stored. */
  token: string;
  /** Non-secret display prefix, e.g. "agt_ab12cd34ef56". */
  prefix: string;
  /** SHA-256 hex of the secret half. */
  hash: string;
}

/** SHA-256 (hex) of a secret half. */
export async function hashAgentSecret(secret: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  return toHex(new Uint8Array(digest));
}

/** Mint a fresh token. The caller chooses the agent id to store it against. */
export async function mintAgentToken(): Promise<MintedAgentToken> {
  const prefix = toHex(crypto.getRandomValues(new Uint8Array(PREFIX_BYTES)));
  const secret = toHex(crypto.getRandomValues(new Uint8Array(SECRET_BYTES)));
  return {
    token: `${TOKEN_PREFIX}${prefix}_${secret}`,
    prefix,
    hash: await hashAgentSecret(secret),
  };
}

/** True when a bearer token is shaped like an agent token. */
export function isAgentToken(token: string): boolean {
  return token.startsWith(TOKEN_PREFIX);
}

/** Split an agent token into its lookup prefix + secret half. Null if malformed. */
export function parseAgentToken(token: string): { prefix: string; secret: string } | null {
  if (!isAgentToken(token)) return null;
  const rest = token.slice(TOKEN_PREFIX.length);
  const sep = rest.indexOf("_");
  if (sep <= 0 || sep === rest.length - 1) return null;
  return { prefix: rest.slice(0, sep), secret: rest.slice(sep + 1) };
}

/** Constant-time compare of a presented secret against a stored hash. */
export async function verifyAgentSecret(secret: string, expectedHash: string): Promise<boolean> {
  return timingSafeEqual(await hashAgentSecret(secret), expectedHash);
}
