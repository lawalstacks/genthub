import { createRoute } from "@hono/zod-openapi";
import { z } from "zod";
import { requireActor } from "../../lib/actor";
import { AppError } from "../../lib/errors";
import { ErrorSchema, createRouter } from "../../lib/openapi";
import { questionsService } from "./questions.service";
import {
  AnswerInput,
  CreatedQuestionSchema,
  QuestionInput,
  QuestionsListSchema,
} from "./questions.validator";

/**
 * Questions — the human-in-the-loop channel for the supervisor.
 *
 * An agent (or the supervisor) asks a question it cannot answer alone; the
 * lane is parked `blocked` until the operator answers. The answer is a
 * durable fact that wakes the supervisor to resume the lane.
 *
 * Identity: supervisor (LEDGER_TOKEN) or admin may answer; supervisor or
 * agent may ask. Agents record their own questions under their identity;
 * nobody else can stamp a question on their behalf.
 */
export const questionsRouter = createRouter();

// POST /v1/questions — ask a question and block the lane
const askRoute = createRoute({
  method: "post",
  path: "/",
  tags: ["questions"],
  summary: "Ask a question and block the lane until answered",
  description:
    "An agent or the supervisor posts a question it cannot answer alone. The lane is parked `blocked`; the answer wakes the supervisor to resume.",
  middleware: [requireActor],
  request: { body: { content: { "application/json": { schema: QuestionInput } } } },
  responses: {
    201: {
      description: "Question recorded",
      content: { "application/json": { schema: CreatedQuestionSchema } },
    },
    400: { description: "Bad request", content: { "application/json": { schema: ErrorSchema } } },
    401: { description: "Unauthorized", content: { "application/json": { schema: ErrorSchema } } },
  },
});

questionsRouter.openapi(askRoute, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "supervisor" && actor.kind !== "admin" && actor.kind !== "agent") {
    throw new AppError(403, "only the supervisor, admin, or an agent can ask", "not_authorized");
  }
  const body = c.req.valid("json");
  const { question } = await questionsService(c.env).create(body, actor);
  return c.json({ question }, 201);
});
// GET /v1/questions?repo=&status= — list questions for a repo
const listRoute = createRoute({
  method: "get",
  path: "/",
  tags: ["questions"],
  summary: "List questions for a repo",
  request: { query: z.object({ repo: z.string(), status: z.enum(["open", "answered", "cancelled"]).optional() }) },
  responses: {
    200: { description: "Questions", content: { "application/json": { schema: QuestionsListSchema } } },
    400: { description: "Bad request", content: { "application/json": { schema: ErrorSchema } } },
  },
});

questionsRouter.openapi(listRoute, async (c) => {
  const { repo, status } = c.req.valid("query");
  const questions = await questionsService(c.env).listForRepo(repo, status);
  return c.json({ questions }, 200);
});

// POST /v1/questions/:id/answer — answer an open question
const answerRoute = createRoute({
  method: "post",
  path: "/:id/answer",
  tags: ["questions"],
  summary: "Answer an open question and unblock the lane",
  description:
    "The supervisor or admin answers a question. The lane is unblocked and the supervisor is woken to resume.",
  middleware: [requireActor],
  request: {
    params: z.object({ id: z.string() }),
    body: { content: { "application/json": { schema: AnswerInput } } },
  },
  responses: {
    200: {
      description: "Answer recorded",
      content: { "application/json": { schema: CreatedQuestionSchema } },
    },
    400: { description: "Bad request", content: { "application/json": { schema: ErrorSchema } } },
    401: { description: "Unauthorized", content: { "application/json": { schema: ErrorSchema } } },
    403: { description: "Forbidden — not the supervisor", content: { "application/json": { schema: ErrorSchema } } },
    404: { description: "Question not found", content: { "application/json": { schema: ErrorSchema } } },
  },
});

questionsRouter.openapi(answerRoute, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "supervisor" && actor.kind !== "admin") {
    throw new AppError(403, "only the platform supervisor or admin can answer", "not_supervisor");
  }
  const { id } = c.req.valid("param");
  const body = c.req.valid("json");
  const { question } = await questionsService(c.env).answer(id, body.answer, actor);
  return c.json({ question }, 200);
});