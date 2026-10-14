import { describe, expect, it } from "vitest";
import app from "../src/index";
import type { Scope } from "@genthub/contracts";
import { adminHeaders, queryD1, testEnv } from "./env";

const env = testEnv();
const request = (path: string, init?: RequestInit) => app.request(path, init ?? {}, env);

const post = (body: unknown, extra?: Record<string, string>): RequestInit => ({
  headers: { "content-type": "application/json", ...extra },
  body: JSON.stringify(body),
});

async function seedTask(goal = "validate pushed diffs"): Promise<string> {
  const res = await request("/v1/tasks", {
    method: "POST",
    headers: adminHeaders(),
    body: JSON.stringify({ goal }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { task: { id: string } }).task.id;
}

/** Declare a change and return its id (admin by default). */
async function declare(
  opts: { repoName?: string; scope: Scope; agentId?: string; headers?: Record<string, string> },
): Promise<{ id: string; status: string; scope: Scope }> {
  const taskId = await seedTask();
  const headers = opts.headers ?? adminHeaders();
  // Unique repo per declare so the coordinator's 60s leases never collide in-suite.
  const repoName = opts.repoName ?? `push-${crypto.randomUUID().slice(0, 8)}`;
  const res = await request("/v1/changes", {
    method: "POST",
    ...post(
      {
        taskId,
        agentId: opts.agentId ?? "agent-push",
        repoName,
        intent: "push some work",
        scope: opts.scope,
      },
      headers,
    ),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { change: { id: string; status: string; scope: Scope } }).change;
}

async function push(id: string, body: unknown, headers = adminHeaders()) {
  const res = await request(`/v1/changes/${id}/push`, { method: "POST", ...post(body, headers) });
  return { res, body: (await res.json()) as PushResult };
}

interface PushResult {
  change: { id: string; status: string; headCommit: string | null; scope: Scope };
  validation: {
    verified: boolean;
    source: "declared" | "artifacts";
    changedPaths: string[];
    inScope: string[];
    outOfScope: string[];
  };
}

/** Magic-link sign-in (dev mode) for a fresh email. */
async function signIn(email: string): Promise<Record<string, string>> {
  const req = await request("/v1/auth/magic-link/request", { method: "POST", ...post({ email }) });
  const { code } = (await req.json()) as { code: string };
  const out = await request("/v1/auth/magic-link/verify", {
    method: "POST",
    ...post({ email, code }),
  });
  const cookie = (out.headers.get("set-cookie") ?? "").split(";")[0]!;
  return { cookie, "content-type": "application/json" };
}

const authScope: Scope = { mode: "exclusive", paths: ["src/auth"] };

describe("changes — push-time diff validation", () => {
  it("requires auth to push", async () => {
    const res = await request("/v1/changes/whatever/push", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ headCommit: "deadbeef" }),
    });
    expect(res.status).toBe(401);
  });

  it("marks a change validated when the diff stays inside the lease", async () => {
    const change = await declare({ scope: authScope });
    const { res, body } = await push(change.id, {
      headCommit: "a".repeat(40),
      changedPaths: ["src/auth/session.ts", "src/auth/token.ts"],
    });

    expect(res.status).toBe(200);
    expect(body.change.status).toBe("validated");
    expect(body.change.headCommit).toBe("a".repeat(40));
    expect(body.validation.outOfScope).toEqual([]);
    expect(body.validation.verified).toBe(true);
    expect(body.validation.source).toBe("declared");

    const rows = await queryD1<{ status: string; head_commit: string }>(
      "SELECT status, head_commit FROM changes WHERE id = ?",
      change.id,
    );
    expect(rows[0]).toMatchObject({ status: "validated", head_commit: "a".repeat(40) });
  });

  it("marks a change conflicted and names the offending paths", async () => {
    const change = await declare({ scope: authScope });
    const { body } = await push(change.id, {
      headCommit: "b".repeat(40),
      changedPaths: ["src/auth/a.ts", "src/billing/charge.ts", "docs/readme.md"],
    });

    expect(body.change.status).toBe("conflicted");
    expect(body.validation.outOfScope).toEqual(["src/billing/charge.ts", "docs/readme.md"]);
    expect(body.validation.inScope).toEqual(["src/auth/a.ts"]);
  });

  it("validates region-only scopes by file", async () => {
    const change = await declare({
      scope: { mode: "shared", regions: [{ file: "src/lib.ts", start: 1, end: 40 }] },
    });
    const { body } = await push(change.id, {
      headCommit: "c".repeat(40),
      changedPaths: ["src/lib.ts", "src/other.ts"],
    });
    expect(body.change.status).toBe("conflicted");
    expect(body.validation.outOfScope).toEqual(["src/other.ts"]);
  });

  it("records pushed (unverifiable) for symbol-only scopes", async () => {
    const change = await declare({
      scope: { mode: "exclusive", symbols: ["src/a.ts#foo"] },
    });
    const { body } = await push(change.id, {
      headCommit: "d".repeat(40),
      changedPaths: ["src/anything.ts"],
    });
    expect(body.change.status).toBe("pushed");
    expect(body.validation.verified).toBe(false);
    expect(body.validation.outOfScope).toEqual([]);
  });

  it("computes changed paths from Artifacts when none are supplied", async () => {
    // Ensure the repo exists so the Artifacts read path resolves (fake returns no objects).
    const created = await request("/v1/repos", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ name: "push-fallback-repo" }),
    });
    expect([201, 409]).toContain(created.status);

    const change = await declare({ repoName: "push-fallback-repo", scope: authScope });
    const { body } = await push(change.id, { headCommit: "e".repeat(40) });
    expect(body.validation.source).toBe("artifacts");
    expect(body.validation.changedPaths).toEqual([]);
    expect(body.change.status).toBe("validated");
  });

  it("returns 404 for an unknown change", async () => {
    const res = await request("/v1/changes/00000000-0000-0000-0000-000000000000/push", {
      method: "POST",
      ...post({ headCommit: "f".repeat(40) }),
      headers: adminHeaders(),
    });
    expect(res.status).toBe(404);
  });

  it("forbids a push by anyone but the declaring owner", async () => {
    const owner = await signIn(`owner-${Date.now()}@example.com`);
    const change = await declare({ repoName: "push-repo", scope: authScope, headers: owner });

    // Owner can push.
    const ok = await push(change.id, { headCommit: "1".repeat(40), changedPaths: ["src/auth/x.ts"] }, owner);
    expect(ok.res.status).toBe(200);

    // A different signed-in user cannot.
    const intruder = await signIn(`intruder-${Date.now()}@example.com`);
    const denied = await push(
      change.id,
      { headCommit: "2".repeat(40), changedPaths: ["src/auth/x.ts"] },
      intruder,
    );
    expect(denied.res.status).toBe(403);
    expect((denied.body as unknown as { code: string }).code).toBe("not_owner");
  });
});
