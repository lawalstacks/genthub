import { describe, expect, it } from "vitest";
import app from "../src/index";
import { adminHeaders, queryD1, testEnv } from "./env";
import { buildRunnerRequest } from "../src/modules/runs/run.workflow";
import type { RunInput } from "../src/modules/runs/runs.service";
import type { FakeArtifacts } from "./helpers/fake-artifacts";

const env = testEnv();
const artifacts = env.ARTIFACTS as unknown as FakeArtifacts;
const request = (path: string, init?: RequestInit) => app.request(path, init ?? {}, env);

/** Record what the queue consumer would receive (admission for managed runs). */
const queued: Array<{ runId: string }> = [];
(env.RUN_QUEUE as unknown as { send: (m: { runId: string }) => Promise<void> }).send = async (
  m,
) => {
  queued.push(m);
};

async function seedRepo(name: string): Promise<void> {
  const res = await request("/v1/repos", {
    method: "POST",
    headers: adminHeaders(),
    body: JSON.stringify({ name }),
  });
  expect([201, 409]).toContain(res.status);
  // A repo with commits is a precondition for dispatch: a run merges into the
  // target ref, and an unseeded repo has no ref yet.
  await artifacts.seed(name, { "README.md": `# ${name}` });
}

async function seedTask(goal: string, baselineRepo?: string): Promise<string> {
  const res = await request("/v1/tasks", {
    method: "POST",
    headers: adminHeaders(),
    body: JSON.stringify({ goal, baselineRepo }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { task: { id: string } }).task.id;
}

async function registerAgent(input: {
  id: string;
  name: string;
  trustTier?: number;
  allowedScopes?: string[];
}): Promise<string> {
  const res = await request("/v1/agents", {
    method: "POST",
    headers: adminHeaders(),
    body: JSON.stringify({ trustTier: 2, ...input }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { agent: { id: string } }).agent.id;
}

function dispatch(taskId: string, body: unknown) {
  return request(`/v1/tasks/${taskId}/dispatch`, {
    method: "POST",
    headers: adminHeaders(),
    body: JSON.stringify(body),
  });
}

describe("dispatch — one credential per run", () => {
  it("requires paths instead of silently scoping to the whole repo", async () => {
    await seedRepo("dispatch-repo");
    const taskId = await seedTask("needs a lane", "dispatch-repo");

    const res = await dispatch(taskId, {});
    expect(res.status).toBe(400);
  });

  it("defaults the run identity to the task assignee and persists it", async () => {
    await seedRepo("dispatch-repo-2");
    const agentId = await registerAgent({
      id: "dispatch-assigned",
      name: "assigned-agent",
      allowedScopes: ["src/api"],
    });
    const taskId = await seedTask("assigned work", "dispatch-repo-2");
    await request(`/v1/tasks/${taskId}/assign`, {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ agentId }),
    });

    const res = await dispatch(taskId, { paths: ["src/api"] });
    expect(res.status).toBe(201);
    const run = ((await res.json()) as { run: { id: string; agentId: string | null } }).run;
    expect(run.agentId).toBe(agentId);

    const rows = await queryD1<{ agent_id: string }>(
      "SELECT agent_id FROM runs WHERE id = ?",
      run.id,
    );
    expect(rows[0].agent_id).toBe(agentId);
  });

  it("lets the dispatch body override the assignee", async () => {
    await seedRepo("dispatch-repo-3");
    const assignee = await registerAgent({ id: "dispatch-assignee", name: "assignee" });
    const override = await registerAgent({ id: "dispatch-override", name: "override" });
    const taskId = await seedTask("override work", "dispatch-repo-3");
    await request(`/v1/tasks/${taskId}/assign`, {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ agentId: assignee }),
    });

    const res = await dispatch(taskId, { paths: ["src/api"], agentId: override });
    expect(res.status).toBe(201);
    expect(((await res.json()) as { run: { agentId: string } }).run.agentId).toBe(override);
  });

  it("404s when the requested agent is not registered", async () => {
    await seedRepo("dispatch-repo-4");
    const taskId = await seedTask("ghost agent", "dispatch-repo-4");

    const res = await dispatch(taskId, { paths: ["src/api"], agentId: "not-registered" });
    expect(res.status).toBe(404);
  });

  it("409s when the repo has no commits yet (repo_unseeded)", async () => {
    const created = await request("/v1/repos", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ name: "dispatch-empty" }),
    });
    expect([201, 409]).toContain(created.status);
    const taskId = await seedTask("empty repo", "dispatch-empty");

    const res = await dispatch(taskId, { paths: ["src/api"] });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { code?: string };
    expect(body.code).toBe("repo_unseeded");
  });

  it("enqueues the run for queue admission", async () => {
    await seedRepo("dispatch-repo-5");
    const taskId = await seedTask("queued work", "dispatch-repo-5");
    const before = queued.length;

    const res = await dispatch(taskId, { paths: ["src/notes"] });
    const run = ((await res.json()) as { run: { id: string } }).run;
    expect(res.status).toBe(201);
    expect(queued.slice(before)).toContainEqual({ runId: run.id });
  });
});

describe("fleet — fan-out", () => {
  it("404s on an unknown repo", async () => {
    const res = await request("/v1/fleet", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ repo: "definitely-not-a-repo", items: [{ goal: "x", paths: ["a"] }] }),
    });
    expect(res.status).toBe(404);
  });

  it("409s when the repo has no commits yet, before creating any run", async () => {
    const created = await request("/v1/repos", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ name: "fleet-empty" }),
    });
    expect([201, 409]).toContain(created.status);

    const before = await queryD1<{ id: string }>("SELECT id FROM tasks");
    const res = await request("/v1/fleet", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ repo: "fleet-empty", items: [{ goal: "x", paths: ["a"] }] }),
    });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { code?: string }).code).toBe("repo_unseeded");
    // Fails atomically: no task is stranded ahead of a doomed run.
    const after = await queryD1<{ id: string }>("SELECT id FROM tasks");
    expect(after).toHaveLength(before.length);
  });

  it("creates one task, one lane-capped identity, and one queued run per item", async () => {
    await seedRepo("fleet-repo");
    const res = await request("/v1/fleet", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({
        repo: "fleet-repo",
        items: [
          { goal: "add health endpoint", paths: ["src/api"], intent: "health" },
          { goal: "write setup guide", paths: ["docs"] },
        ],
      }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      repo: string;
      dispatched: number;
      items: Array<{ goal: string; taskId: string; agentId: string; runId: string }>;
    };

    expect(body.repo).toBe("fleet-repo");
    expect(body.dispatched).toBe(2);
    expect(new Set(body.items.map((i) => i.taskId)).size).toBe(2);
    expect(new Set(body.items.map((i) => i.agentId)).size).toBe(2);

    // Each identity carries its item's lane as its capability ceiling.
    const first = body.items[0]!;
    const rows = await queryD1<{ allowed_scopes: string }>(
      "SELECT allowed_scopes FROM agents WHERE id = ?",
      first.agentId,
    );
    expect(JSON.parse(rows[0].allowed_scopes)).toEqual(["src/api"]);

    // Every item's run is queued, attributed to its own identity.
    const runs = await queryD1<{ agent_id: string; repo_name: string; status: string }>(
      "SELECT agent_id, repo_name, status FROM runs WHERE id IN (?, ?)",
      body.items[0]!.runId,
      body.items[1]!.runId,
    );
    expect(runs).toHaveLength(2);
    expect(runs.every((r) => r.repo_name === "fleet-repo" && r.status === "queued")).toBe(true);
    expect(new Set(runs.map((r) => r.agent_id)).size).toBe(2);

    // And the queue admitted all of them.
    expect(queued.filter((q) => q.runId === first.runId)).toHaveLength(1);
  });

  it("reuses an explicitly supplied agent identity", async () => {
    await seedRepo("fleet-repo-2");
    const agentId = await registerAgent({ id: "fleet-veteran", name: "veteran" });

    const res = await request("/v1/fleet", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({
        repo: "fleet-repo-2",
        items: [{ goal: "senior work", paths: ["src/core"], agentId }],
      }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { items: Array<{ agentId: string; taskId: string }> };
    expect(body.items[0]!.agentId).toBe(agentId);

    const tasks = await queryD1<{ assignee_agent_id: string }>(
      "SELECT assignee_agent_id FROM tasks WHERE id = ?",
      body.items[0]!.taskId,
    );
    expect(tasks[0].assignee_agent_id).toBe(agentId);
  });
});

describe("run workflow — request building", () => {
  const run = {
    repoName: "wf-repo",
    taskId: "task-1",
    goal: "do the thing",
    agentId: "wf-agent" as string | null,
  };

  it("passes the persisted agent identity through to the runner", () => {
    const req = buildRunnerRequest(run, { paths: ["src/api"] });
    expect(req.agentId).toBe("wf-agent");
    expect(req.paths).toEqual(["src/api"]);
    expect(req.intent).toBe("do the thing");
    expect(req.targetRef).toBe("main");
  });

  it("omits agentId when the run has no assigned identity", () => {
    const req = buildRunnerRequest({ ...run, agentId: null }, { paths: ["src/api"] });
    expect(req.agentId).toBeUndefined();
  });

  it("honours explicit intent and targetRef", () => {
    const req = buildRunnerRequest(run, {
      paths: ["src/api"],
      intent: "narrower goal",
      targetRef: "staging",
    });
    expect(req.intent).toBe("narrower goal");
    expect(req.targetRef).toBe("staging");
  });
});
