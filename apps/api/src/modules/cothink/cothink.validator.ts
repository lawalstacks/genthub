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
          "Thread to continue (durable memory on the Thinker). Ownership-checked. Omitted → the actor's most recent session, creating one if none exists.",
      }),
  })
  .openapi("CothinkInput");

export const CothinkReplySchema = z
  .object({
    reply: z.string().openapi({ description: "The Thinker's plain-language reply." }),
  })
  .openapi("CothinkReply");

/**
 * One thread in the panel's session list. The transcript is durable on the
 * Thinker (mirrored to its DO storage); this is the index row the panel
 * renders — owned by exactly one actor, ordered by `updatedAt` recency.
 */
export const CothinkSessionSchema = z
  .object({
    id: z.string().openapi({ description: "Thread id — also the Thinker session name." }),
    title: z
      .string()
      .openapi({ description: 'Display title; "" until the first message names the thread.' }),
    createdAt: z.number(),
    updatedAt: z.number(),
  })
  .openapi("CothinkSession");

export const CothinkSessionsSchema = z
  .object({ sessions: z.array(CothinkSessionSchema) })
  .openapi("CothinkSessions");

export const NewSessionBody = z
  .object({
    title: z
      .string()
      .max(80)
      .optional()
      .openapi({ description: "Optional title; otherwise the first message becomes it." }),
  })
  .openapi("CothinkNewSessionInput");
