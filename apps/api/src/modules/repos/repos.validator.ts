import { z } from "@hono/zod-openapi";

/** Artifacts repo name rules: lowercase alphanumeric + dashes. */
export const REPO_NAME_RE = /^[a-z0-9][a-z0-9-]{0,127}$/;

export const RepoName = z
  .string()
  .regex(REPO_NAME_RE, "invalid repo name (lowercase alphanumeric + dashes)")
  .openapi({ example: "checkout-service" });

export const RepoRefSchema = z
  .object({
    name: z.string(),
    remote: z.string().openapi({ example: "https://<account>.artifacts.cloudflare.net/git/genthub/x.git" }),
    defaultBranch: z.string().openapi({ example: "main" }),
  })
  .openapi("RepoRef");

export const MintedRepoSchema = RepoRefSchema.extend({
  token: z.string().describe("Initial write token for the repo"),
}).openapi("MintedRepo");

export const RepoSummarySchema = z
  .object({
    id: z.string().optional(),
    name: z.string(),
    description: z.string().nullable().optional(),
    defaultBranch: z.string().optional(),
    createdAt: z.string().optional(),
    updatedAt: z.string().optional(),
    lastPushAt: z.string().nullable().optional(),
    readOnly: z.boolean().optional(),
    status: z.string().optional(),
    jurisdiction: z.string().optional(),
    remote: z.string().optional(),
  })
  .openapi("RepoSummary");

export const RepoListSchema = z.object({ repos: z.array(RepoSummarySchema) }).openapi("RepoList");

export const RepoNameParam = z.object({
  name: RepoName.openapi({ param: { name: "name", in: "path" } }),
});

export const ListReposQuery = z.object({
  limit: z.coerce.number().int().min(1).max(1000).optional().openapi({ example: 100 }),
});

export const CreateRepoBody = z
  .object({
    name: RepoName,
    description: z.string().optional(),
    readOnly: z.boolean().optional(),
  })
  .openapi("CreateRepoInput");

export const ForkRepoBody = z
  .object({
    name: RepoName.openapi({ example: "checkout-service-agent-1" }),
    description: z.string().optional(),
  })
  .openapi("ForkRepoInput");

export const MintTokenBody = z
  .object({
    scope: z.enum(["read", "write"]).optional().default("read"),
    // Accepted as-is; the service clamps to [60, 86400] (least-surprise UX).
    ttl: z.number().int().positive().optional(),
  })
  .openapi("MintTokenInput");

export const MintedTokenSchema = z
  .object({
    repo: z.string(),
    scope: z.enum(["read", "write"]),
    ttlSeconds: z.number(),
    token: z.string(),
    expiresAt: z.string(),
  })
  .openapi("MintedToken");
