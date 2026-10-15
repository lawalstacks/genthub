import { z } from "@hono/zod-openapi";

export const RegionScopeSchema = z
  .object({
    file: z.string(),
    start: z.number().optional(),
    end: z.number().optional(),
  })
  .openapi("RegionScope");

export const ScopeSchema = z
  .object({
    paths: z.array(z.string()).optional(),
    symbols: z.array(z.string()).optional(),
    regions: z.array(RegionScopeSchema).optional(),
    mode: z.enum(["exclusive", "shared"]),
  })
  .openapi("Scope");

export const DeclareChangeBody = z
  .object({
    taskId: z.string(),
    agentId: z.string(),
    repoName: z.string(),
    branch: z.string().optional(),
    intent: z.string().min(1),
    scope: ScopeSchema,
    ttlMs: z.number().int().optional(),
    forkRepo: z
      .string()
      .optional()
      .openapi({
        description:
          "The run's fork to work in (fork-per-run). Must match a run dispatch created for this task; omitted = shared repo.",
        example: "run-3f2a9c1b8d4e5f6a7b8c9d0e1f2a3b4c",
      }),
  })
  .openapi("DeclareChangeInput");

export const ChangeIdParam = z.object({
  id: z.string().openapi({ param: { name: "id", in: "path" } }),
});

export const ChangeSchema = z
  .object({
    id: z.string(),
    taskId: z.string(),
    agentId: z.string(),
    repoName: z.string(),
    branch: z.string(),
    intent: z.string(),
    scope: ScopeSchema,
    status: z.string(),
    headCommit: z.string().nullable().optional(),
    mergedCommit: z.string().nullable().optional(),
    mergedAt: z.number().nullable().optional(),
    forkRepo: z.string().nullable().optional(),
    createdAt: z.number(),
  })
  .openapi("Change");

export const LeaseSchema = z
  .object({
    id: z.string(),
    changeId: z.string(),
    agentId: z.string(),
    repoName: z.string(),
    scope: ScopeSchema,
    grantedAt: z.number(),
    expiresAt: z.number(),
  })
  .openapi("Lease");

const ChangeSummary = z.object({
  id: z.string(),
  status: z.string(),
  scope: ScopeSchema,
});

export const DeclaredChangeSchema = z
  .object({ change: ChangeSummary, lease: LeaseSchema })
  .openapi("DeclaredChange");

export const PushChangeBody = z
  .object({
    headCommit: z.string().min(1),
    changedPaths: z.array(z.string()).optional(),
  })
  .openapi("PushChangeInput");

export const PushValidationSchema = z
  .object({
    verified: z.boolean(),
    source: z.enum(["declared", "artifacts"]),
    changedPaths: z.array(z.string()),
    inScope: z.array(z.string()),
    outOfScope: z.array(z.string()),
  })
  .openapi("PushValidation");

export const ReviewSignalsSchema = z
  .object({
    tier: z.number(),
    kind: z.string(),
    verdict: z.string(),
    changedFiles: z.number(),
    inScope: z.number(),
    outOfScope: z.array(z.string()),
    verifiable: z.boolean(),
  })
  .openapi("ReviewSignals");

export const ReviewSchema = z
  .object({
    id: z.string(),
    changeId: z.string(),
    tier: z.number(),
    verdict: z.string(),
    signals: ReviewSignalsSchema,
    createdAt: z.number(),
  })
  .openapi("Review");

export const PushResultSchema = z
  .object({
    change: z.object({
      id: z.string(),
      status: z.string(),
      headCommit: z.string().nullable(),
      scope: ScopeSchema,
    }),
    validation: PushValidationSchema,
    review: ReviewSchema,
  })
  .openapi("PushResult");

export const LeaseTokenSchema = z
  .object({
    changeId: z.string(),
    repo: z.string(),
    scope: z.literal("write"),
    ttlSeconds: z.number(),
    token: z.string(),
    expiresAt: z.string(),
    leaseExpiresAt: z.number(),
  })
  .openapi("LeaseToken");

export const LeaseDeniedSchema = z
  .object({
    error: z.string(),
    change: ChangeSummary,
    holders: z.array(z.string()).optional(),
    reason: z.string().optional(),
    retryAfter: z.number().optional(),
  })
  .openapi("LeaseDenied");

export const ChangeDetailSchema = z
  .object({ change: ChangeSchema, reviews: z.array(ReviewSchema) })
  .openapi("ChangeDetail");

export const ChangeListQuerySchema = z.object({
  repo: z.string().optional().openapi({ param: { name: "repo", in: "query" } }),
  status: z.string().optional().openapi({ param: { name: "status", in: "query" } }),
  limit: z.coerce.number().int().min(1).max(200).optional().openapi({
    param: { name: "limit", in: "query" },
    example: 50,
  }),
});

export const ChangeListSchema = z
  .object({ changes: z.array(ChangeSchema) })
  .openapi("ChangeList");

export const ReleaseResultSchema = z
  .object({ changeId: z.string(), released: z.boolean() })
  .openapi("ReleaseResult");

export const PromoteBody = z
  .object({
    mergeCommit: z.string().optional(),
    ref: z.string().optional(),
  })
  .openapi("PromoteChangeInput");

export const PromoteResultSchema = z
  .object({
    change: z.object({
      id: z.string(),
      status: z.string(),
      ref: z.string(),
      mergeCommit: z.string().nullable(),
    }),
    mergeCommit: z.string().nullable(),
  })
  .openapi("PromoteResult");

export const AuthorizeMergeResultSchema = z
  .object({
    id: z.string(),
    status: z.string(),
    allowed: z.boolean(),
    ref: z.string(),
  })
  .openapi("AuthorizeMergeResult");

export const OverlapBody = z.object({ a: ScopeSchema, b: ScopeSchema }).openapi("OverlapInput");

export const OverlapResultSchema = z.object({ overlap: z.boolean() }).openapi("OverlapResult");
