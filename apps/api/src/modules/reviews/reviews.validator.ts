import { z } from "@hono/zod-openapi";

/**
 * Second-party review (Phase 3). A review request is "who should look at this
 * change"; a response is an approval or rejection with a reason. The promote
 * gate reads these: a tier-1 agent may only promote a change that some OTHER
 * identity approved — self-review is rejected server-side, so an `approved`
 * row is by construction someone else's judgement.
 */
export const ReviewRequestIdParam = z.object({
  id: z.string().openapi({ param: { name: "id", in: "path" } }),
});

export const ChangeReviewParam = z.object({
  changeId: z.string().openapi({ param: { name: "changeId", in: "path" } }),
});

export const RequestReviewBody = z
  .object({
    requestedFrom: z
      .string()
      .max(100)
      .optional()
      .describe("Reviewer identity to ask specifically; omit to open it to any eligible reviewer"),
  })
  .openapi("RequestReviewInput");

export const RespondReviewBody = z
  .object({
    verdict: z
      .enum(["approved", "rejected"])
      .describe("approved unblocks promote; rejected blocks it"),
    reason: z.string().max(2000).optional().describe("Why — recorded in the ledger"),
  })
  .openapi("RespondReviewInput");

export const ReviewRequestSchema = z
  .object({
    id: z.string(),
    changeId: z.string(),
    repoName: z.string(),
    requestedBy: z.string(),
    requestedFrom: z.string().nullable(),
    status: z.enum(["pending", "approved", "rejected"]),
    respondedBy: z.string().nullable(),
    reason: z.string().nullable(),
    createdAt: z.number(),
    respondedAt: z.number().nullable(),
  })
  .openapi("ReviewRequest");

export const ReviewRequestListSchema = z
  .object({ reviews: z.array(ReviewRequestSchema) })
  .openapi("ReviewRequestList");
