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

/** One living-context row (coordinator DO memory — SPEC §18.1). Never D1. */
export const ContextRowSchema = z
  .object({
    key: z.string(),
    value: z.string(),
    updatedBy: z.string(),
    updatedAt: z.number(),
  })
  .openapi("ContextRow");

/** Another lane in the repo — a ledger fact (goal/scope/status). */
export const SiblingSchema = z
  .object({
    kind: z.enum(["change", "run"]),
    id: z.string(),
    agent: z.string(),
    goal: z.string(),
    status: z.string(),
    scope: z.array(z.string()).optional(),
  })
  .openapi("Sibling");

export const RepoContextSchema = z
  .object({
    repo: z.string(),
    /** Content-addressed snapshot id — matches runs.context_version. */
    version: z.string(),
    /** The rendered block injected into runs at dispatch. */
    context: z.string(),
    /** Raw living-context rows (origin/plan/lessons) as stored in the DO. */
    rows: z.array(ContextRowSchema),
    siblings: z.array(SiblingSchema),
  })
  .openapi("RepoContext");

export const RepoDeletedSchema = z
  .object({
    repo: z.string(),
    deleted: z.boolean(),
  })
  .openapi("RepoDeleted");

export const RepoInfoSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    defaultBranch: z.string(),
    createdAt: z.string(),
    updatedAt: z.string(),
    lastPushAt: z.string().nullable(),
    source: z.string().nullable(),
    readOnly: z.boolean(),
    remote: z.string(),
  })
  .openapi("RepoInfo");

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

export const ImportRepoBody = z
  .object({
    url: z
      .string()
      .min(1)
      .openapi({ example: "https://github.com/owner/repo.git" })
      .describe("Public HTTPS git remote to import"),
    name: RepoName.openapi({ example: "repo" }),
    branch: z.string().optional().openapi({ example: "main" }),
    depth: z.number().int().positive().max(100).optional(),
    description: z.string().optional(),
  })
  .openapi("ImportRepoInput");

export const ForkRepoBody = z
  .object({
    name: RepoName.openapi({ example: "checkout-service-agent-1" }),
    description: z.string().optional(),
  })
  .openapi("ForkRepoInput");

export const SeedRepoBody = z
  .object({
    targetRef: z
      .string()
      .regex(/^[A-Za-z0-9.][A-Za-z0-9._/-]*$/, "invalid ref")
      .optional()
      .default("main")
      .describe("Branch to create the first commit on"),
    files: z
      .record(z.string(), z.string())
      .optional()
      .describe("Initial file contents; a README is created when omitted"),
  })
  .openapi("SeedRepoInput");

export const RepoSeededSchema = z
  .object({
    repo: z.string(),
    ref: z.string(),
    seeded: z.boolean().describe("False when the ref already existed — nothing was changed"),
    commit: z.string().optional().describe("The root commit, when one was created"),
  })
  .openapi("RepoSeeded");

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

// ── Content read surface (tree / blob / history) ──────────────────────────

export const TreeEntrySchema = z
  .object({
    name: z.string(),
    path: z.string().describe("Repo-relative path, for direct navigation"),
    type: z.enum(["tree", "blob", "symlink", "gitlink", "exec"]),
    mode: z.string(),
    hash: z.string(),
  })
  .openapi("TreeEntry");

export const RepoCommitRefSchema = z
  .object({
    hash: z.string(),
    message: z.string(),
    committedAt: z.number(),
  })
  .openapi("RepoCommitRef");

export const RepoTreeSchema = z
  .object({
    repo: z.string(),
    ref: z.string(),
    resolvedCommit: z.string(),
    path: z.string(),
    commit: RepoCommitRefSchema,
    entries: z.array(TreeEntrySchema),
  })
  .openapi("RepoTree");

export const RepoBlobSchema = z
  .object({
    repo: z.string(),
    ref: z.string(),
    path: z.string(),
    size: z.number(),
    mime: z.string(),
    binary: z.boolean(),
    truncated: z.boolean(),
    content: z.string().nullable(),
  })
  .openapi("RepoBlob");

export const RepoCommitSchema = z
  .object({
    hash: z.string(),
    treeHash: z.string(),
    message: z.string(),
    author: z.object({ name: z.string(), email: z.string() }),
    committedAt: z.number(),
    parents: z.array(z.string()),
  })
  .openapi("RepoCommit");

export const RepoHistorySchema = z
  .object({
    repo: z.string(),
    ref: z.string(),
    commits: z.array(RepoCommitSchema),
  })
  .openapi("RepoHistory");

// ── Commit detail (file-level diff) ────────────────────────────────────────

export const CommitParam = z.object({
  name: RepoName.openapi({ param: { name: "name", in: "path" } }),
  hash: z
    .string()
    .min(1)
    .openapi({ param: { name: "hash", in: "path" }, example: "a1b2c3d4" }),
});

export const RepoChangeStatusSchema = z.enum(["added", "removed", "modified"]);

export const RepoChangeSchema = z
  .object({
    path: z.string(),
    status: RepoChangeStatusSchema,
  })
  .openapi("RepoChange");

export const RepoCommitDetailSchema = z
  .object({
    repo: z.string(),
    commit: RepoCommitSchema,
    parent: z
      .string()
      .nullable()
      .describe("First parent commit hash, or null for a root commit"),
    changes: z.array(RepoChangeSchema),
  })
  .openapi("RepoCommitDetail");

export const TreeQuery = z.object({
  ref: z.string().optional().openapi({ param: { name: "ref", in: "query" }, example: "main" }),
  path: z.string().optional().openapi({ param: { name: "path", in: "query" } }),
});

export const BlobQuery = z.object({
  ref: z.string().optional().openapi({ param: { name: "ref", in: "query" }, example: "main" }),
  path: z.string().min(1).openapi({ param: { name: "path", in: "query" }, example: "README.md" }),
});

export const HistoryQuery = z.object({
  ref: z.string().optional().openapi({ param: { name: "ref", in: "query" }, example: "main" }),
  limit: z.coerce.number().int().min(1).max(100).optional().openapi({ example: 50 }),
  offset: z.coerce.number().int().min(0).optional().openapi({ example: 0 }),
});

// ── Repo-wide file finder ──────────────────────────────────────────────────

export const RepoEntrySchema = z
  .object({
    path: z.string().describe("Repo-relative path"),
    type: z.enum(["tree", "blob", "symlink", "gitlink", "exec"]),
  })
  .openapi("RepoEntry");

export const RepoEntriesSchema = z
  .object({
    repo: z.string(),
    ref: z.string(),
    resolvedCommit: z.string(),
    truncated: z.boolean().describe("True when the repo exceeded the server walk limit"),
    entries: z.array(RepoEntrySchema),
  })
  .openapi("RepoEntries");

export const EntriesQuery = z.object({
  ref: z.string().optional().openapi({ param: { name: "ref", in: "query" }, example: "main" }),
});

// ── Branches (Git ref advertisement) ───────────────────────────────────────

export const RepoBranchSchema = z
  .object({
    name: z.string().openapi({ example: "main" }),
    hash: z.string().describe("Commit the branch currently points at"),
  })
  .openapi("RepoBranch");

export const RepoBranchesSchema = z
  .object({
    repo: z.string(),
    defaultBranch: z.string(),
    head: z.string().nullable().describe("Commit HEAD resolves to"),
    branches: z.array(RepoBranchSchema),
  })
  .openapi("RepoBranches");
