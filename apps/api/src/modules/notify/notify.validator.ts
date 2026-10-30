import { z } from "@hono/zod-openapi";
import { ActivitySchema } from "../activity/activity.validator";

/** Input for POST /v1/notify — the platform supervisor's voice (P2). */
export const NotifyBody = z
  .object({
    repo: z.string().min(1).max(128).openapi({ description: "Repo the verdict is about." }),
    kind: z
      .enum(["note", "verdict", "warning", "wake"])
      .optional()
      .default("note")
      .openapi({
        description:
          "note = FYI, verdict = a decision, warning = trouble ahead, wake = an autonomous wake turn's own line (why it woke, what it did).",
        example: "verdict",
      }),
    message: z
      .string()
      .min(1)
      .max(2000)
      .openapi({
        description: "Plain language: what you saw, what you conclude, what a lane should do.",
        example: "Lane B stalled on the same test for 20 minutes — narrow its scope or reassign.",
      }),
    taskId: z.string().max(64).optional(),
    runId: z.string().max(64).optional(),
    changeId: z.string().max(64).optional(),
    agentId: z.string().max(64).optional(),
  })
  .openapi("NotifyInput");

export const NotifiedSchema = z.object({ notify: ActivitySchema }).openapi("Notified");
