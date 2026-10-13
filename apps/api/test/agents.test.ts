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

    const list = await request("/v1/agents");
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
  it("lists agents publicly", async () => {
    const res = await request("/v1/agents");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { agents: unknown[] };
    expect(Array.isArray(body.agents)).toBe(true);
  });

  it("surfaces agents inserted into D1", async () => {
    await env.DB.prepare(
      "INSERT INTO agents (id, name, trust_tier, created_at) VALUES (?, ?, ?, ?)",
    )
      .bind("agent-x", "worker-x", 2, Date.now())
      .run();

    const rows = await queryD1<{ id: string }>("SELECT id FROM agents WHERE id = ?", "agent-x");
    expect(rows).toHaveLength(1);

    const res = await request("/v1/agents?limit=5");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { agents: Array<{ id: string; name: string }> };
    expect(body.agents.some((a) => a.id === "agent-x" && a.name === "worker-x")).toBe(true);
  });

  it("rejects an out-of-range limit", async () => {
    expect((await request("/v1/agents?limit=0")).status).toBe(400);
  });
});
