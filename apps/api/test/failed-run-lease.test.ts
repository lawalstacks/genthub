import { describe, expect, it } from "vitest";
import type { Scope } from "@genthub/contracts";
import app from "../src/index";
import { coordinatorFor } from "../src/modules/coordinator/coordinator.client";
import { releaseRunLease } from "../src/modules/runs/run.workflow";
import { adminHeaders, testEnv } from "./env";

const env = testEnv();
const request = (path: string, init?: RequestInit) => app.request(path, init ?? {}, env);

/** Seed a task + a declared change holding a live lease. */
async function seedTaskAndLease(repo: string, agentId: string, paths = ["src/lease"]) {
  const taskRes = await request("/v1/tasks", {
    method: "POST",
    headers: adminHeaders(),
    body: JSON.stringify({ goal: "release me" }),
  });
  expect(taskRes.status).toBe(201);
  const taskId = ((await taskRes.json()) as { task: { id: string } }).task.id;

  const scope: Scope = { mode: "exclusive", paths };
  const declared = await request("/v1/changes", {
    method: "POST",
    headers: adminHeaders(),
    body: JSON.stringify({ taskId, agentId, repoName: repo, intent: "release test", scope }),
  });
  expect(declared.status).toBe(201);
  const { change } = (await declared.json()) as { change: { id: string } };
  return { taskId, changeId: change.id };
}

async function activeLeases(repo: string): Promise<unknown[]> {
  const res = await request(`/v1/leases?repo=${encodeURIComponent(repo)}`);
  expect(res.status).toBe(200);
  return ((await res.json()) as { leases: unknown[] }).leases;
}

/** Read a change's status straight from the ledger. */
async function changeStatus(id: string): Promise<string> {
  const res = await request(`/v1/changes/${id}`, { headers: adminHeaders() });
  expect(res.status).toBe(200);
  return ((await res.json()) as { change: { status: string } }).change.status;
}

/**
 * P1.5 — a run that ends without merging must free its lease immediately,
 * not after TTL expiry or manual cleanup (stranded leases were taxing
 * concurrency). The workflow's fail/finish steps call this backstop.
 */
describe("failed-run lease release (P1.5)", () => {
  it("resolves the run's change from its per-run agent and releases it", async () => {
    const repo = "lease-strand-agent";
    const { taskId, changeId } = await seedTaskAndLease(repo, "agent-strand-1");
    expect(await activeLeases(repo)).toHaveLength(1);

    const released = await releaseRunLease(env, {
      id: "run-1",
      taskId,
      repoName: repo,
      agentId: "agent-strand-1",
      forkRepo: null,
      changeId: null,
    });

    expect(released).toBe(changeId);
    expect(await activeLeases(repo)).toHaveLength(0);
    // The lease is free AND the row must stop claiming work is in flight —
    // an "abandoned" row is invisible to every lane's overlap check.
    expect(await changeStatus(changeId)).toBe("abandoned");
  });

  it("releases straight from the recorded changeId when the runner reported one", async () => {
    const repo = "lease-strand-changeid";
    const { taskId, changeId } = await seedTaskAndLease(repo, "agent-strand-2");

    const released = await releaseRunLease(env, {
      id: "run-2",
      taskId,
      repoName: repo,
      agentId: null,
      forkRepo: null,
      changeId,
    });

    expect(released).toBe(changeId);
    expect(await activeLeases(repo)).toHaveLength(0);
  });

  it("is a no-op when the run owns no lease (idempotent backstop)", async () => {
    const released = await releaseRunLease(env, {
      id: "run-3",
      taskId: "no-such-task",
      repoName: "lease-strand-empty",
      agentId: null,
      forkRepo: null,
      changeId: null,
    });
    expect(released).toBeNull();
  });

  it("still abandons the change when the lease already expired (TTL alarm beat the backstop)", async () => {
    const repo = "lease-strand-ttl";
    const { taskId, changeId } = await seedTaskAndLease(repo, "agent-strand-ttl");

    // The coordinator's TTL expiry released the lease while the run was
    // still going; the run now ends and the backstop finds nothing free.
    expect(await coordinatorFor(env, repo).release(changeId)).toBe(true);

    const released = await releaseRunLease(env, {
      id: "run-ttl",
      taskId,
      repoName: repo,
      agentId: "agent-strand-ttl",
      forkRepo: null,
      changeId: null,
    });

    // Nothing left to free on the lease side — but the change row must not
    // keep saying "leased" forever (that is exactly how zombie lanes are
    // born on long runs that outlive their lease TTL).
    expect(released).toBeNull();
    expect(await changeStatus(changeId)).toBe("abandoned");
    expect(await activeLeases(repo)).toHaveLength(0);
  });

  it("leaves other agents' leases untouched", async () => {
    const repo = "lease-strand-isolated";
    const { taskId, changeId } = await seedTaskAndLease(repo, "agent-strand-3");
    const other = await seedTaskAndLease(repo, "agent-strand-4", ["src/other"]);

    await releaseRunLease(env, {
      id: "run-4",
      taskId,
      repoName: repo,
      agentId: "agent-strand-3",
      forkRepo: null,
      changeId: null,
    });

    const remaining = (await activeLeases(repo)) as Array<{ changeId: string }>;
    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.changeId).toBe(other.changeId);
    expect(remaining[0]?.changeId).not.toBe(changeId);
  });
});
