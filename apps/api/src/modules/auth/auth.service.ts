import type { Context } from "hono";
import { AppError } from "../../lib/errors";
import { timingSafeEqual } from "../../lib/auth";
import type { AppBindings } from "../../lib/openapi";
import {
  createSessionCookie,
  readSessionCookie,
  signOAuthState,
  verifyOAuthState,
  verifySessionCookie,
} from "../../lib/session";
import { emailService } from "../email/email.service";
import type {
  GithubCallbackResult,
  GithubStartResult,
  MagicLinkResult,
  MagicLinkVerified,
  SessionInfo,
  SessionUser,
} from "./auth.types";
import { authRepository } from "./auth.repository";

const CODE_TTL_MS = 15 * 60 * 1000;
const CODE_RATE_LIMIT_MS = 30_000;
const CODE_LENGTH = 6;

function generateCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(CODE_LENGTH));
  return [...bytes].map((b) => String(b % 10)).join("");
}

/** Where GitHub OAuth sends the browser back. Overridable per deployment. */
function githubRedirectUri(env: Env): string {
  return (
    env.GITHUB_REDIRECT_URI ??
    "https://genthub.lawalqozim.workers.dev/v1/auth/github/callback"
  );
}

/** Only allow app-relative destinations for the post-sign-in redirect (no open redirects). */
function safeNext(next: string | undefined): string {
  if (next && next.startsWith("/") && !next.startsWith("//") && !next.includes("\\")) {
    return next;
  }
  return "/playground";
}

interface GithubProfile {
  email: string;
  login: string;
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

    /** Build the GitHub authorize URL. The browser navigates here; GitHub
     *  carries the signed `state` back to the callback unchanged. */
    async githubStart(): Promise<GithubStartResult> {
      if (!configured) {
        throw new AppError(503, "authentication is not configured on this deployment", "auth_not_configured");
      }
      if (!env.GITHUB_CLIENT_ID) {
        throw new AppError(503, "GitHub OAuth is not configured on this deployment", "github_not_configured");
      }
      const state = crypto.randomUUID();
      const signed = await signOAuthState(state, env.SESSION_SECRET!);
      const params = new URLSearchParams({
        client_id: env.GITHUB_CLIENT_ID,
        redirect_uri: githubRedirectUri(env),
        scope: "read:user user:email",
        state: signed,
      });
      return { url: `https://github.com/login/oauth/authorize?${params.toString()}`, state: signed };
    },

    /** Exchange the GitHub callback code for a session. Verifies the state
     *  carry-through, then links the GitHub identity to an existing user row by
     *  email or creates one. */
    async githubCallback(input: {
      code?: string;
      state?: string;
      next?: string;
    }): Promise<GithubCallbackResult> {
      if (!configured) {
        throw new AppError(503, "authentication is not configured on this deployment", "auth_not_configured");
      }
      if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) {
        throw new AppError(503, "GitHub OAuth is not configured on this deployment", "github_not_configured");
      }
      const verified = await verifyOAuthState(input.state, env.SESSION_SECRET!);
      if (!verified) {
        throw new AppError(400, "invalid or expired OAuth state", "invalid_state");
      }
      if (!input.code) {
        throw new AppError(400, "missing GitHub authorization code", "missing_code");
      }

      const accessToken = await exchangeGithubCode(
        input.code,
        env.GITHUB_CLIENT_ID,
        env.GITHUB_CLIENT_SECRET,
        githubRedirectUri(env),
      );
      const profile = await fetchGithubProfile(accessToken);

      const now = Date.now();
      let [user] = await repo.findUserByEmail(profile.email);
      if (!user) {
        [user] = await repo.createUser({
          id: crypto.randomUUID(),
          email: profile.email,
          handle: profile.login,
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
        location: safeNext(input.next),
      };
    },
  };

  /** Swap the one-time authorization code for an access token. */
  async function exchangeGithubCode(
    code: string,
    clientId: string,
    clientSecret: string,
    redirectUri: string,
  ): Promise<string> {
    let parsed: unknown;
    try {
      const res = await fetch("https://github.com/login/oauth/access_token", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          "user-agent": "genthub-signin",
        },
        body: JSON.stringify({
          client_id: clientId,
          client_secret: clientSecret,
          code,
          redirect_uri: redirectUri,
        }),
      });
      parsed = await res.json();
    } catch {
      throw new AppError(502, "could not reach GitHub", "github_unreachable");
    }
    const token = (parsed as { access_token?: unknown }).access_token;
    if (typeof token !== "string") {
      throw new AppError(502, "GitHub rejected the authorization code", "github_failed");
    }
    return token;
  }

  /** Fetch the GitHub profile. Uses the verified primary email when available. */
  async function fetchGithubProfile(accessToken: string): Promise<GithubProfile> {
    const headers = {
      authorization: `Bearer ${accessToken}`,
      accept: "application/vnd.github+json",
      "user-agent": "genthub-signin",
    };
    try {
      const [userRes, emailsRes] = await Promise.all([
        fetch("https://api.github.com/user", { headers }),
        fetch("https://api.github.com/user/emails", { headers }),
      ]);
      const user = (await userRes.json()) as { login?: unknown; email?: unknown };
      const emails = (await emailsRes.json()) as Array<{
        email?: unknown;
        primary?: unknown;
        verified?: unknown;
      } | undefined>;
      if (typeof user.login !== "string") {
        throw new AppError(502, "could not fetch GitHub profile", "github_failed");
      }
      const list = Array.isArray(emails) ? emails : [];
      const chosen =
        list.find((e) => e?.primary === true && e?.verified === true) ??
        list.find((e) => e?.primary === true) ??
        list[0];
      const email =
        typeof chosen?.email === "string"
          ? chosen.email
          : typeof user.email === "string"
            ? user.email
            : `${user.login}@users.noreply.github.com`;
      return { email, login: user.login };
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError(502, "could not reach GitHub", "github_unreachable");
    }
  }
}