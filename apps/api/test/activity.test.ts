import { describe, expect, it } from "vitest";
import app from "../src/index";
import type { Scope } from "@genthub/contracts";
import { adminHeaders, testEnv, queryD1 } from "./env";

const env = testEnv();
const request = (path: string, init?: RequestInit) => app.request(path, init ?? {}, env);

const agentHeaders = (token: string) => ({
  authorization: `Bearer ${token}`,
  "content-type": "application/json",
});

const scope: Scope = { mode: "exclusive", paths: ["src/auth/"] };

async function registerAgent(name: string): Promise<{ id: string; token: string }> {
  const res = await request("/v1/agents", {
    method: "POST",
    headers: adminHeaders(),
    body: JSON.stringify({ name }),
  });
  expect(res.status).toBe(201);
  const body = (await res.json()) as { agent: { id: string }; token: string };
  return { id: body.agent.id, token: body.token };
}

async function seedTask(goal: string): Promise<string> {
  const res = await request("/v1/tasks", {
    method: "POST",
    headers: adminHeaders(),
    body: JSON.stringify({ goal }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { task: { id: string } }).task.id;
}

async function declareChange(
  headers: Record<string, string>,
  agentId: string,
  repoName: string,
): Promise<string> {
  const taskId = await seedTask(`activity for ${agentId}`);
  const res = await request("/v1/changes", {
    method: "POST",
    headers,
    body: JSON.stringify({ taskId, agentId, repoName, intent: "work on auth", scope }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { change: { id: string } }).change.id;
}

describe("activity — the agent work log", () => {
  it("records a step for a change and persists it in D1", async () => {
    const agent = await registerAgent("activity-agent");
    const repo = "activity-repo";
    const changeId = await declareChange(agentHeaders(agent.token), agent.id, repo);

    const res = await request(`/v1/changes/${changeId}/activity`, {
      method: "POST",
      headers: agentHeaders(agent.token),
      body: JSON.stringify({
        type: "editing",
        message: "editing src/auth/session.ts",
        detail: { file: "src/auth/session.ts", lines: 12 },
      }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      activity: { id: string; type: string; changeId: string; agentId: string; detail: unknown };
    };
    expect(body.activity).toMatchObject({
      type: "editing",
      changeId,
      agentId: agent.id,
    });
    expect(body.activity.detail).toEqual({ file: "src/auth/session.ts", lines: 12 });

    const rows = await queryD1<{ type: string; message: string }>(
      "SELECT type, message FROM activity WHERE id = ?",
      body.activity.id,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].type).toBe("editing");
    expect(rows[0].message).toBe("editing src/auth/session.ts");
  });

  it("reads activity scoped to a change and to a repo", async () => {
    const agent = await registerAgent("reader-agent");
    const repo = "reader-repo";
    const changeId = await declareChange(agentHeaders(agent.token), agent.id, repo);

    await request(`/v1/changes/${changeId}/activity`, {
      method: "POST",
      headers: agentHeaders(agent.token),
      body: JSON.stringify({ type: "cloned" }),
    });
    await request(`/v1/changes/${changeId}/activity`, {
      method: "POST",
      headers: agentHeaders(agent.token),
      body: JSON.stringify({ type: "tests", message: "12 passed" }),
    });

    const byChange = await request(`/v1/activity?change=${changeId}`);
    expect(byChange.status).toBe(200);
    const changeLog = (await byChange.json()) as { activity: Array<{ type: string }> };
    expect(changeLog.activity.map((a) => a.type)).toEqual(
      expect.arrayContaining(["cloned", "tests"]),
    );

    const byRepo = await request(`/v1/activity?repo=${repo}`);
    expect(byRepo.status).toBe(200);
    const repoLog = (await byRepo.json()) as { activity: Array<{ type: string }> };
    expect(repoLog.activity.length).toBeGreaterThanOrEqual(2);
  });

  it("requires a repo or change filter", async () => {
    const res = await request("/v1/activity");
    expect(res.status).toBe(400);
  });

  it("only lets the change's owner record activity", async () => {
    const alice = await registerAgent("alice-activity");
    const bob = await registerAgent("bob-activity");
    const changeId = await declareChange(agentHeaders(alice.token), alice.id, "owner-repo");

    const denied = await request(`/v1/changes/${changeId}/activity`, {
      method: "POST",
      headers: agentHeaders(bob.token),
      body: JSON.stringify({ type: "note", message: "sneaky" }),
    });
    expect(denied.status).toBe(403);

    const allowed = await request(`/v1/changes/${changeId}/activity`, {
      method: "POST",
      headers: agentHeaders(alice.token),
      body: JSON.stringify({ type: "note", message: "mine" }),
    });
    expect(allowed.status).toBe(201);
  });

  it("emits a milestone on the repo's coordination bus", async () => {
    const agent = await registerAgent("milestone-agent");
    const repo = "milestone-repo";
    const changeId = await declareChange(agentHeaders(agent.token), agent.id, repo);

    await request(`/v1/changes/${changeId}/activity`, {
      method: "POST",
      headers: agentHeaders(agent.token),
      body: JSON.stringify({ type: "pushed", message: "ready for review" }),
    });

    const events = await request(`/v1/leases/events?repo=${repo}`);
    expect(events.status).toBe(200);
    const body = (await events.json()) as {
      events: Array<{ type: string; changeId: string | null; detail: unknown }>;
    };
    const milestone = body.events.find((e) => e.type === "change.activity");
    expect(milestone).toBeTruthy();
    expect(milestone!.changeId).toBe(changeId);
    expect(milestone!.detail).toMatchObject({ type: "pushed" });
  });

  it("stays out of the bus when milestone:false", async () => {
    const agent = await registerAgent("quiet-agent");
    const repo = "quiet-repo";
    const changeId = await declareChange(agentHeaders(agent.token), agent.id, repo);

    await request(`/v1/changes/${changeId}/activity`, {
      method: "POST",
      headers: agentHeaders(agent.token),
      body: JSON.stringify({ type: "note", message: "quiet", milestone: false }),
    });

    const events = await request(`/v1/leases/events?repo=${repo}`);
    const body = (await events.json()) as { events: Array<{ type: string }> };
    expect(body.events.some((e) => e.type === "change.activity")).toBe(false);
  });
});
