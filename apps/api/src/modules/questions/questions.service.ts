import { AppError } from "../../lib/errors";
import { coordinatorFor } from "../coordinator/coordinator.client";
import { questionsRepository } from "./questions.repository";
import { tasksService } from "../tasks/tasks.service";
import { activityService } from "../activity/activity.service";
import { AnswerInput, QuestionInput } from "./questions.validator";
import type { Actor } from "../../lib/actor";

/**
 * Question flow — ask → block → answer → wake → resume.
 *
 * An agent (or the supervisor) asks a question it cannot answer alone. The
 * lane is parked `blocked` and the question is posted to the repo's feed.
 * The operator answers; the answer is a durable fact that wakes the
 * supervisor to resume the lane. Nothing polls, nothing is periodic.
 */
export function questionsService(env: Env) {
  const repo = questionsRepository(env);
  const tasks = tasksService(env);

  return {
    /** Ask a question and block the lane. Actor: supervisor or agent. */
    async create(input: QuestionInput, actor?: Actor) {
      const now = Date.now();
      const id = crypto.randomUUID();
      const [row] = await repo.insert({
        id,
        repoName: input.repo,
        taskId: input.taskId ?? null,
        changeId: input.changeId ?? null,
        runId: input.runId ?? null,
        agentId: input.agentId ?? null,
        question: input.question,
        options: input.options ? JSON.stringify(input.options) : null,
        status: "open",
        answer: null,
        answeredBy: null,
        answeredAt: null,
        createdAt: now,
      });

      // Park the lane: a task awaiting an answer cannot proceed.
      if (input.taskId) {
        const [task] = await repo.findById(input.taskId);
        if (task && task.status === "in_progress") {
          await tasks.setStatus(input.taskId, "blocked", actor);
        }
      }

      // Record the question fact on the live bus — the lane's block is
      // visible instantly on the console. Task/run/change ride in detail.
      await activityService(env).record({
        repoName: input.repo,
        agentId: input.agentId ?? undefined,
        kind: "task",
        type: "question.asked",
        message: input.question,
        detail: {
          questionId: id,
          taskId: input.taskId ?? null,
          changeId: input.changeId ?? null,
          runId: input.runId ?? null,
          options: input.options ?? null,
        },
        milestone: true,
      });
      return { question: row };
    },

    /** Answer an open question and unblock the lane. Actor: supervisor or admin. */
    async answer(id: string, answer: string, actor?: Actor) {
      const [existing] = await repo.findById(id);
      if (!existing) throw AppError.notFound("question not found");
      if (existing.status !== "open")
        throw AppError.badRequest("question is not open", "not_open");

      const now = Date.now();
      const [row] = await repo.answer(id, {
        answer,
        answeredBy:
          actor?.kind === "agent" ? actor.agent.id : actor?.kind ?? "operator",
        answeredAt: now,
        status: "answered",
      });

      // Unblock the lane: the lane can proceed now that it has an answer.
      if (existing.taskId) {
        const [task] = await repo.findById(existing.taskId);
        if (task && task.status === "blocked") {
          await tasks.setStatus(existing.taskId, "in_progress", actor);
        }
      }

      // Record the answer fact on the live bus — this is what wakes the
      // supervisor to resume the lane (question_answered wake).
      await activityService(env).record({
        repoName: existing.repoName,
        agentId: existing.agentId ?? undefined,
        kind: "task",
        type: "question.answered",
        message: answer,
        detail: {
          questionId: id,
          taskId: existing.taskId ?? null,
          changeId: existing.changeId ?? null,
          runId: existing.runId ?? null,
          answer,
        },
        milestone: true,
      });

      // Deliver the question_answered wake immediately so the supervisor
      // resumes the lane without waiting for the next deadline fire.
      const coordinator = coordinatorFor(env, existing.repoName);
      await coordinator.recordQuestion({
        questionId: id,
        repoName: existing.repoName,
        agentId: existing.agentId ?? undefined,
        detail: { answer, taskId: existing.taskId ?? null, changeId: existing.changeId ?? null },
      });

      return { question: row };
    },

    /** List questions for a repo, optionally filtered by status. */
    listForRepo(repoName: string, status?: string) {
      return repo.listForRepo(repoName, status);
    },
  };
}
