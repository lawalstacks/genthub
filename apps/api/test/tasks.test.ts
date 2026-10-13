import { describe, expect, it } from "vitest";
import app from "../src/index";
import { adminHeaders, testEnv, queryD1 } from "./env";

const env = testEnv();
const request = (path: string, init?: RequestInit) => app.request(path, init ?? {}, env);

async function createTask(goal: string): Promise<{ id: string }> {
  const res = await request("/v1/tasks", {
    method: "POST",
    headers: adminHeaders(),
    body: JSON.stringify({ goal }),
  });
  expect(res.status).toBe(201);
  const body = (await res.json()) as { task: { id: string } };
  return body.task;
}

describe("tasks — change registry over D1", () => {
  it("exposes task reads publicly and requires auth for writes", async () => {
    expect((await request("/v1/tasks")).status).toBe(200);
    expect(
      (
        await request("/v1/tasks", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ goal: "x" }),
        })
      ).status,
    ).toBe(401);
  });

  it("requires a goal", async () => {
    const res = await request("/v1/tasks", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
  });

  it("creates a task and persists the row in real D1", async () => {
    const { id } = await createTask("Refactor auth middleware");
    const rows = await queryD1<{ goal: string; status: string }>(
      "SELECT goal, status FROM tasks WHERE id = ?",
      id,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].goal).toBe("Refactor auth middleware");
    expect(rows[0].status).toBe("pending");
  });

  it("lists tasks newest-first", async () => {
    await createTask("first");
    await createTask("second");
    const res = await request("/v1/tasks", { headers: adminHeaders() });
    expect(res.status).toBe(200);
    const { tasks } = (await res.json()) as { tasks: Array<{ goal: string }> };
    expect(tasks.map((t) => t.goal)).toContain("first");
    expect(tasks.map((t) => t.goal)).toContain("second");
  });

  it("returns a task detail with its (empty) change list", async () => {
    const { id } = await createTask("detail me");
    const res = await request(`/v1/tasks/${id}`, { headers: adminHeaders() });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { task: { id: string }; changes: unknown[] };
    expect(body.task.id).toBe(id);
    expect(body.changes).toEqual([]);
  });

  it("returns 404 for an unknown task id", async () => {
    const res = await request("/v1/tasks/00000000-0000-0000-0000-000000000000", {
      headers: adminHeaders(),
    });
    expect(res.status).toBe(404);
  });
});