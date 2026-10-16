import { beforeAll, describe, expect, it } from "vitest";
import app from "../src/index";
import { adminHeaders, queryD1, testEnv } from "./env";

const env = testEnv();
const request = (path: string, init?: RequestInit) => app.request(path, init ?? {}, env);

/**
 * Reproduces scripts/demo-fleet.mjs against the real Workers runtime: register a
 * fleet, create a task, declare overlapping scopes, and prove the coordinator
 * grants the non-overlapping work while denying the conflict.
 */
describe("demo fleet scenario", () => {
  const repo = "genthub-demo";
  const agents = [
    { id: "agent-api", name: "api-agent" },
    { id: "agent-api-helper", name: "api-helper-agent" },
    { id: "agent-middleware", name: "middleware-agent" },
    { id: "agent-tests", name: "tests-agent" },
    { id: "agent-ui", name: "ui-agent" },
    { id: "agent-ui-2", name: "ui-components-agent" },
  ];
  let taskId = "";

  beforeAll(async () => {
    for (const a of agents) {
      const res = await request("/v1/agents", {
        method: "POST",
        headers: adminHeaders(),
        body: JSON.stringify(a),
      });
      expect(res.status).toBe(201);
    }

    const task = await request("/v1/tasks", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ goal: "Add per-tenant rate limiting", baselineRepo: repo }),
    });
    expect(task.status).toBe(201);
    taskId = ((await task.json()) as { task: { id: string } }).task.id;
  });

  async function declare(
    agentId: string,
    paths: string[],
    mode: "exclusive" | "shared",
  ): Promise<number> {
    const res = await request("/v1/changes", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({
        taskId,
        agentId,
        repoName: repo,
        branch: "main",
        intent: `${agentId} claims ${paths.join(",")}`,
        scope: { paths, mode },
        ttlMs: 120_000,
      }),
    });
    return res.status;
  }

  it("grants non-overlapping work and denies the overlapping claim", async () => {
    expect(await declare("agent-api", ["src/api"], "exclusive")).toBe(201);
    // Overlaps src/api (prefix) → must be denied.
    expect(await declare("agent-api-helper", ["src/api/routes/users.ts"], "exclusive")).toBe(409);
    expect(await declare("agent-middleware", ["src/middleware"], "exclusive")).toBe(201);
    expect(await declare("agent-tests", ["tests/rate-limit"], "exclusive")).toBe(201);
    // shared + shared is allowed.
    expect(await declare("agent-ui", ["src/ui"], "shared")).toBe(201);
    expect(await declare("agent-ui-2", ["src/ui/components"], "shared")).toBe(201);
  });

  it("persists the denied change and surfaces it with the holder", async () => {
    const rows = await queryD1<{ status: string; agent_id: string }>(
      "SELECT status, agent_id FROM changes WHERE repo_name = ? AND agent_id = ?",
      repo,
      "agent-api-helper",
    );
    expect(rows[0]?.status).toBe("declared");
  });

  it("exposes the scenario through the public read surface", async () => {
    const leases = (await (await request(`/v1/leases?repo=${repo}`)).json()) as {
      activeCount: number;
      conflicted: number;
    };
    expect(leases.activeCount).toBeGreaterThanOrEqual(5);
    expect(leases.conflicted).toBeGreaterThanOrEqual(1);

    const events = (await (await request(`/v1/leases/events?repo=${repo}`)).json()) as {
      events: Array<{ type: string }>;
    };
    expect(events.events.some((e) => e.type.toLowerCase().includes("denied"))).toBe(true);

    const agentsList = (await (
      await request("/v1/agents", { headers: adminHeaders() })
    ).json()) as {
      agents: Array<{ id: string }>;
    };
    expect(agentsList.agents.some((a) => a.id === "agent-api")).toBe(true);
  });
});
