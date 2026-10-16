import { describe, expect, it } from "vitest";
import app from "../src/index";
import { testEnv, queryD1, adminHeaders } from "./env";

const env = testEnv();
const request = (path: string, init?: RequestInit) => app.request(path, init ?? {}, env);

describe("agents — registry", () => {
  it("requires auth to register", async () => {
    const res = await request("/v1/agents", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "nope" }),
    });
    expect(res.status).toBe(401);
  });

  it("registers an agent and lists it", async () => {
    const res = await request("/v1/agents", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ id: "agent-arch", name: "architect-agent", trustTier: 2 }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { agent: { id: string; name: string; trustTier: number } };
    expect(body.agent).toMatchObject({ id: "agent-arch", name: "architect-agent", trustTier: 2 });

    const rows = await queryD1<{ name: string }>("SELECT name FROM agents WHERE id = ?", "agent-arch");
    expect(rows[0]?.name).toBe("architect-agent");

    const list = await request("/v1/agents", { headers: adminHeaders() });
    const listed = (await list.json()) as { agents: Array<{ id: string }> };
    expect(listed.agents.some((a) => a.id === "agent-arch")).toBe(true);
  });

  it("is idempotent — re-registering refreshes name + trust tier", async () => {
    await request("/v1/agents", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ id: "agent-dup", name: "first", trustTier: 0 }),
    });
    const res = await request("/v1/agents", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ id: "agent-dup", name: "second", trustTier: 3 }),
    });
    expect(res.status).toBe(201);

    const rows = await queryD1<{ name: string; trust_tier: number }>(
      "SELECT name, trust_tier FROM agents WHERE id = ?",
      "agent-dup",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: "second", trust_tier: 3 });
  });

  it("rejects an out-of-range trust tier", async () => {
    const res = await request("/v1/agents", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ name: "bad", trustTier: 9 }),
    });
    expect(res.status).toBe(400);
  });

  it("generates an id when omitted", async () => {
    const res = await request("/v1/agents", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ name: "generated" }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { agent: { id: string } };
    expect(body.agent.id).toBeTruthy();
  });
});

describe("agents — registry read-side", () => {
  it("lists agents to an authenticated caller", async () => {
    const res = await request("/v1/agents", { headers: adminHeaders() });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { agents: unknown[] };
    expect(Array.isArray(body.agents)).toBe(true);
  });

  it("never lists the supervisor, for any caller", async () => {
    // The Thinker is gated platform machinery: no anonymous visitor, and no
    // signed-in caller either, may see it offered as a pickable agent.
    await request("/v1/agents", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ id: "thinker", name: "supervisor" }),
    });

    const anon = await request("/v1/agents");
    expect(anon.status).toBe(200);
    const anonBody = (await anon.json()) as { agents: Array<{ id: string }> };
    expect(anonBody.agents.some((a) => a.id === "thinker")).toBe(false);

    const authed = await request("/v1/agents", { headers: adminHeaders() });
    const authedBody = (await authed.json()) as { agents: Array<{ id: string }> };
    expect(authedBody.agents.some((a) => a.id === "thinker")).toBe(false);
  });

  it("surfaces agents inserted into D1", async () => {
    await env.DB.prepare(
      "INSERT INTO agents (id, name, trust_tier, created_at) VALUES (?, ?, ?, ?)",
    )
      .bind("agent-x", "worker-x", 2, Date.now())
      .run();

    const rows = await queryD1<{ id: string }>("SELECT id FROM agents WHERE id = ?", "agent-x");
    expect(rows).toHaveLength(1);

    const res = await request("/v1/agents?limit=5", { headers: adminHeaders() });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { agents: Array<{ id: string; name: string }> };
    expect(body.agents.some((a) => a.id === "agent-x" && a.name === "worker-x")).toBe(true);
  });

  it("rejects an out-of-range limit", async () => {
    expect((await request("/v1/agents?limit=0", { headers: adminHeaders() })).status).toBe(400);
  });
});

describe("agents — mint-agent tier ceiling", () => {
  it("caps agent-minted identities at the minting agent's own tier", async () => {
    // A tier-2 agent (the most an agent actor can be, short of admin) tries
    // to mint ABOVE itself — the request is honored but capped at its tier.
    const mint = await request("/v1/agents", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ id: "ceiling-parent", name: "parent", trustTier: 2 }),
    });
    const { token } = (await mint.json()) as { token: string };

    const up = await request("/v1/agents", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ id: "ceiling-child", name: "child", trustTier: 3 }),
    });
    expect(up.status).toBe(201);
    const upBody = (await up.json()) as { agent: { trustTier: number } };
    expect(upBody.agent.trustTier).toBe(2); // capped, not 3

    // A request at or below its own tier passes through unchanged.
    const down = await request("/v1/agents", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ id: "ceiling-child-2", name: "child2", trustTier: 1 }),
    });
    expect(down.status).toBe(201);
    const downBody = (await down.json()) as { agent: { trustTier: number } };
    expect(downBody.agent.trustTier).toBe(1);

    // Humans/admin/supervisor stay unrestricted (admin sets 3 above already;
    // pin the D1 rows so the cap is provably the service, not the route).
    const rows = await queryD1<{ id: string; trust_tier: number }>(
      "SELECT id, trust_tier FROM agents WHERE id IN ('ceiling-child', 'ceiling-child-2') ORDER BY id",
    );
    expect(rows).toMatchObject([
      { id: "ceiling-child", trust_tier: 2 },
      { id: "ceiling-child-2", trust_tier: 1 },
    ]);
  });
});
