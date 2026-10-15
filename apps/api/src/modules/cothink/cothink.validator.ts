import { z } from "@hono/zod-openapi";

/** One operator ↔ Thinker chat turn (P2 cothink). */
export const CothinkBody = z
  .object({
    message: z.string().min(1).max(4000).openapi({
      example: "Why did lane B stall?",
    }),
    sessionId: z
      .string()
      .max(64)
      .optional()
      .openapi({
        description:
          "Thinker session to continue (durable memory). Defaults to the shared operator session.",
      }),
  })
  .openapi("CothinkInput");

export const CothinkReplySchema = z
  .object({
    reply: z.string().openapi({ description: "The Thinker's plain-language reply." }),
  })
  .openapi("CothinkReply");
