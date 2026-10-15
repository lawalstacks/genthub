import { describe, expect, it } from "vitest";
import app from "../src/index";
import { coordinatorFor } from "../src/modules/coordinator/coordinator.client";
import {
  composeDispatch,
  contextVersion,
  renderDispatchContext,
  type ContextRow,
  type Sibling,
} from "../src/modules/runs/dispatch-context";
import { buildRunnerRequest } from "../src/modules/runs/run.workflow";
import { testEnv } from "./env";

const workerEnv = testEnv();

const row = (key: string, value: string): ContextRow => ({
  key,
  value,
  updatedBy: "coordinator",
  updatedAt: 1_760_000_000_000,
});

const sibling: Sibling = {
  kind: "change",
  id: "chg_1",
  agent: "ci-agent",
  goal: "add /health endpoint",
  status: "declared",
  scope: ["src/api"],
};

/**
 * P1 unit 3 — dispatch injection. The spec split is the point of these pins:
 * living context lives in the coordinator DO (never D1); D1 keeps only ledger
 * facts (siblings) and the runs.contextVersion audit pointer.
 */
describe("dispatch context (P1 unit 3)", () => {
  it("renders coordinator DO rows into the injected block", () => {
    const text = renderDispatchContext([row("plan", "Split the work in two lanes."), row("origin", 'Task t1: "add auth"')]);
    expect(text).toContain("Shared batch context");
    // Deterministic key order regardless of insertion order.
    expect(text.indexOf("## origin")).toBeLessThan(text.indexOf("## plan"));
    expect(text).toContain('Task t1: "add auth"');
  });

  it("says the context is empty instead of inventing one", () => {
    expect(renderDispatchContext([])).toContain("(empty — no coordinator context recorded yet)");
  });

  it("caps a runaway coordinator memory instead of flooding the prompt", () => {
    const text = renderDispatchContext([row("plan", "x".repeat(50_000))]);
    expect(text.length).toBeLessThan(8_100);
    expect(text).toContain("context truncated");
  });

  it("fingerprints the snapshot so runs.contextVersion is content-addressed", async () => {
    const a = await contextVersion([row("origin", "one")], [sibling]);
    const b = await contextVersion([row("origin", "one")], [sibling]);
    const c = await contextVersion([row("origin", "two")], [sibling]);
    expect(a).toMatch(/^v1:[0-9a-f]{12}$/);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });

  it("stores living context in the coordinator DO and supersedes in place", async () => {
    const repo = "ctx-store-repo";
    const coord = coordinatorFor(workerEnv, repo);

    const saved = await coord.upsertContext({
      key: "origin",
      value: 'Batch origin: task t1 — "first idea".',
      updatedBy: "dispatch",
    });
    expect(saved.key).toBe("origin");

    // Supersede, never append: one row per key, newest value wins.
    await coord.upsertContext({
      key: "origin",
      value: 'Batch origin: task t2 — "revised idea".',
      updatedBy: "coordinator",
    });
    const rows = await coord.currentContext();
    const origins = rows.filter((r) => r.key === "origin");
    expect(origins).toHaveLength(1);
    expect(origins[0]?.value).toContain("revised idea");
    expect(origins[0]?.updatedBy).toBe("coordinator");
  });

  it("composeDispatch seeds origin once and fingerprints the snapshot", async () => {
    const args = {
      runId: `run-ctx-${crypto.randomUUID()}`,
      repoName: "ctx-compose-repo",
      taskId: "task-ctx",
      goal: "ship the thing",
    };
    const first = await composeDispatch(workerEnv, args, { paths: ["src/a"], intent: "ship it" });
    expect(first.context).toContain('Batch origin: task task-ctx — "ship the thing".');
    expect(first.version).toMatch(/^v1:[0-9a-f]{12}$/);

    // Second dispatch must NOT reseed (one origin row per repo).
    const again = await composeDispatch(workerEnv, args, { paths: ["src/a"] });
    const coord = coordinatorFor(workerEnv, args.repoName);
    const origins = (await coord.currentContext()).filter((r) => r.key === "origin");
    expect(origins).toHaveLength(1);
    expect(again.version).toBe(first.version);
  });

  it("buildRunnerRequest injects the snapshot only when dispatched with one", () => {
    const run = {
      repoName: "acme",
      taskId: "t1",
      goal: "add health",
      agentId: "ag-1" as string | null,
      forkRepo: null as string | null,
    };
    const withDispatch = buildRunnerRequest(
      run,
      { paths: ["src/api"] },
      undefined,
      { context: "Shared batch context…", siblings: [sibling] },
    );
    expect(withDispatch.context).toContain("Shared batch context");
    expect(withDispatch.siblings).toEqual([sibling]);

    const without = buildRunnerRequest(run, { paths: ["src/api"] });
    expect(without.context).toBeUndefined();
    expect(without.siblings).toBeUndefined();
  });

  it("serves the same snapshot over GET /v1/repos/{repo}/context", async () => {
    // genthub_show_context's backing endpoint (P1 unit 4): same rows, same
    // version id the dispatch path writes to runs.context_version.
    const coord = coordinatorFor(workerEnv, "ctx-api-repo");
    await coord.upsertContext({
      key: "origin",
      value: "Origin: task z1 — the shared idea.",
      updatedBy: "coordinator",
    });

    const res = await app.request("/v1/repos/ctx-api-repo/context", {}, workerEnv);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      repo: string;
      version: string;
      context: string;
      rows: ContextRow[];
      siblings: Sibling[];
    };
    expect(body.repo).toBe("ctx-api-repo");
    expect(body.version).toMatch(/^v1:[0-9a-f]{12}$/);
    expect(body.context).toContain("Origin: task z1 — the shared idea.");
    expect(body.rows.some((r) => r.key === "origin")).toBe(true);
    expect(Array.isArray(body.siblings)).toBe(true);
  });
});
