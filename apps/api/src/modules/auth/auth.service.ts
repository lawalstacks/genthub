import type { Context } from "hono";
import { AppError } from "../../lib/errors";
import { timingSafeEqual } from "../../lib/auth";
import type { AppBindings } from "../../lib/openapi";
import { createSessionCookie, readSessionCookie, verifySessionCookie } from "../../lib/session";
import { emailService } from "../email/email.service";
import type { MagicLinkResult, MagicLinkVerified, SessionInfo, SessionUser } from "./auth.types";
import { authRepository } from "./auth.repository";

const CODE_TTL_MS = 15 * 60 * 1000;
const CODE_RATE_LIMIT_MS = 30_000;
const CODE_LENGTH = 6;

function generateCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(CODE_LENGTH));
  return [...bytes].map((b) => String(b % 10)).join("");
}

/**
 * Auth service.
 *
 * Codes are DELIVERED through the Cloudflare Email Sending API via
 * `emailService` (`SEND_EMAIL` binding). When the service reports
 * `unconfigured`, non-production deployments return the code inline
 * (`mode: "dev"`) so the flow stays demonstrable; production returns a clear
 * `email_not_configured` error until a verified sender is onboarded.
 */
export function authService(env: Env) {
  const repo = authRepository(env);
  const mail = emailService(env);
  const configured = !!env.SESSION_SECRET;
  const secureCookies = String(env.ENVIRONMENT) === "production";

  return {
    async session(c: Context<AppBindings>): Promise<SessionInfo> {
      let user: SessionUser | null = null;
      if (configured) {
        const cookie = readSessionCookie(c);
        const payload = cookie
          ? await verifySessionCookie(cookie, env.SESSION_SECRET!)
          : null;
        if (payload) {
          const [row] = await repo.findUserById(payload.uid);
          if (row) {
            user = {
              id: row.id,
              email: row.email,
              handle: row.handle,
              createdAt: row.createdAt,
            };
          }
        }
      }
      return {
        user,
        providers: {
          magicLink: configured,
          github: !!(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET),
        },
      };
    },

    async requestMagicLink(email: string): Promise<MagicLinkResult> {
      if (!configured) {
        throw new AppError(503, "authentication is not configured on this deployment", "auth_not_configured");
      }
      const now = Date.now();
      const [recent] = await repo.recentUnused(email);
      if (recent && now - recent.createdAt < CODE_RATE_LIMIT_MS) {
        throw new AppError(429, "a code was just sent — try again shortly", "rate_limited");
      }

      const code = generateCode();
      await repo.insertLink({
        id: crypto.randomUUID(),
        email,
        code,
        createdAt: now,
        expiresAt: now + CODE_TTL_MS,
        usedAt: null,
      });
      await repo.deleteExpired(now);

      const sent = await mail.sendMagicLink(email, code);

      if (sent.status === "delivered") {
        return { ok: true, mode: "delivered" };
      }
      if (sent.status === "unconfigured" && String(env.ENVIRONMENT) !== "production") {
        return { ok: true, mode: "dev", code };
      }
      if (sent.status === "unconfigured") {
        throw new AppError(503, "email delivery is not configured on this deployment", "email_not_configured");
      }
      throw new AppError(503, "could not deliver the email right now", "delivery_failed");
    },

    async verifyMagicLink(email: string, code: string): Promise<MagicLinkVerified> {
      if (!configured) {
        throw new AppError(503, "authentication is not configured on this deployment", "auth_not_configured");
      }
      const now = Date.now();
      const candidates = await repo.liveCandidates(email, now);
      const match = candidates.find((row) => timingSafeEqual(row.code, code));
      if (!match) {
        throw new AppError(401, "invalid or expired code", "invalid_code");
      }
      await repo.markUsed(match.id, now);

      let [user] = await repo.findUserByEmail(email);
      if (!user) {
        [user] = await repo.createUser({
          id: crypto.randomUUID(),
          email,
          handle: email.split("@")[0] ?? "actor",
          createdAt: now,
        });
      }
      return {
        user: {
          id: user.id,
          email: user.email,
          handle: user.handle,
          createdAt: user.createdAt,
        },
        cookie: await createSessionCookie(user.id, env.SESSION_SECRET!),
        secure: secureCookies,
      };
    },
  };
}