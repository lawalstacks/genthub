import { z } from "zod";

/** Input for POST /v1/questions — ask a question that blocks a lane. */
export const QuestionInput = z
  .object({
    repo: z.string().min(1).max(128),
    /** The question in plain language. */
    question: z.string().min(1).max(2000),
    /** Suggested answers the operator can pick from (optional). */
    options: z.array(z.string().min(1).max(200)).optional(),
    taskId: z.string().max(64).optional(),
    changeId: z.string().max(64).optional(),
    runId: z.string().max(64).optional(),
    agentId: z.string().max(64).optional(),
  })
  .openapi("QuestionInput");

/** Input for POST /v1/questions/:id/answer — answer an open question. */
export const AnswerInput = z
  .object({
    /** The operator's answer in plain language. */
    answer: z.string().min(1).max(2000),
  })
  .openapi("AnswerInput");

export const QuestionSchema = z.object({
  id: z.string(),
  repoName: z.string(),
  taskId: z.string().nullable(),
  changeId: z.string().nullable(),
  runId: z.string().nullable(),
  agentId: z.string().nullable(),
  question: z.string(),
  options: z.string().nullable(),
  status: z.string(),
  answer: z.string().nullable(),
  answeredBy: z.string().nullable(),
  answeredAt: z.number().nullable(),
  createdAt: z.number(),
});

export const QuestionsListSchema = z.object({
  questions: z.array(QuestionSchema),
});

export const CreatedQuestionSchema = z
  .object({ question: QuestionSchema })
  .openapi("CreatedQuestion");

export type QuestionInput = z.infer<typeof QuestionInput>;
export type AnswerInput = z.infer<typeof AnswerInput>;
export type Question = z.infer<typeof QuestionSchema>;
