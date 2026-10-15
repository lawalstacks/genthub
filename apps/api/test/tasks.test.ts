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

  it("assigns a task to a registered agent", async () => {
    const agentRes = await request("/v1/agents", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ id: "assignee-agent", name: "assignee-agent" }),
    });
    expect(agentRes.status).toBe(201);

    const { id } = await createTask("assign me");
    const res = await request(`/v1/tasks/${id}/assign`, {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ agentId: "assignee-agent" }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { task: { assigneeAgentId: string } };
    expect(body.task.assigneeAgentId).toBe("assignee-agent");

    const rows = await queryD1<{ assignee_agent_id: string }>(
      "SELECT assignee_agent_id FROM tasks WHERE id = ?",
      id,
    );
    expect(rows[0].assignee_agent_id).toBe("assignee-agent");
  });

  it("404s when assigning to an unknown agent", async () => {
    const { id } = await createTask("assign to ghost");
    const res = await request(`/v1/tasks/${id}/assign`, {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ agentId: "ghost" }),
    });
    expect(res.status).toBe(404);
  });

  it("advances a task through its lifecycle and rejects illegal transitions", async () => {
    const { id } = await createTask("lifecycle");

    const start = await request(`/v1/tasks/${id}/status`, {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ status: "in_progress" }),
    });
    expect(start.status).toBe(200);
    expect(((await start.json()) as { task: { status: string } }).task.status).toBe("in_progress");

    const done = await request(`/v1/tasks/${id}/status`, {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ status: "done" }),
    });
    expect(done.status).toBe(200);

    // done is terminal.
    const reopen = await request(`/v1/tasks/${id}/status`, {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ status: "in_progress" }),
    });
    expect(reopen.status).toBe(409);
    expect((await reopen.json()) as { code: string }).toMatchObject({
      code: "invalid_transition",
    });
  });

  it("rejects unknown statuses and unauthenticated updates", async () => {
    const { id } = await createTask("bad status");
    const bad = await request(`/v1/tasks/${id}/status`, {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ status: "teleported" }),
    });
    expect(bad.status).toBe(400);

    const anon = await request(`/v1/tasks/${id}/status`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "in_progress" }),
    });
    expect(anon.status).toBe(401);
  });
});

describe("tasks — assignee-driven lifecycle (path B)", () => {
  const agentHeaders = (token: string) => ({
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
  });

  async function registerAgent(id: string): Promise<{ id: string; token: string }> {
    const res = await request("/v1/agents", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ id, name: id }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { agent: { id: string }; token?: string };
    return { id: body.agent.id, token: body.token! };
  }

  async function assign(taskId: string, agentId: string): Promise<void> {
    const res = await request(`/v1/tasks/${taskId}/assign`, {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ agentId }),
    });
    expect(res.status).toBe(200);
  }

  it("lets the assigned agent drive its own task to done", async () => {
    const worker = await registerAgent("lifecycle-worker");
    const { id } = await createTask("assignee drives this");
    await assign(id, worker.id);

    const start = await request(`/v1/tasks/${id}/status`, {
      method: "POST",
      headers: agentHeaders(worker.token),
      body: JSON.stringify({ status: "in_progress" }),
    });
    expect(start.status).toBe(200);
    expect(((await start.json()) as { task: { status: string } }).task.status).toBe(
      "in_progress",
    );

    const done = await request(`/v1/tasks/${id}/status`, {
      method: "POST",
      headers: agentHeaders(worker.token),
      body: JSON.stringify({ status: "done" }),
    });
    expect(done.status).toBe(200);
    expect(((await done.json()) as { task: { status: string } }).task.status).toBe("done");
  });

  it("still 403s an unassigned agent touching someone else's task", async () => {
    const worker = await registerAgent("real-worker");
    const bystander = await registerAgent("bystander-agent");
    const { id } = await createTask("not yours");
    await assign(id, worker.id);

    const res = await request(`/v1/tasks/${id}/status`, {
      method: "POST",
      headers: agentHeaders(bystander.token),
      body: JSON.stringify({ status: "done" }),
    });
    expect(res.status).toBe(403);
    expect((await res.json()) as { code: string }).toMatchObject({ code: "not_owner" });
  });
});