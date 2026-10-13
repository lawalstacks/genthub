import { describe, expect, it } from "vitest";
import app from "../src/index";
import type { Scope } from "@genthub/contracts";
import { adminHeaders, testEnv } from "./env";

const env = testEnv();
const request = (path: string, init?: RequestInit) => app.request(path, init ?? {}, env);

async function seedTask(goal = "coordination test"): Promise<string> {
  const res = await request("/v1/tasks", {
    method: "POST",
    headers: adminHeaders(),
    body: JSON.stringify({ goal }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { task: { id: string } }).task.id;
}

function declare(
  taskId: string,
  agentId: string,
  repoName: string,
  scope: Scope,
  extra: Record<string, unknown> = {},
) {
  return request("/v1/changes", {
    method: "POST",
    headers: adminHeaders(),
    body: JSON.stringify({ taskId, agentId, repoName, intent: "work", scope, ...extra }),
  });
}

describe("RepoCoordinator — Phase 1 exit criteria", () => {
  it("grants both leases when two intents touch disjoint scopes", async () => {
    const taskId = await seedTask();
    const repo = "coord-disjoint";
    const a = await declare(taskId, "a-1", repo, { mode: "exclusive", paths: ["src/a"] });
    const b = await declare(taskId, "b-1", repo, { mode: "exclusive", paths: ["src/b"] });
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
  });

  it("denies an overlapping exclusive intent and names the current holders", async () => {
    const taskId = await seedTask();
    const repo = "coord-overlap";

    const first = await declare(
      taskId,
      "holder",
      repo,
      { mode: "exclusive", paths: ["src/auth"] },
      { ttlMs: 60_000 },
    );
    expect(first.status).toBe(201);

    const second = await declare(taskId, "contender", repo, {
      mode: "exclusive",
      paths: ["src/auth"],
    });
    expect(second.status).toBe(409);

    const body = (await second.json()) as {
      error: string;
      holders: string[];
      retryAfter: number;
    };
    expect(body.error).toBe("lease_denied");
    expect(body.holders).toContain("holder");
    expect(typeof body.retryAfter).toBe("number");
  });

  it(
    "reclaims a dead agent's lease once its TTL elapses",
    async () => {
      const taskId = await seedTask();
      const repo = "coord-expiry";

      const first = await declare(
        taskId,
        "dead-agent",
        repo,
        { mode: "exclusive", paths: ["src/x"] },
        { ttlMs: 5_000 },
      );
      expect(first.status).toBe(201);

      // Wait past the (clamped) minimum TTL, then a new agent should win.
      await new Promise((resolve) => setTimeout(resolve, 5_300));

      const second = await declare(taskId, "fresh-agent", repo, {
        mode: "exclusive",
        paths: ["src/x"],
      });
      expect(second.status).toBe(201);
    },
    15_000,
  );

  it("lets exactly one of two concurrent overlapping intents win", async () => {
    const taskId = await seedTask();
    const repo = "coord-race";
    const scope: Scope = { mode: "exclusive", paths: ["src/race"] };

    const [r1, r2] = await Promise.all([
      declare(taskId, "race-1", repo, scope),
      declare(taskId, "race-2", repo, scope),
    ]);

    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([201, 409]);
  });

  it("releases a lease on request", async () => {
    const taskId = await seedTask();
    const repo = "coord-release";
    const declared = await declare(taskId, "rel-1", repo, {
      mode: "exclusive",
      paths: ["src/r"],
    });
    const { change } = (await declared.json()) as { change: { id: string } };

    const released = await request(`/v1/changes/${change.id}/release`, {
      method: "POST",
      headers: adminHeaders(),
    });
    expect(released.status).toBe(200);
    expect(((await released.json()) as { released: boolean }).released).toBe(true);

    const list = await request(`/v1/leases?repo=${repo}`, { headers: adminHeaders() });
    expect(((await list.json()) as { activeCount: number }).activeCount).toBe(0);
  });
});

describe("leases — coordination read-side", () => {
  it("exposes lease reads publicly (the live console is open)", async () => {
    const res = await request("/v1/leases?repo=whatever");
    expect(res.status).toBe(200);
    expect(((await res.json()) as { activeCount: number }).activeCount).toBe(0);
  });

  it("exposes active leases and the coordination event stream", async () => {
    const taskId = await seedTask();
    const repo = "coord-read";
    await declare(taskId, "reader", repo, {
      mode: "exclusive",
      paths: ["src/read"],
    });

    const list = await request(`/v1/leases?repo=${repo}`, { headers: adminHeaders() });
    expect(list.status).toBe(200);
    const listBody = (await list.json()) as {
      repo: string;
      activeCount: number;
      leases: Array<{ agentId: string }>;
    };
    expect(listBody.repo).toBe(repo);
    expect(listBody.activeCount).toBe(1);
    expect(listBody.leases[0].agentId).toBe("reader");

    const events = await request(`/v1/leases/events?repo=${repo}`, {
      headers: adminHeaders(),
    });
    expect(events.status).toBe(200);
    const eventsBody = (await events.json()) as { events: Array<{ type: string }> };
    expect(eventsBody.events.some((e) => e.type === "lease.granted")).toBe(true);
  });

  it("requires the repo query param", async () => {
    const res = await request("/v1/leases", { headers: adminHeaders() });
    expect(res.status).toBe(400);
  });
});
