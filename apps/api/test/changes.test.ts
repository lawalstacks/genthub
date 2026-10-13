import { describe, expect, it } from "vitest";
import app from "../src/index";
import type { Scope } from "@genthub/contracts";
import { adminHeaders, testEnv, queryD1 } from "./env";

const env = testEnv();
const request = (path: string, init?: RequestInit) => app.request(path, init ?? {}, env);

async function seedTask(): Promise<string> {
  const res = await request("/v1/tasks", {
    method: "POST",
    headers: adminHeaders(),
    body: JSON.stringify({ goal: "Rework scope locking" }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { task: { id: string } }).task.id;
}

const exclusiveScope: Scope = { mode: "exclusive", paths: ["src/auth/"] };

describe("changes — intent declaration + scope validation", () => {
  it("protects change routes behind admin auth", async () => {
    expect(
      (
        await request("/v1/changes", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({}),
        })
      ).status,
    ).toBe(401);
  });

  it("rejects declarations missing required fields", async () => {
    const res = await request("/v1/changes", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ taskId: "x", agentId: "a" }),
    });
    expect(res.status).toBe(400);
  });

  it("rejects declarations for an unknown task", async () => {
    const res = await request("/v1/changes", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({
        taskId: "00000000-0000-0000-0000-000000000000",
        agentId: "agent-1",
        repoName: "agent-1-work",
        intent: "lock auth module",
        scope: exclusiveScope,
      }),
    });
    expect(res.status).toBe(404);
    expect((await res.json()) as { error: string }).toMatchObject({ error: "task not found" });
  });

  it("declares a change with a canonical scope and persists it", async () => {
    const taskId = await seedTask();
    const res = await request("/v1/changes", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({
        taskId,
        agentId: "agent-1",
        repoName: "agent-1-work",
        branch: "feature/lock",
        intent: "lock auth module while refactoring sessions",
        scope: exclusiveScope,
      }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      change: { id: string; status: string; scope: Scope };
      lease: { id: string; changeId: string; expiresAt: number };
    };
    expect(body.change.status).toBe("leased");
    expect(body.lease.changeId).toBe(body.change.id);
    // scope is canonicalized server-side (paths normalized + deduped)
    expect(body.change.scope).toEqual({
      paths: ["src/auth"],
      symbols: [],
      regions: [],
      mode: "exclusive",
    });

    const rows = await queryD1<{ status: string; scope: string }>(
      "SELECT status, scope FROM changes WHERE id = ?",
      body.change.id,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("leased");
    expect(JSON.parse(rows[0].scope)).toEqual(body.change.scope);
  });

  it("fetches a change and round-trips its scope JSON", async () => {
    const taskId = await seedTask();
    const created = await request("/v1/changes", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({
        taskId,
        agentId: "agent-2",
        repoName: "agent-2-work",
        intent: "add tests",
        scope: { mode: "shared", regions: [{ file: "src/lib.ts", start: 1, end: 40 }] },
      }),
    });
    const { change } = (await created.json()) as { change: { id: string; scope: Scope } };

    const res = await request(`/v1/changes/${change.id}`, { headers: adminHeaders() });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { change: { id: string; scope: Scope } };
    expect(body.change.id).toBe(change.id);
    expect(body.change.scope).toEqual(change.scope);
  });

  it("returns 404 for an unknown change", async () => {
    const res = await request("/v1/changes/00000000-0000-0000-0000-000000000000", {
      headers: adminHeaders(),
    });
    expect(res.status).toBe(404);
  });

  it("exposes the pure overlap predicate", async () => {
    const overlap = await request("/v1/changes/check-overlap", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({
        a: { mode: "exclusive", regions: [{ file: "a.ts", start: 10, end: 20 }] },
        b: { mode: "shared", regions: [{ file: "a.ts", start: 15, end: 25 }] },
      }),
    });
    expect(overlap.status).toBe(200);
    expect((await overlap.json()) as { overlap: boolean }).toEqual({ overlap: true });

    const disjoint = await request("/v1/changes/check-overlap", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({
        a: { mode: "exclusive", paths: ["src/auth/"] },
        b: { mode: "shared", paths: ["src/billing/"] },
      }),
    });
    expect((await disjoint.json()) as { overlap: boolean }).toEqual({ overlap: false });
  });

  it("task detail surfaces declared changes", async () => {
    const taskId = await seedTask();
    await request("/v1/changes", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({
        taskId,
        agentId: "agent-3",
        repoName: "agent-3-work",
        intent: "wire up lease check",
        scope: exclusiveScope,
      }),
    });
    const res = await request(`/v1/tasks/${taskId}`, { headers: adminHeaders() });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { changes: Array<{ agentId: string }> };
    expect(body.changes.some((c) => c.agentId === "agent-3")).toBe(true);
  });

  it("lists changes publicly and filters by repo", async () => {
    const taskId = await seedTask();
    await request("/v1/changes", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({
        taskId,
        agentId: "agent-list",
        repoName: "list-repo",
        intent: "list me",
        scope: exclusiveScope,
      }),
    });

    const res = await request("/v1/changes?repo=list-repo");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { changes: Array<{ repoName: string; scope: Scope }> };
    expect(body.changes.length).toBeGreaterThan(0);
    expect(body.changes.every((c) => c.repoName === "list-repo")).toBe(true);
    expect(body.changes[0].scope.mode).toBe("exclusive");

    const filteredOut = await request("/v1/changes?repo=does-not-exist");
    expect(((await filteredOut.json()) as { changes: unknown[] }).changes).toHaveLength(0);
  });
});