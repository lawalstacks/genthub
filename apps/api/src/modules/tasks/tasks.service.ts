import { AppError } from "../../lib/errors";
import type { CreateTaskInput } from "./tasks.types";
import { tasksRepository } from "./tasks.repository";

/** Tasks service — task lifecycle business logic. */
export function tasksService(env: Env) {
  const repo = tasksRepository(env);

  return {
    list() {
      return repo.list();
    },

    async create(input: CreateTaskInput, createdBy?: string) {
      const now = Date.now();
      const id = crypto.randomUUID();
      await repo.insert({
        id,
        goal: input.goal,
        baselineRepo: input.baselineRepo ?? null,
        baselineCommit: input.baselineCommit ?? null,
        status: "pending",
        createdBy: createdBy ?? null,
        createdAt: now,
      });
      return { id, goal: input.goal, status: "pending", createdAt: now };
    },

    async detail(id: string) {
      const [task] = await repo.findById(id);
      if (!task) throw AppError.notFound("task not found");
      const taskChanges = await repo.changesFor(id);
      return { task, changes: taskChanges };
    },
  };
}
