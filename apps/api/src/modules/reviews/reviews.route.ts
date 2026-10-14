import { createRoute } from "@hono/zod-openapi";
import { requireActor } from "../../lib/actor";
import { ErrorSchema, createRouter } from "../../lib/openapi";
import { reviewsService } from "./reviews.service";
import {
  ChangeReviewParam,
  RequestReviewBody,
  RespondReviewBody,
  ReviewRequestListSchema,
  ReviewRequestIdParam,
  ReviewRequestSchema,
} from "./reviews.validator";

/**
 * Second-party review routes (Phase 3).
 * POST /v1/reviews/{changeId}/request  — ask for a review of a change
 * POST /v1/reviews/{id}/respond        — approve / reject (never self-review)
 * GET  /v1/reviews/change/{changeId}   — a change's review trail (public)
 */
export const reviewsRouter = createRouter();

const authResponses = {
  401: { description: "Unauthorized", content: { "application/json": { schema: ErrorSchema } } },
};

const requestRoute = createRoute({
  method: "post",
  path: "/{changeId}/request",
  tags: ["reviews"],
  summary: "Request a second-party review of a change",
  description:
    "Opens a review request. `requestedFrom` assigns a specific reviewer identity; omitted = open to any eligible reviewer. The change's author can never respond to their own change.",
  middleware: [requireActor],
  request: {
    params: ChangeReviewParam,
    body: { content: { "application/json": { schema: RequestReviewBody } } },
  },
  responses: {
    201: {
      description: "Review requested",
      content: { "application/json": { schema: ReviewRequestSchema } },
    },
    404: { description: "Not found", content: { "application/json": { schema: ErrorSchema } } },
    ...authResponses,
  },
});

reviewsRouter.openapi(requestRoute, async (c) => {
  const { changeId } = c.req.valid("param");
  const { requestedFrom } = c.req.valid("json");
  const result = await reviewsService(c.env).request(changeId, requestedFrom, c.get("actor"));
  return c.json(ReviewRequestSchema.parse(result.review), 201);
});

const respondRoute = createRoute({
  method: "post",
  path: "/{id}/respond",
  tags: ["reviews"],
  summary: "Approve or reject a review request",
  description:
    "Records the verdict. Self-review (the change's author responding) is rejected with 403; a directed request may only be answered by its addressee (admins excepted). An approval unblocks the tier-1 promote gate; a rejection blocks it.",
  middleware: [requireActor],
  request: {
    params: ReviewRequestIdParam,
    body: { content: { "application/json": { schema: RespondReviewBody } } },
  },
  responses: {
    200: {
      description: "Recorded",
      content: { "application/json": { schema: ReviewRequestSchema } },
    },
    409: { description: "Already responded", content: { "application/json": { schema: ErrorSchema } } },
    403: { description: "Forbidden — self-review or wrong reviewer", content: { "application/json": { schema: ErrorSchema } } },
    404: { description: "Not found", content: { "application/json": { schema: ErrorSchema } } },
    ...authResponses,
  },
});

reviewsRouter.openapi(respondRoute, async (c) => {
  const { id } = c.req.valid("param");
  const { verdict, reason } = c.req.valid("json");
  const result = await reviewsService(c.env).respond(id, verdict, reason, c.get("actor"));
  return c.json(ReviewRequestSchema.parse(result.review), 200);
});

const listRoute = createRoute({
  method: "get",
  path: "/change/{changeId}",
  tags: ["reviews"],
  summary: "List a change's review requests (public)",
  request: { params: ChangeReviewParam },
  responses: {
    200: {
      description: "Review requests",
      content: { "application/json": { schema: ReviewRequestListSchema } },
    },
    404: { description: "Not found", content: { "application/json": { schema: ErrorSchema } } },
  },
});

reviewsRouter.openapi(listRoute, async (c) => {
  const { changeId } = c.req.valid("param");
  const result = await reviewsService(c.env).list(changeId);
  return c.json(
    ReviewRequestListSchema.parse({ reviews: result.reviews }),
    200,
  );
});
