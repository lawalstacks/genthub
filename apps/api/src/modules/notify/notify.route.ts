import { createRoute } from "@hono/zod-openapi";
import { requireActor } from "../../lib/actor";
import { AppError } from "../../lib/errors";
import { ErrorSchema, createRouter } from "../../lib/openapi";
import { activityService } from "../activity/activity.service";
import { NotifyBody, NotifiedSchema } from "./notify.validator";

/**
 * The supervisor's voice — P2.
 *
 * The Thinker (platform supervisor) posts verdicts/notes/warnings into the
 * durable ledger. Agents already read this stream via genthub_list_activity;
 * the dashboard's Cothink panel renders it live. Advisory by design —
 * enforcement stays mechanical (leases, push validation, merge gating).
 *
 * Identity: bearer LEDGER_TOKEN resolves the `supervisor` actor; the admin
 * break-glass may post too. Agents use POST /v1/activity for their own
 * milestones — nobody can stamp a supervisor verdict on their own behalf.
 */
export const notifyRouter = createRouter();

const notifyRoute = createRoute({
  method: "post",
  path: "/",
  tags: ["notify"],
  summary: "Post a supervisor verdict/note/warning into the ledger",
  description:
    "Supervisor (LEDGER_TOKEN) or admin only. Lands as a durable activity event (kind: supervisor, type: supervisor.*) and pings the repo's live bus, so the console shows it instantly.",
  middleware: [requireActor],
  request: { body: { content: { "application/json": { schema: NotifyBody } } } },
  responses: {
    201: { description: "Recorded", content: { "application/json": { schema: NotifiedSchema } } },
    400: { description: "Bad request", content: { "application/json": { schema: ErrorSchema } } },
    401: { description: "Unauthorized", content: { "application/json": { schema: ErrorSchema } } },
    403: {
      description: "Forbidden — not the supervisor",
      content: { "application/json": { schema: ErrorSchema } },
    },
  },
});

notifyRouter.openapi(notifyRoute, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "supervisor" && actor.kind !== "admin") {
    throw new AppError(403, "only the platform supervisor can post verdicts", "not_supervisor");
  }
  const body = c.req.valid("json");
  const event = await activityService(c.env).record({
    repoName: body.repo,
    changeId: body.changeId ?? null,
    agentId: body.agentId ?? null,
    kind: "supervisor",
    type: `supervisor.${body.kind}`,
    message: body.message,
    detail: { taskId: body.taskId ?? null, runId: body.runId ?? null },
  });
  return c.json({ notify: event }, 201);
});
