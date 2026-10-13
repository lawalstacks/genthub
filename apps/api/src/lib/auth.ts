import type { Context, Next } from "hono";

/** Constant-time string comparison (P5-style HMAC discipline, applied to admin auth). */
export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  const ab = new TextEncoder().encode(a);
  const bb = new TextEncoder().encode(b);
  for (let i = 0; i < ab.length; i++) diff |= ab[i] ^ bb[i];
  return diff === 0;
}

/**
 * Require a valid bearer token matching ADMIN_TOKEN.
 * Returns 401 on missing/mismatched credentials.
 */
export async function requireAdmin(
  c: Context<{ Bindings: Env }>,
  next: Next,
): Promise<Response | void> {
  const header = c.req.header("authorization") ?? "";
  const [scheme, token] = header.split(" ");
  if (
    scheme !== "Bearer" ||
    !token ||
    !c.env.ADMIN_TOKEN ||
    !timingSafeEqual(token, c.env.ADMIN_TOKEN)
  ) {
    return c.json({ error: "unauthorized" }, 401);
  }
  await next();
}