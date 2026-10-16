import { describe, expect, it } from "vitest";
import app from "../src/index";
import type { Scope } from "@genthub/contracts";
import { adminHeaders, queryD1, testEnv } from "./env";

const env = testEnv();
const request = (path: string, init?: RequestInit) => app.request(path, init ?? {}, env);

const agentHeaders = (token: string) => ({
  authorization: `Bearer ${token}`,
  "content-type": "application/json",
});

async function seedTask(goal = "capability work"): Promise<string> {
  const res = await request("/v1/tasks", {
    method: "POST",
    headers: adminHeaders(),
    body: JSON.stringify({ goal }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { task: { id: string } }).task.id;
}

async function registerAgent(input: {
  id?: string;
  name: string;
  trustTier?: number;
  allowedScopes?: string[];
}): Promise<{ id: string; token: string }> {
  const res = await request("/v1/agents", {
    method: "POST",
    headers: adminHeaders(),
    body: JSON.stringify(input),
  });
  expect(res.status).toBe(201);
  const body = (await res.json()) as { agent: { id: string }; token?: string };
  return { id: body.agent.id, token: body.token! };
}

describe("agent credentials — identity binding", () => {
  it("rejects an agent declaring under someone else's identity", async () => {
    const alice = await registerAgent({ id: "cap-alice", name: "alice" });
    const taskId = await seedTask();

    const res = await request("/v1/changes", {
      method: "POST",
      headers: agentHeaders(alice.token),
      body: JSON.stringify({
        taskId,
        agentId: "cap-other",
        repoName: "cap-identity-repo",
        intent: "not mine",
        scope: { mode: "exclusive", paths: ["src/x"] },
      }),
    });
    expect(res.status).toBe(403);
    expect((await res.json()) as { code: string }).toMatchObject({
      code: "identity_mismatch",
    });
  });

  it("lets an agent declare under its own identity", async () => {
    const alice = await registerAgent({ id: "cap-alice2", name: "alice" });
    const taskId = await seedTask();

    const res = await request("/v1/changes", {
      method: "POST",
      headers: agentHeaders(alice.token),
      body: JSON.stringify({
        taskId,
        agentId: alice.id,
        repoName: "cap-identity-repo-2",
        intent: "mine",
        scope: { mode: "exclusive", paths: ["src/x"] },
      }),
    });
    expect(res.status).toBe(201);
  });
});

describe("agent credentials — lane enforcement", () => {
  it("rejects a declare outside the agent's lane and names the paths", async () => {
    const docs = await registerAgent({
      id: "cap-docs",
      name: "docs-agent",
      allowedScopes: ["docs"],
    });
    const taskId = await seedTask();

    const res = await request("/v1/changes", {
      method: "POST",
      headers: agentHeaders(docs.token),
      body: JSON.stringify({
        taskId,
        agentId: docs.id,
        repoName: "cap-lane-repo",
        intent: "reach into src",
        scope: { mode: "exclusive", paths: ["src/api"] },
      }),
    });
    expect(res.status).toBe(403);
    const body = (await res.json()) as { code: string; error: string };
    expect(body.code).toBe("scope_not_permitted");
    expect(body.error).toContain("src/api");
  });

  it("accepts a declare inside the lane", async () => {
    const docs = await registerAgent({
      id: "cap-docs2",
      name: "docs-agent",
      allowedScopes: ["docs"],
    });
    const taskId = await seedTask();

    const res = await request("/v1/changes", {
      method: "POST",
      headers: agentHeaders(docs.token),
      body: JSON.stringify({
        taskId,
        agentId: docs.id,
        repoName: "cap-lane-repo-2",
        intent: "docs edit",
        scope: { mode: "exclusive", paths: ["docs/guide"] },
      }),
    });
    expect(res.status).toBe(201);
  });

  it("accepts a leading-slash claim inside the lane (git paths never have slashes)", async () => {
    // Operators type scopes like "/src/api" while lanes say "src/api": the
    // same corner, two spellings — it must pass the fence, and (via the same
    // normalizer) must collide with a "src/api" lease instead of slipping by.
    const docs = await registerAgent({
      id: "cap-docs-slash",
      name: "docs-agent",
      allowedScopes: ["docs"],
    });
    const taskId = await seedTask();

    const res = await request("/v1/changes", {
      method: "POST",
      headers: agentHeaders(docs.token),
      body: JSON.stringify({
        taskId,
        agentId: docs.id,
        repoName: "cap-lane-repo-3",
        intent: "docs edit, slash spelling",
        scope: { mode: "exclusive", paths: ["/docs/guide/"] },
      }),
    });
    expect(res.status).toBe(201);
  });

  it("persists the lane on the agent row and exposes it in the listing", async () => {
    await registerAgent({ id: "cap-lane-row", name: "api-agent", allowedScopes: ["src/api"] });

    const rows = await queryD1<{ allowed_scopes: string }>(
      "SELECT allowed_scopes FROM agents WHERE id = ?",
      "cap-lane-row",
    );
    expect(JSON.parse(rows[0].allowed_scopes)).toEqual(["src/api"]);

    const list = await request("/v1/agents", { headers: adminHeaders() });
    const listed = (await list.json()) as { agents: Array<{ id: string; allowedScopes: string[] }> };
    expect(listed.agents.find((a) => a.id === "cap-lane-row")?.allowedScopes).toEqual(["src/api"]);
  });
});

describe("agent credentials — repo-scoped lanes", () => {
  it("accepts a repo-qualified lane in its repo and rejects the same declare elsewhere", async () => {
    const fenced = await registerAgent({
      id: "cap-fenced",
      name: "fenced",
      allowedScopes: ["cap-fence-repo:docs"],
    });
    const taskId = await seedTask();

    const inside = await request("/v1/changes", {
      method: "POST",
      headers: agentHeaders(fenced.token),
      body: JSON.stringify({
        taskId,
        agentId: fenced.id,
        repoName: "cap-fence-repo",
        intent: "docs in my own repo",
        scope: { mode: "exclusive", paths: ["docs/guide"] },
      }),
    });
    expect(inside.status).toBe(201);

    const elsewhere = await request("/v1/changes", {
      method: "POST",
      headers: agentHeaders(fenced.token),
      body: JSON.stringify({
        taskId,
        agentId: fenced.id,
        repoName: "cap-fence-other",
        intent: "docs in a foreign repo",
        scope: { mode: "exclusive", paths: ["docs/guide"] },
      }),
    });
    expect(elsewhere.status).toBe(403);
    const body = (await elsewhere.json()) as { code: string; error: string };
    expect(body.code).toBe("scope_not_permitted");
    expect(body.error).toContain("docs/guide");
  });

  it("keeps a bare lane valid across every repo", async () => {
    const anywhere = await registerAgent({
      id: "cap-anywhere",
      name: "anywhere",
      allowedScopes: ["docs"],
    });
    const taskId = await seedTask();

    const res = await request("/v1/changes", {
      method: "POST",
      headers: agentHeaders(anywhere.token),
      body: JSON.stringify({
        taskId,
        agentId: anywhere.id,
        repoName: "cap-anywhere-repo",
        intent: "docs anywhere",
        scope: { mode: "exclusive", paths: ["docs/guide"] },
      }),
    });
    expect(res.status).toBe(201);
  });
});

describe("agent listing — live busyness", () => {
  it("derives busy counts from the ledger: open changes + in-flight runs", async () => {
    const busy = await registerAgent({ id: "cap-busy", name: "busy" });
    const idle = await registerAgent({ id: "cap-idle2", name: "idle" });
    const taskId = await seedTask();

    const declared = await request("/v1/changes", {
      method: "POST",
      headers: agentHeaders(busy.token),
      body: JSON.stringify({
        taskId,
        agentId: busy.id,
        repoName: "cap-busy-repo",
        intent: "hold one open change",
        scope: { mode: "exclusive", paths: ["src/busy"] },
      }),
    });
    expect(declared.status).toBe(201);
    const changeId = ((await declared.json()) as { change: { id: string } }).change.id;

    // One in-flight run attributed to the agent, inserted directly: the
    // dispatch path would enqueue a real sandbox this test doesn't need.
    await queryD1(
      "INSERT INTO runs (id, task_id, repo_name, agent_id, status, goal, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      "cap-busy-run",
      taskId,
      "cap-busy-repo",
      busy.id,
      "running",
      "count me as busy",
      Date.now(),
    );

    const roster = async () => {
      const list = await request("/v1/agents?limit=200", { headers: adminHeaders() });
      expect(list.status).toBe(200);
      const { agents } = (await list.json()) as {
        agents: Array<{ id: string; activeLeases: number; activeRuns: number }>;
      };
      return agents;
    };

    // Holding: the open change counts as a lease, the running run as a run.
    const held = await roster();
    const busyRow = held.find((a) => a.id === "cap-busy");
    expect(busyRow?.activeLeases).toBe(1);
    expect(busyRow?.activeRuns).toBe(1);
    const idleRow = held.find((a) => a.id === "cap-idle2");
    expect(idleRow?.activeLeases).toBe(0);
    expect(idleRow?.activeRuns).toBe(0);

    // Releasing the change (status → abandoned, a terminal state) drains the
    // lease count back to zero — the counts track the ledger, live.
    const released = await request(`/v1/changes/${changeId}/release`, {
      method: "POST",
      headers: agentHeaders(busy.token),
    });
    expect(released.status).toBe(200);
    const after = (await roster()).find((a) => a.id === "cap-busy");
    expect(after?.activeLeases).toBe(0);
    expect(after?.activeRuns).toBe(1); // the run row is untouched by release
  });
});

describe("agent credentials — trust gate on promote", () => {
  async function validatedChangeAs(
    agent: { id: string; token: string },
    repoName: string,
  ): Promise<string> {
    const taskId = await seedTask();
    const declared = await request("/v1/changes", {
      method: "POST",
      headers: agentHeaders(agent.token),
      body: JSON.stringify({
        taskId,
        agentId: agent.id,
        repoName,
        intent: "ship it",
        scope: { mode: "exclusive", paths: ["src/ship"] } satisfies Scope,
      }),
    });
    expect(declared.status).toBe(201);
    const changeId = ((await declared.json()) as { change: { id: string } }).change.id;

    const pushed = await request(`/v1/changes/${changeId}/push`, {
      method: "POST",
      headers: agentHeaders(agent.token),
      body: JSON.stringify({
        headCommit: "9".repeat(40),
        changedPaths: ["src/ship/a.ts"],
      }),
    });
    expect(pushed.status).toBe(200);
    expect(((await pushed.json()) as { change: { status: string } }).change.status).toBe(
      "validated",
    );
    return changeId;
  }

  it("blocks a tier-0 agent from promoting its own validated change", async () => {
    const proposer = await registerAgent({ id: "cap-tier0", name: "proposer", trustTier: 0 });
    const changeId = await validatedChangeAs(proposer, "cap-promote-0");

    const res = await request(`/v1/changes/${changeId}/promote`, {
      method: "POST",
      headers: agentHeaders(proposer.token),
      body: JSON.stringify({ mergeCommit: "9".repeat(40), ref: "main" }),
    });
    expect(res.status).toBe(403);
    expect((await res.json()) as { code: string }).toMatchObject({
      code: "insufficient_trust",
    });
  });

  it("lets a trusted (tier-2) agent promote its own validated change", async () => {
    // Tier-2 = platform-runner tier: self-promotes after tier-0 review alone.
    const trusted = await registerAgent({ id: "cap-tier2", name: "trusted", trustTier: 2 });
    const changeId = await validatedChangeAs(trusted, "cap-promote-1");

    const res = await request(`/v1/changes/${changeId}/promote`, {
      method: "POST",
      headers: agentHeaders(trusted.token),
      body: JSON.stringify({ mergeCommit: "9".repeat(40), ref: "main" }),
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { change: { status: string } }).change.status).toBe("merged");
  });

  it("requires a second-party approval for a tier-1 agent's promote", async () => {
    // Tier-1 may promote ONLY with an approved review from a different
    // identity (conjunctive gate, Phase 3). Full approval flow lives in
    // reviews.test.ts; here we pin the blocked half.
    const proposer = await registerAgent({ id: "cap-tier1", name: "p1", trustTier: 1 });
    const changeId = await validatedChangeAs(proposer, "cap-promote-1b");

    const res = await request(`/v1/changes/${changeId}/promote`, {
      method: "POST",
      headers: agentHeaders(proposer.token),
      body: JSON.stringify({ mergeCommit: "9".repeat(40), ref: "main" }),
    });
    expect(res.status).toBe(409);
    expect((await res.json()) as { code: string }).toMatchObject({
      code: "needs_approval",
    });
  });

  it("still lets an admin promote regardless of tier", async () => {
    const proposer = await registerAgent({ id: "cap-tier0-admin", name: "p2", trustTier: 0 });
    const changeId = await validatedChangeAs(proposer, "cap-promote-admin");

    const res = await request(`/v1/changes/${changeId}/promote`, {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ mergeCommit: "9".repeat(40), ref: "main" }),
    });
    expect(res.status).toBe(200);
  });

  // ── authorize-merge: the same gate, asked BEFORE the caller's git merge ──
  // A refusal here means the target ref is never touched: trust and review
  // policy bind git itself instead of recording after the fact.

  it("authorize-merge refuses a tier-0 agent before any merge (insufficient_trust)", async () => {
    const proposer = await registerAgent({ id: "cap-authz-t0", name: "a0", trustTier: 0 });
    const changeId = await validatedChangeAs(proposer, "cap-authz-0");

    const res = await request(`/v1/changes/${changeId}/authorize-merge`, {
      method: "POST",
      headers: agentHeaders(proposer.token),
    });
    expect(res.status).toBe(403);
    expect((await res.json()) as { code: string }).toMatchObject({
      code: "insufficient_trust",
    });
  });

  it("authorize-merge refuses tier 1 without an approval (needs_approval)", async () => {
    const proposer = await registerAgent({ id: "cap-authz-t1", name: "a1", trustTier: 1 });
    const changeId = await validatedChangeAs(proposer, "cap-authz-1");

    const res = await request(`/v1/changes/${changeId}/authorize-merge`, {
      method: "POST",
      headers: agentHeaders(proposer.token),
    });
    expect(res.status).toBe(409);
    expect((await res.json()) as { code: string }).toMatchObject({ code: "needs_approval" });
  });

  it("authorize-merge clears tier 2 and admins", async () => {
    const trusted = await registerAgent({ id: "cap-authz-t2", name: "a2", trustTier: 2 });
    const changeId = await validatedChangeAs(trusted, "cap-authz-2");
    const ok = await request(`/v1/changes/${changeId}/authorize-merge`, {
      method: "POST",
      headers: agentHeaders(trusted.token),
    });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { allowed: boolean }).allowed).toBe(true);

    const proposer = await registerAgent({ id: "cap-authz-adm", name: "a0b", trustTier: 0 });
    const adminChange = await validatedChangeAs(proposer, "cap-authz-admin");
    const adminOk = await request(`/v1/changes/${adminChange}/authorize-merge`, {
      method: "POST",
      headers: adminHeaders(),
    });
    expect(adminOk.status).toBe(200);
  });
});
