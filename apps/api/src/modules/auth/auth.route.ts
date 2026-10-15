import { createRoute } from "@hono/zod-openapi";
import { deleteCookie, setCookie } from "hono/cookie";
import { AppError } from "../../lib/errors";
import { ErrorSchema, createRouter } from "../../lib/openapi";
import { SESSION_COOKIE, sessionCookieOptions } from "../../lib/session";
import { authService } from "./auth.service";
import {
  GithubCallbackQuerySchema,
  GithubStartResultSchema,
  LogoutResultSchema,
  MagicLinkRequestSchema,
  MagicLinkResultSchema,
  MagicLinkVerifySchema,
  SessionInfoSchema,
  VerifyResultSchema,
} from "./auth.validator";

/**
 * Identity: who am I + the sign-in flows.
 * - GET   /v1/session                       — public: current session + providers
 * - POST  /v1/auth/magic-link/request       — email a one-time 6-digit code
 * - POST  /v1/auth/magic-link/verify        — exchange code for a session cookie
 * - GET   /v1/auth/github/start             — GitHub authorize URL (OAuth join-in)
 * - GET   /v1/auth/github/callback          — GitHub redirects here; sets the cookie
 * - POST  /v1/auth/logout                   — clear the session cookie
 */
export const authRouter = createRouter();

const errorResponses = {
  401: { description: "Unauthorized", content: { "application/json": { schema: ErrorSchema } } },
  503: { description: "Unavailable", content: { "application/json": { schema: ErrorSchema } } },
};

// GET /v1/session — public
const sessionRoute = createRoute({
  method: "get",
  path: "/session",
  tags: ["auth"],
  summary: "Current session and available sign-in providers (public)",
  responses: {
    200: { description: "Session", content: { "application/json": { schema: SessionInfoSchema } } },
  },
});

authRouter.openapi(sessionRoute, async (c) => {
  return c.json(await authService(c.env).session(c), 200);
});

// POST /v1/auth/magic-link/request
const requestRoute = createRoute({
  method: "post",
  path: "/auth/magic-link/request",
  tags: ["auth"],
  summary: "Email a one-time sign-in code for a magic link",
  request: { body: { content: { "application/json": { schema: MagicLinkRequestSchema } } } },
  responses: {
    200: {
      description: "Code issued",
      content: { "application/json": { schema: MagicLinkResultSchema } },
    },
    400: { description: "Bad request", content: { "application/json": { schema: ErrorSchema } } },
    429: {
      description: "Rate limited — request again shortly",
      content: { "application/json": { schema: ErrorSchema } },
    },
    ...errorResponses,
  },
});

authRouter.openapi(requestRoute, async (c) => {
  const { email } = c.req.valid("json");
  return c.json(await authService(c.env).requestMagicLink(email), 200);
});

// POST /v1/auth/magic-link/verify
const verifyRoute = createRoute({
  method: "post",
  path: "/auth/magic-link/verify",
  tags: ["auth"],
  summary: "Exchange a sign-in code for a session cookie",
  request: { body: { content: { "application/json": { schema: MagicLinkVerifySchema } } } },
  responses: {
    200: { description: "Signed in", content: { "application/json": { schema: VerifyResultSchema } } },
    ...errorResponses,
  },
});

authRouter.openapi(verifyRoute, async (c) => {
  const { email, code } = c.req.valid("json");
  const result = await authService(c.env).verifyMagicLink(email, code);
  // A browser silently DROPS a Secure cookie that was set over http, so the
  // Secure flag must mirror the actual connection, not just the environment.
  const secure = result.secure && new URL(c.req.url).protocol === "https:";
  const opts = sessionCookieOptions(secure);
  setCookie(c, SESSION_COOKIE, result.cookie, opts);
  console.warn(
    JSON.stringify({
      dbg: "set-cookie",
      secure: opts.secure,
      sameSite: opts.sameSite,
      uid: result.user.id,
      cookie: result.cookie.slice(0, 24),
    }),
  );
  return c.json({ user: result.user }, 200);
});

// POST /v1/auth/logout
const logoutRoute = createRoute({
  method: "post",
  path: "/auth/logout",
  tags: ["auth"],
  summary: "Clear the session cookie",
  responses: {
    200: { description: "Logged out", content: { "application/json": { schema: LogoutResultSchema } } },
  },
});

authRouter.openapi(logoutRoute, async (c) => {
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
  return c.json({ ok: true }, 200);
});

// GET /v1/auth/github/start — returns the GitHub authorize URL the SPA opens.
const githubStartRoute = createRoute({
  method: "get",
  path: "/auth/github/start",
  tags: ["auth"],
  summary: "Get the GitHub authorize URL to begin OAuth sign-in",
  responses: {
    200: {
      description: "Authorize URL",
      content: { "application/json": { schema: GithubStartResultSchema } },
    },
    ...errorResponses,
  },
});

authRouter.openapi(githubStartRoute, async (c) => {
  return c.json(await authService(c.env).githubStart(), 200);
});

// GET /v1/auth/github/callback — GitHub redirects the browser here. The handler
// exchanges the code, sets the session cookie, and 302s back into the app.
const githubCallbackRoute = createRoute({
  method: "get",
  path: "/auth/github/callback",
  tags: ["auth"],
  summary:
    "GitHub OAuth callback — exchange the code for a session cookie and redirect to the app",
  request: { query: GithubCallbackQuerySchema },
  responses: {
    302: { description: "Redirect into the app with the session cookie set" },
    400: { description: "Bad request", content: { "application/json": { schema: ErrorSchema } } },
    ...errorResponses,
  },
});

authRouter.openapi(githubCallbackRoute, async (c) => {
  const query = c.req.valid("query");
  if (query.error) {
    throw new AppError(401, "GitHub sign-in was cancelled", "github_cancelled");
  }
  const result = await authService(c.env).githubCallback(query);
  const secure = result.secure && new URL(c.req.url).protocol === "https:";
  setCookie(c, SESSION_COOKIE, result.cookie, sessionCookieOptions(secure));
  return c.redirect(result.location, 302);
});