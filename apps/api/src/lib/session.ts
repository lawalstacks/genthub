import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import type { CookieOptions } from "hono/utils/cookie";
import { timingSafeEqual } from "./auth";

/**
 * Signed session cookies.
 *
 * The cookie VALUE is `payload.signature` where payload is
 * base64url(JSON `{ uid, exp }`) and the signature is HMAC-SHA256 over the
 * payload keyed by `SESSION_SECRET`. Signing is deliberate: it's the same
 * "signed but stateless" model as Express signed cookies — no server-side
 * session store to keep consistent, revocable only via expiry, tamper-proof.
 *
 * Cookie PLUMBING (parse/set/delete) is done with hono/cookie rather than
 * hand-rolled header strings — correctness without reinventing the framework.
 */

export const SESSION_COOKIE = "gh_session";
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export interface SessionPayload {
  uid: string;
  exp: number;
}

function b64url(input: string | Uint8Array): string {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function unb64url(input: string): string {
  const b64 = input.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64);
  const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

async function hmac(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  return b64url(new Uint8Array(sig));
}

/** Build the signed cookie value for a session. */
export async function createSessionCookie(uid: string, secret: string): Promise<string> {
  const payload = b64url(JSON.stringify({ uid, exp: Date.now() + SESSION_TTL_MS }));
  return `${payload}.${await hmac(secret, payload)}`;
}

/** Verify a signed cookie value, returning the payload or null. */
export async function verifySessionCookie(
  value: string | undefined,
  secret: string,
): Promise<SessionPayload | null> {
  if (!value) return null;
  const [payload, sig] = value.split(".");
  if (!payload || !sig) return null;
  const expected = await hmac(secret, payload);
  if (!timingSafeEqual(expected, sig)) return null;
  try {
    const parsed = JSON.parse(unb64url(payload)) as SessionPayload;
    if (typeof parsed.uid !== "string" || typeof parsed.exp !== "number") return null;
    if (parsed.exp < Date.now()) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Cookie options for setting/clearing the session cookie. */
export function sessionCookieOptions(secure: boolean): CookieOptions {
  return {
    path: "/",
    httpOnly: true,
    sameSite: "Lax",
    secure,
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  };
}

/** Read the session cookie from the request (Hono-parsed). */
export function readSessionCookie(c: Context): string | undefined {
  return getCookie(c, SESSION_COOKIE);
}

const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

/**
 * Sign an OAuth `state` carry-through value (CSRF defense for the GitHub flow).
 *
 * Stateless like the session cookie: `b64url({ s, exp }).hmac`. The callback
 * verifies the signature and expiry before trusting the round-tripped state, so
 * a forged or replayed callback is rejected without any server-side store.
 */
export async function signOAuthState(state: string, secret: string): Promise<string> {
  const payload = b64url(JSON.stringify({ s: state, exp: Date.now() + OAUTH_STATE_TTL_MS }));
  return `${payload}.${await hmac(secret, payload)}`;
}

/** Verify a signed OAuth state token, returning the original state or null. */
export async function verifyOAuthState(
  token: string | undefined,
  secret: string,
): Promise<string | null> {
  if (!token) return null;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  const expected = await hmac(secret, payload);
  if (!timingSafeEqual(expected, sig)) return null;
  try {
    const parsed = JSON.parse(unb64url(payload)) as { s?: unknown; exp?: unknown };
    if (typeof parsed.s !== "string" || typeof parsed.exp !== "number") return null;
    if (parsed.exp < Date.now()) return null;
    return parsed.s;
  } catch {
    return null;
  }
}