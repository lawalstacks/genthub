import { describe, expect, it } from "vitest";
import app from "../src/index";
import type { Scope } from "@genthub/contracts";
import { adminHeaders, testEnv } from "./env";

const env = testEnv();
const request = (path: string, init?: RequestInit) => app.request(path, init ?? {}, env);

const post = (body: unknown, extra?: Record<string, string>): RequestInit => ({
  headers: { "content-type": "application/json", ...extra },
  body: JSON.stringify(body),
});

const scope: Scope = { mode: "exclusive", paths: ["src/auth"] };

async function seedTask(): Promise<string> {
  const res = await request("/v1/tasks", {
    method: "POST",
    headers: adminHeaders(),
    body: JSON.stringify({ goal: "mint a scoped token" }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { task: { id: string } }).task.id;
}

/** Create a repo and lease a change against it. Returns the change + repo. */
async function leasedChange(headers = adminHeaders()) {
  const repo = `tok-${crypto.randomUUID().slice(0, 8)}`;
  const created = await request("/v1/repos", {
    method: "POST",
    headers: adminHeaders(),
    body: JSON.stringify({ name: repo }),
  });
  expect(created.status).toBe(201);

  const taskId = await seedTask();
  const res = await request("/v1/changes", {
    method: "POST",
    ...post(
      {
        taskId,
        agentId: "agent-tok",
        repoName: repo,
        intent: "mint a token for the fork",
        scope,
      },
      headers,
    ),
  });
  expect(res.status).toBe(201);
  const change = (await res.json()) as { change: { id: string; status: string } };
  return { id: change.change.id, repo, status: change.change.status };
}

async function mint(id: string, headers = adminHeaders()) {
  const res = await request(`/v1/changes/${id}/token`, { method: "POST", headers });
  return { res, body: (await res.json()) as Record<string, unknown> };
}

/** Magic-link sign-in (dev mode) for a fresh email. */
async function signIn(email: string): Promise<Record<string, string>> {
  const req = await request("/v1/auth/magic-link/request", { method: "POST", ...post({ email }) });
  const { code } = (await req.json()) as { code: string };
  const out = await request("/v1/auth/magic-link/verify", {
    method: "POST",
    ...post({ email, code }),
  });
  return { cookie: (out.headers.get("set-cookie") ?? "").split(";")[0]!, "content-type": "application/json" };
}

describe("changes — lease-gated write tokens", () => {
  it("requires auth to mint", async () => {
    const res = await request("/v1/changes/whatever/token", { method: "POST" });
    expect(res.status).toBe(401);
  });

  it("mints a scoped write token whose TTL cannot outlive the lease", async () => {
    const { id, repo, status } = await leasedChange();
    expect(status).toBe("leased");

    const { res, body } = await mint(id);
    expect(res.status).toBe(200);
    expect(body.repo).toBe(repo);
    expect(body.scope).toBe("write");
    expect(body.token).toBe(`tok-${repo}-write`);
    expect(body.ttlSeconds as number).toBeGreaterThanOrEqual(60);
    expect(body.ttlSeconds as number).toBeLessThanOrEqual(86_400);
    // The token expires no later than the lease it was issued against.
    expect(new Date(body.expiresAt as string).getTime()).toBeLessThanOrEqual(
      (body.leaseExpiresAt as number) + 1000,
    );
  });

  it("refuses to mint once the lease is released", async () => {
    const { id } = await leasedChange();

    const release = await request(`/v1/changes/${id}/release`, {
      method: "POST",
      headers: adminHeaders(),
    });
    expect(release.status).toBe(200);

    const { res, body } = await mint(id);
    expect(res.status).toBe(409);
    expect(body.code).toBe("not_leased");
  });

  it("returns 404 for an unknown change", async () => {
    const { res } = await mint("00000000-0000-0000-0000-000000000000");
    expect(res.status).toBe(404);
  });

  it("forbids minting by anyone but the declaring owner", async () => {
    // Created by admin (no owner); a signed-in human is still not the owner.
    const { id } = await leasedChange();
    const user = await signIn(`mint-${Date.now()}@example.com`);
    const { res, body } = await mint(id, user);
    expect(res.status).toBe(403);
    expect(body.code).toBe("not_owner");
  });
});
