import { createRoute } from "@hono/zod-openapi";
import { requireActor, createdByOf } from "../../lib/actor";
import { ErrorSchema, createRouter } from "../../lib/openapi";
import { changesService } from "./changes.service";
import { RecordActivityBody, RecordedActivitySchema } from "../activity/activity.validator";
import {
  AuthorizeMergeResultSchema,
  ChangeDetailSchema,
  ChangeIdParam,
  ChangeListQuerySchema,
  ChangeListSchema,
  DeclareChangeBody,
  DeclaredChangeSchema,
  LeaseDeniedSchema,
  LeaseTokenSchema,
  OverlapBody,
  OverlapResultSchema,
  PromoteBody,
  PromoteResultSchema,
  PushChangeBody,
  PushResultSchema,
  ReleaseResultSchema,
} from "./changes.validator";

/**
 * Change lifecycle over D1 + the per-repo coordinator.
 * Declaring a change registers it AND attempts an atomic scoped lease; an
 * overlapping agent is denied up front with the current holders.
 */
export const changesRouter = createRouter();

const authResponses = {
  401: { description: "Unauthorized", content: { "application/json": { schema: ErrorSchema } } },
};

// GET /v1/changes — list changes (newest first, optionally filtered). Public.
const listRoute = createRoute({
  method: "get",
  path: "/",
  tags: ["changes"],
  summary: "List changes (newest first, optionally filtered) (public)",
  request: { query: ChangeListQuerySchema },
  responses: {
    200: { description: "Changes", content: { "application/json": { schema: ChangeListSchema } } },
    400: { description: "Bad request", content: { "application/json": { schema: ErrorSchema } } },
  },
});

changesRouter.openapi(listRoute, async (c) => {
  const filters = c.req.valid("query");
  return c.json(await changesService(c.env).list(filters), 200);
});

// POST /v1/changes — declare an intent and attempt to lease it (atomic)
const declareRoute = createRoute({
  method: "post",
  path: "/",
  tags: ["changes"],
  summary: "Declare an intent and attempt to lease it (atomic)",
  description:
    "Open playground: any signed-in user can declare an intent and attempt a scoped lease. The actor is stamped as the creator.",
  middleware: [requireActor],
  request: { body: { content: { "application/json": { schema: DeclareChangeBody } } } },
  responses: {
    201: {
      description: "Lease granted",
      content: { "application/json": { schema: DeclaredChangeSchema } },
    },
    409: {
      description: "Lease denied — overlapping holder present",
      content: { "application/json": { schema: LeaseDeniedSchema } },
    },
    400: { description: "Bad request", content: { "application/json": { schema: ErrorSchema } } },
    403: {
      description: "Forbidden — identity mismatch or outside the agent's lane",
      content: { "application/json": { schema: ErrorSchema } },
    },
    404: { description: "Task not found", content: { "application/json": { schema: ErrorSchema } } },
    ...authResponses,
  },
});

changesRouter.openapi(declareRoute, async (c) => {
  const body = c.req.valid("json");
  const actor = c.get("actor");
  const result = await changesService(c.env).declare(body, c.get("actor"));
  if (!result.leased) {
    return c.json(
      {
        error: "lease_denied",
        change: result.change,
        holders: result.holders,
        reason: result.reason,
        retryAfter: result.retryAfter,
      },
      409,
    );
  }
  return c.json({ change: result.change, lease: result.lease }, 201);
});

// POST /v1/changes/{id}/release — voluntarily give the lease back
const releaseRoute = createRoute({
  method: "post",
  path: "/{id}/release",
  tags: ["changes"],
  summary: "Release a change's lease",
  middleware: [requireActor],
  request: { params: ChangeIdParam },
  responses: {
    200: {
      description: "Released",
      content: { "application/json": { schema: ReleaseResultSchema } },
    },
    404: { description: "Not found", content: { "application/json": { schema: ErrorSchema } } },
    403: { description: "Forbidden — not the owner", content: { "application/json": { schema: ErrorSchema } } },
    ...authResponses,
  },
});

changesRouter.openapi(releaseRoute, async (c) => {
  const { id } = c.req.valid("param");
  const actor = c.get("actor");
  return c.json(await changesService(c.env).release(id, actor), 200);
});

// POST /v1/changes/{id}/token — mint the scoped write token for a leased change
const tokenRoute = createRoute({
  method: "post",
  path: "/{id}/token",
  tags: ["changes"],
  summary: "Mint the scoped Artifacts write token for a leased change",
  description:
    "Coordination enforces access: a write token is issued only while the change holds a live lease, and its TTL is clamped so it never outlives the lease. No lease, no key.",
  middleware: [requireActor],
  request: { params: ChangeIdParam },
  responses: {
    200: {
      description: "Scoped write token",
      content: { "application/json": { schema: LeaseTokenSchema } },
    },
    404: { description: "Not found", content: { "application/json": { schema: ErrorSchema } } },
    403: { description: "Forbidden — not the owner", content: { "application/json": { schema: ErrorSchema } } },
    409: { description: "No active lease", content: { "application/json": { schema: ErrorSchema } } },
    ...authResponses,
  },
});

changesRouter.openapi(tokenRoute, async (c) => {
  const { id } = c.req.valid("param");
  return c.json(await changesService(c.env).mintLeaseToken(id, c.get("actor")), 200);
});

// POST /v1/changes/{id}/push — record a head commit and validate the diff
const pushRoute = createRoute({
  method: "post",
  path: "/{id}/push",
  tags: ["changes"],
  summary: "Record a pushed head commit and validate the diff against the lease",
  description:
    "The verifier half of the invitation model. A lease is a promise about what an agent will touch; push-time validation checks the actual changed paths against the declared scope. Out-of-scope paths mark the change conflicted.",
  middleware: [requireActor],
  request: {
    params: ChangeIdParam,
    body: { content: { "application/json": { schema: PushChangeBody } } },
  },
  responses: {
    200: {
      description: "Push recorded",
      content: { "application/json": { schema: PushResultSchema } },
    },
    404: { description: "Not found", content: { "application/json": { schema: ErrorSchema } } },
    403: { description: "Forbidden — not the owner", content: { "application/json": { schema: ErrorSchema } } },
    ...authResponses,
  },
});

changesRouter.openapi(pushRoute, async (c) => {
  const { id } = c.req.valid("param");
  const body = c.req.valid("json");
  const actor = c.get("actor");
  return c.json(await changesService(c.env).push(id, body, actor), 200);
});

// POST /v1/changes/{id}/authorize-merge — may this change land? Asked BEFORE the merge
const authorizeMergeRoute = createRoute({
  method: "post",
  path: "/{id}/authorize-merge",
  tags: ["changes"],
  summary: "Authorize a merge before it happens (trust + review gate)",
  description:
    "The same policy as promote, evaluated BEFORE any git merge: the target ref is only touched on 200. A tier-0 agent is refused (insufficient_trust) and a tier-1 agent without an approved second-party review is refused (needs_approval) — before a single commit moves. Promote later records the merge this allowed.",
  middleware: [requireActor],
  request: { params: ChangeIdParam },
  responses: {
    200: {
      description: "May land",
      content: { "application/json": { schema: AuthorizeMergeResultSchema } },
    },
    404: { description: "Not found", content: { "application/json": { schema: ErrorSchema } } },
    403: {
      description:
        "Forbidden — not the owner, or the agent's trust tier may not land (insufficient_trust)",
      content: { "application/json": { schema: ErrorSchema } },
    },
    409: {
      description: "Not landable (conflicted | needs_review | not_validated | needs_approval)",
      content: { "application/json": { schema: ErrorSchema } },
    },
    ...authResponses,
  },
});

changesRouter.openapi(authorizeMergeRoute, async (c) => {
  const { id } = c.req.valid("param");
  return c.json(await changesService(c.env).authorizeMerge(id, c.get("actor")), 200);
});

// POST /v1/changes/{id}/promote — reintegrate a validated change (review-gated)
const promoteRoute = createRoute({
  method: "post",
  path: "/{id}/promote",
  tags: ["changes"],
  summary: "Promote a validated change (review-gated reintegration)",
  description:
    "The gate at the end of the loop. Promotion is allowed only when the change's tier-0 review passed (status `validated`). A conflicted change fails closed; an unverifiable one is held for review. The runner performs the git merge with its lease-scoped token and reports the resulting commit, which is recorded here.",
  middleware: [requireActor],
  request: {
    params: ChangeIdParam,
    body: { content: { "application/json": { schema: PromoteBody } } },
  },
  responses: {
    200: {
      description: "Promoted (merged)",
      content: { "application/json": { schema: PromoteResultSchema } },
    },
    404: { description: "Not found", content: { "application/json": { schema: ErrorSchema } } },
    403: {
      description: "Forbidden — not the owner, or the agent's trust tier may not promote",
      content: { "application/json": { schema: ErrorSchema } },
    },
    409: {
      description: "Not promotable (conflicted | needs_review | not_validated)",
      content: { "application/json": { schema: ErrorSchema } },
    },
    ...authResponses,
  },
});

changesRouter.openapi(promoteRoute, async (c) => {
  const { id } = c.req.valid("param");
  const body = c.req.valid("json");
  return c.json(await changesService(c.env).promote(id, body, c.get("actor")), 200);
});

// POST /v1/changes/check-overlap — pure predicate exposed for tooling/agents
const overlapRoute = createRoute({
  method: "post",
  path: "/check-overlap",
  tags: ["changes"],
  summary: "Check whether two scopes overlap (pure predicate)",
  middleware: [requireActor],
  request: { body: { content: { "application/json": { schema: OverlapBody } } } },
  responses: {
    200: {
      description: "Overlap result",
      content: { "application/json": { schema: OverlapResultSchema } },
    },
    ...authResponses,
  },
});

changesRouter.openapi(overlapRoute, async (c) => {
  const { a, b } = c.req.valid("json");
  return c.json({ overlap: changesService(c.env).checkOverlap(a, b) }, 200);
});

// GET /v1/changes/{id} — change + scope (public)
const detailRoute = createRoute({
  method: "get",
  path: "/{id}",
  tags: ["changes"],
  summary: "Get a change and its scope (public)",
  request: { params: ChangeIdParam },
  responses: {
    200: {
      description: "Change",
      content: { "application/json": { schema: ChangeDetailSchema } },
    },
    404: { description: "Not found", content: { "application/json": { schema: ErrorSchema } } },
  },
});

changesRouter.openapi(detailRoute, async (c) => {
  const { id } = c.req.valid("param");
  return c.json(await changesService(c.env).detail(id), 200);
});

// POST /v1/changes/{id}/activity — record a work-activity step for a change
const activityRoute = createRoute({
  method: "post",
  path: "/{id}/activity",
  tags: ["changes"],
  summary: "Record a work-activity step for a change",
  description:
    "Appends a step to the change's work-activity log in D1. Coarse milestones also ping the repo's live WebSocket bus so the dashboard updates instantly. Only the change's owner (or an admin) may record activity.",
  middleware: [requireActor],
  request: {
    params: ChangeIdParam,
    body: { content: { "application/json": { schema: RecordActivityBody } } },
  },
  responses: {
    201: {
      description: "Recorded",
      content: { "application/json": { schema: RecordedActivitySchema } },
    },
    400: { description: "Bad request", content: { "application/json": { schema: ErrorSchema } } },
    403: { description: "Forbidden — not the owner", content: { "application/json": { schema: ErrorSchema } } },
    404: { description: "Not found", content: { "application/json": { schema: ErrorSchema } } },
    ...authResponses,
  },
});

changesRouter.openapi(activityRoute, async (c) => {
  const { id } = c.req.valid("param");
  const body = c.req.valid("json");
  const activity = await changesService(c.env).recordActivity(id, body, c.get("actor"));
  return c.json({ activity }, 201);
});
