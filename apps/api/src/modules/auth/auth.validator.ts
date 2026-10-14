import { z } from "@hono/zod-openapi";

export const MagicLinkRequestSchema = z
  .object({ email: z.string().email() })
  .openapi("MagicLinkRequest");

export const MagicLinkVerifySchema = z
  .object({
    email: z.string().email(),
    code: z.string().regex(/^\d{6}$/, "code must be 6 digits"),
  })
  .openapi("MagicLinkVerify");

export const UserPublicSchema = z
  .object({
    id: z.string(),
    email: z.string(),
    handle: z.string(),
    createdAt: z.number(),
  })
  .openapi("SessionUser");

export const SessionInfoSchema = z
  .object({
    user: UserPublicSchema.nullable(),
    providers: z.object({
      magicLink: z.boolean(),
      github: z.boolean(),
    }),
  })
  .openapi("SessionInfo");

export const MagicLinkResultSchema = z
  .object({
    ok: z.boolean(),
    mode: z.enum(["dev", "delivered"]),
    code: z.string().optional(),
  })
  .openapi("MagicLinkResult");

export const VerifyResultSchema = z.object({ user: UserPublicSchema }).openapi("VerifyResult");

export const LogoutResultSchema = z.object({ ok: z.boolean() }).openapi("LogoutResult");

export const GithubStartResultSchema = z
  .object({
    url: z.string().url(),
    state: z.string(),
  })
  .openapi("GithubStartResult");

export const GithubCallbackQuerySchema = z
  .object({
    code: z.string().optional(),
    state: z.string().optional(),
    next: z.string().optional(),
    error: z.string().optional(),
  })
  .openapi("GithubCallbackQuery");