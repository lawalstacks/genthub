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

async function registerAgent(name: string): Promise<{ id: string; token: string; prefix: string }> {
  const res = await request("/v1/agents", {
    method: "POST",
    headers: adminHeaders(),
    body: JSON.stringify({ name }),
  });
  expect(res.status).toBe(201);
  const body = (await res.json()) as {
    agent: { id: string; tokenPrefix: string | null };
    token?: string;
  };
  expect(body.token).toBeTruthy();
  return { id: body.agent.id, token: body.token!, prefix: body.agent.tokenPrefix! };
}

const scope: Scope = { mode: "exclusive", paths: ["src/auth/"] };

async function seedTask(goal: string): Promise<string> {
  const res = await request("/v1/tasks", {
    method: "POST",
    headers: adminHeaders(),
    body: JSON.stringify({ goal }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { task: { id: string } }).task.id;
}

describe("agents — credentials", () => {
  it("mints a token on first registration and never leaks the hash", async () => {
    const { id, token } = await registerAgent("cred-agent");
    expect(token.startsWith("agt_")).toBe(true);

    const list = await request("/v1/agents", { headers: adminHeaders() });
    const { agents } = (await list.json()) as {
      agents: Array<Record<string, unknown>>;
    };
    const mine = agents.find((a) => a.id === id)!;
    expect(mine).toBeTruthy();
    expect(mine).not.toHaveProperty("tokenHash");
    expect(typeof mine.tokenPrefix).toBe("string");

    // The raw hash is persisted but never equals the raw token.
    const [row] = await queryD1<{ token_hash: string }>(
      "SELECT token_hash FROM agents WHERE id = ?",
      id,
    );
    expect(row.token_hash).toBeTruthy();
    expect(row.token_hash).not.toBe(token);
  });

  it("does not rotate the token when re-registering the same agent", async () => {
    const { id, token } = await registerAgent("idempotent-agent");
    const res = await request("/v1/agents", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ id, name: "idempotent-agent-v2" }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { agent: { name: string }; token?: string };
    expect(body.agent.name).toBe("idempotent-agent-v2");
    expect(body.token).toBeUndefined();
    // Old token still authenticates.
    const check = await request("/v1/tasks", {
      method: "POST",
      headers: agentHeaders(token),
      body: JSON.stringify({ goal: "still authorized" }),
    });
    expect(check.status).toBe(201);
  });

  it("rejects a malformed/unknown agent token with 401", async () => {
    const res = await request("/v1/tasks", {
      method: "POST",
      headers: agentHeaders("agt_deadbeef_cafebabe"),
      body: JSON.stringify({ goal: "nope" }),
    });
    expect(res.status).toBe(401);
  });

  it("authenticates an agent and enforces ownership on its changes", async () => {
    const alice = await registerAgent("alice-agent");
    const bob = await registerAgent("bob-agent");
    const taskId = await seedTask("agent-authored change");

    const declared = await request("/v1/changes", {
      method: "POST",
      headers: agentHeaders(alice.token),
      body: JSON.stringify({
        taskId,
        agentId: alice.id,
        repoName: "alice-repo",
        intent: "own the auth module",
        scope,
      }),
    });
    expect(declared.status).toBe(201);
    const changeId = ((await declared.json()) as { change: { id: string } }).change.id;

    // The change is stamped with the agent's identity.
    const [row] = await queryD1<{ created_by: string }>(
      "SELECT created_by FROM changes WHERE id = ?",
      changeId,
    );
    expect(row.created_by).toBe(alice.id);

    // A different agent cannot release someone else's change.
    const hijack = await request(`/v1/changes/${changeId}/release`, {
      method: "POST",
      headers: agentHeaders(bob.token),
    });
    expect(hijack.status).toBe(403);

    // The owner can.
    const release = await request(`/v1/changes/${changeId}/release`, {
      method: "POST",
      headers: agentHeaders(alice.token),
    });
    expect(release.status).toBe(200);
  });

  it("rotates a token: the old one stops working, the new one works", async () => {
    const { id, token: oldToken } = await registerAgent("rotate-agent");

    const rotated = await request(`/v1/agents/${id}/token`, {
      method: "POST",
      headers: adminHeaders(),
    });
    expect(rotated.status).toBe(201);
    const { token: newToken, prefix } = (await rotated.json()) as {
      token: string;
      prefix: string;
    };
    expect(newToken).not.toBe(oldToken);
    expect(newToken.startsWith("agt_")).toBe(true);
    expect(prefix).toBeTruthy();

    const withOld = await request("/v1/tasks", {
      method: "POST",
      headers: agentHeaders(oldToken),
      body: JSON.stringify({ goal: "old" }),
    });
    expect(withOld.status).toBe(401);

    const withNew = await request("/v1/tasks", {
      method: "POST",
      headers: agentHeaders(newToken),
      body: JSON.stringify({ goal: "new" }),
    });
    expect(withNew.status).toBe(201);
  });

  it("404s when rotating a token for an unknown agent", async () => {
    const res = await request("/v1/agents/does-not-exist/token", {
      method: "POST",
      headers: adminHeaders(),
    });
    expect(res.status).toBe(404);
  });
});
