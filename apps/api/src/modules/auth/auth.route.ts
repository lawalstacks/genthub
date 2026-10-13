import { createRoute } from "@hono/zod-openapi";
import { deleteCookie, setCookie } from "hono/cookie";
import { ErrorSchema, createRouter } from "../../lib/openapi";
import { SESSION_COOKIE, sessionCookieOptions } from "../../lib/session";
import { authService } from "./auth.service";
import {
  LogoutResultSchema,
  MagicLinkRequestSchema,
  MagicLinkResultSchema,
  MagicLinkVerifySchema,
  SessionInfoSchema,
  VerifyResultSchema,
} from "./auth.validator";

/**
 * Identity: who am I + the sign-in flows.
 * - GET    /v1/session                     — public: current session + providers
 * - POST   /v1/auth/magic-link/request     — email a one-time 6-digit code
 * - POST   /v1/auth/magic-link/verify      — exchange code for a session cookie
 * - POST   /v1/auth/logout                 — clear the session cookie
 *
 * GitHub OAuth mounts here as well once the OAuth app credentials land.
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
  setCookie(c, SESSION_COOKIE, result.cookie, sessionCookieOptions(result.secure));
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