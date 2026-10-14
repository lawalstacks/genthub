import { describe, expect, it } from "vitest";
import app from "../src/index";
import { adminHeaders, queryD1, testEnv } from "./env";

const env = testEnv();
const request = (path: string, init?: RequestInit) => app.request(path, init ?? {}, env);

/** Headers + JSON body for POSTs (body must live in RequestInit, not headers). */
const post = (body: unknown, extra?: Record<string, string>): RequestInit => ({
  headers: { "content-type": "application/json", ...extra },
  body: JSON.stringify(body),
});

/** Request a magic-link code and return the response + parsed body. */
async function requestCode(email: string) {
  const res = await request("/v1/auth/magic-link/request", {
    method: "POST",
    ...post({ email }),
  });
  return { res, body: (await res.json()) as { ok?: boolean; mode?: string; code?: string; error?: string } };
}

/** Full sign-in dance for a fresh email: request (dev-mode) -> verify -> cookie. */
async function signIn(email: string): Promise<{ cookie: string; user: { id: string; handle: string; email: string } }> {
  const { res, body } = await requestCode(email);
  expect(res.status).toBe(200);
  expect(body.mode).toBe("dev");
  expect(body.code).toMatch(/^\d{6}$/);
  const out = await request("/v1/auth/magic-link/verify", {
    method: "POST",
    ...post({ email, code: body.code }),
  });
  expect(out.status).toBe(200);
  const cookie = out.headers.get("set-cookie") ?? "";
  expect(cookie).toContain("gh_session=");
  const payload = (await out.json()) as { user: { id: string; handle: string; email: string } };
  return { cookie, user: payload.user };
}

const authCookie = (setCookie: string) => ({ cookie: setCookie.split(";")[0]!, "content-type": "application/json" });

async function seedTask(goal = "seed task"): Promise<string> {
  const res = await request("/v1/tasks", {
    method: "POST",
    headers: adminHeaders(),
    body: JSON.stringify({ goal }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { task: { id: string } }).task.id;
}

async function registerAgent(id: string, name: string, headers: Record<string, string>) {
  return request("/v1/agents", {
    method: "POST",
    headers,
    body: JSON.stringify({ id, name }),
  });
}

const scope = { mode: "exclusive", paths: ["src/auth/"] };

async function declare(change: { taskId: string; agentId: string; repoName: string }, headers: Record<string, string>) {
  return request("/v1/changes", {
    method: "POST",
    headers,
    body: JSON.stringify({ ...change, intent: "lock auth module", scope }),
  });
}

describe("auth — anonymous session", () => {
  it("exposes a public session endpoint with provider flags", async () => {
    const res = await request("/v1/session");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { user: unknown; providers: { magicLink: boolean; github: boolean } };
    expect(body.user).toBeNull();
    expect(body.providers.magicLink).toBe(true); // SESSION_SECRET is configured in tests
    expect(body.providers.github).toBe(false); // no OAuth creds in tests
  });
});

describe("auth — magic-link flow (dev mode, no email service in tests)", () => {
  it("issues a 6-digit code in dev mode", async () => {
    const { res, body } = await requestCode("first@example.com");
    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.mode).toBe("dev");
    expect(body.code).toMatch(/^\d{6}$/);
  });

  it("rate-limits repeated requests for the same email", async () => {
    const email = "ratelimit@example.com";
    await requestCode(email);
    const { res, body } = await requestCode(email);
    expect(res.status).toBe(429);
    expect(body.error).toBe("a code was just sent — try again shortly");
  });

  it("verifies the code, creates the user, and sets a session cookie", async () => {
    const { cookie, user } = await signIn("alice@example.com");
    expect(user.handle).toBe("alice");
    expect(cookie).toContain("gh_session=");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
  });

  it("rejects an invalid code", async () => {
    const email = "badcode@example.com";
    await requestCode(email);
    const res = await request("/v1/auth/magic-link/verify", {
      method: "POST",
      ...post({ email, code: "000000" }),
    });
    expect(res.status).toBe(401);
  });

  it("returns the signed-in user for a valid session cookie", async () => {
    const { cookie } = await signIn("session@example.com");
    const res = await request("/v1/session", { headers: authCookie(cookie) });
    const body = (await res.json()) as { user: { email: string } | null };
    expect(body.user?.email).toBe("session@example.com");
  });

  it("signs out by clearing the session cookie", async () => {
    const { cookie } = await signIn("logout@example.com");
    const res = await request("/v1/auth/logout", { method: "POST", headers: authCookie(cookie) });
    expect(res.status).toBe(200);
    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("gh_session=");
    expect(setCookie).toContain("Max-Age=0");
    // A browser honoring Max-Age=0 stops sending the cookie — the server then
    // sees an anonymous session (stateless cookies can't be revoked server-side).
    const after = await request("/v1/session");
    const body = (await after.json()) as { user: unknown };
    expect(body.user).toBeNull();
  });
});

describe("auth — acting as a signed-in user", () => {
  it("stamps the session user as creator of the task", async () => {
    const { cookie, user } = await signIn("stamper@example.com");
    const res = await request("/v1/tasks", {
      method: "POST",
      headers: authCookie(cookie),
      body: JSON.stringify({ goal: "stamped by user" }),
    });
    expect(res.status).toBe(201);
    const task = ((await res.json()) as { task: { id: string } }).task;
    const rows = await queryD1<{ created_by: string }>("SELECT created_by FROM tasks WHERE id = ?", task.id);
    expect(rows[0]?.created_by).toBe(user.id);
  });
});

describe("auth — ownership (playground rules)", () => {
  it("prevents re-registering an agent owned by another user", async () => {
    const alice = await signIn("owner-alice@example.com");
    const bob = await signIn("owner-bob@example.com");
    expect((await registerAgent("agent-alice", "alice's agent", authCookie(alice.cookie))).status).toBe(201);

    const takeover = await registerAgent("agent-alice", "stolen", authCookie(bob.cookie));
    expect(takeover.status).toBe(403);
    const body = (await takeover.json()) as { code?: string };
    expect(body.code).toBe("not_owner");

    // Owner can still refresh their own agent.
    expect((await registerAgent("agent-alice", "alice's agent v2", authCookie(alice.cookie))).status).toBe(201);
  });

  it("protects workspace-seeded agents (created by admin) from user takeover", async () => {
    const bob = await signIn("workspace-bob@example.com");
    expect((await registerAgent("demo-agent", "demo agent", adminHeaders())).status).toBe(201);
    const res = await registerAgent("demo-agent", "hijacked", authCookie(bob.cookie));
    expect(res.status).toBe(403);
  });

  it("blocks releasing a change a user doesn't own", async () => {
    const taskId = await seedTask();
    const alice = await signIn("release-alice@example.com");
    const bob = await signIn("release-bob@example.com");
    const created = await declare(
      { taskId, agentId: "agent-alice", repoName: "alice-work" },
      authCookie(alice.cookie),
    );
    expect(created.status).toBe(201);
    const changeId = ((await created.json()) as { change: { id: string } }).change.id;

    const wrong = await request(`/v1/changes/${changeId}/release`, {
      method: "POST",
      headers: authCookie(bob.cookie),
    });
    expect(wrong.status).toBe(403);

    const own = await request(`/v1/changes/${changeId}/release`, {
      method: "POST",
      headers: authCookie(alice.cookie),
    });
    expect(own.status).toBe(200);
  });

  it("mints write tokens only for owned repos; read tokens stay public", async () => {
    const alice = await signIn("repo-alice@example.com");
    const bob = await signIn("repo-bob@example.com");
    const created = await request("/v1/repos", {
      method: "POST",
      headers: authCookie(alice.cookie),
      body: JSON.stringify({ name: "alice-repo", description: "alice's repo" }),
    });
    expect(created.status).toBe(201);

    const mint = (scope: "read" | "write") =>
      request("/v1/repos/alice-repo/tokens", {
        method: "POST",
        headers: authCookie(bob.cookie),
        body: JSON.stringify({ scope, ttl: 600 }),
      });

    expect((await mint("write")).status).toBe(403);
    expect((await mint("read")).status).toBe(201);
    // Admin break-glass can still mint write tokens.
    const adminMint = await request("/v1/repos/alice-repo/tokens", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ scope: "write", ttl: 600 }),
    });
    expect(adminMint.status).toBe(201);
  });

  it("lets the actor's writes be gated without a session when using the legacy admin token", async () => {
    // Sanity: admin token still works for mutations (break-glass preserved).
    const res = await request("/v1/tasks", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ goal: "admin task" }),
    });
    expect(res.status).toBe(201);
  });
});