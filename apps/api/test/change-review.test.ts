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

interface Review {
  id: string;
  changeId: string;
  tier: number;
  verdict: "pass" | "fail" | "review";
  signals: {
    tier: number;
    kind: string;
    verdict: string;
    changedFiles: number;
    inScope: number;
    outOfScope: string[];
    verifiable: boolean;
  };
  createdAt: number;
}

const authScope: Scope = { mode: "exclusive", paths: ["src/auth"] };

async function seedTask(goal = "review the pushed diff"): Promise<string> {
  const res = await request("/v1/tasks", {
    method: "POST",
    headers: adminHeaders(),
    body: JSON.stringify({ goal }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { task: { id: string } }).task.id;
}

/** Declare a change and return its id (admin by default). Unique repo per call. */
async function declare(opts: { repoName?: string; scope: Scope }): Promise<string> {
  const taskId = await seedTask();
  const repoName = opts.repoName ?? `review-${crypto.randomUUID().slice(0, 8)}`;
  const res = await request("/v1/changes", {
    method: "POST",
    ...post(
      { taskId, agentId: "agent-review", repoName, intent: "review me", scope: opts.scope },
      adminHeaders(),
    ),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { change: { id: string } }).change.id;
}

async function push(id: string, body: unknown) {
  const res = await request(`/v1/changes/${id}/push`, {
    method: "POST",
    ...post(body, adminHeaders()),
  });
  return {
    status: res.status,
    body: (await res.json()) as { change: { status: string }; review: Review },
  };
}

async function promote(id: string, body: unknown = {}) {
  const res = await request(`/v1/changes/${id}/promote`, {
    method: "POST",
    ...post(body, adminHeaders()),
  });
  return {
    status: res.status,
    body: (await res.json()) as {
      change: { status: string; ref: string; mergeCommit: string | null };
      mergeCommit: string | null;
      code?: string;
    },
  };
}

/** Magic-link sign-in (dev mode) for a fresh email. */
async function signIn(email: string): Promise<Record<string, string>> {
  const req = await request("/v1/auth/magic-link/request", {
    method: "POST",
    ...post({ email }),
  });
  const { code } = (await req.json()) as { code: string };
  const out = await request("/v1/auth/magic-link/verify", {
    method: "POST",
    ...post({ email, code }),
  });
  const cookie = (out.headers.get("set-cookie") ?? "").split(";")[0]!;
  return { cookie, "content-type": "application/json" };
}

describe("changes — tier-0 review on push", () => {
  it("records a passing review and exposes it on the change detail", async () => {
    const id = await declare({ scope: authScope });
    const { body } = await push(id, {
      headCommit: "a".repeat(40),
      changedPaths: ["src/auth/session.ts"],
    });

    expect(body.review.tier).toBe(0);
    expect(body.review.verdict).toBe("pass");
    expect(body.review.signals.kind).toBe("scope-verification");
    expect(body.review.signals.changedFiles).toBe(1);
    expect(body.review.signals.outOfScope).toEqual([]);

    const detail = await request(`/v1/changes/${id}`, { headers: adminHeaders() });
    const { reviews } = (await detail.json()) as { reviews: Review[] };
    expect(reviews).toHaveLength(1);
    expect(reviews[0]!.verdict).toBe("pass");

    const rows = await queryD1<{ verdict: string }>(
      "SELECT verdict FROM reviews WHERE change_id = ?",
      id,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.verdict).toBe("pass");
  });

  it("records a failing review when paths leave the scope", async () => {
    const id = await declare({ scope: authScope });
    const { body } = await push(id, {
      headCommit: "b".repeat(40),
      changedPaths: ["src/auth/a.ts", "src/billing/x.ts"],
    });
    expect(body.review.verdict).toBe("fail");
    expect(body.review.signals.outOfScope).toEqual(["src/billing/x.ts"]);
  });

  it("records a review verdict for unverifiable (symbol-only) scopes", async () => {
    const id = await declare({ scope: { mode: "exclusive", symbols: ["src/a.ts#foo"] } });
    const { body } = await push(id, {
      headCommit: "c".repeat(40),
      changedPaths: ["src/anything.ts"],
    });
    expect(body.change.status).toBe("pushed");
    expect(body.review.verdict).toBe("review");
    expect(body.review.signals.verifiable).toBe(false);
  });
});

describe("changes — promotion is review-gated", () => {
  it("promotes a validated change, records the merge, and releases the lease", async () => {
    const id = await declare({ scope: authScope });
    await push(id, { headCommit: "d".repeat(40), changedPaths: ["src/auth/x.ts"] });

    const merged = "e".repeat(40);
    const { status, body } = await promote(id, { mergeCommit: merged, ref: "main" });
    expect(status).toBe(200);
    expect(body.change.status).toBe("merged");
    expect(body.change.ref).toBe("main");
    expect(body.mergeCommit).toBe(merged);

    const rows = await queryD1<{ status: string; merged_commit: string }>(
      "SELECT status, merged_commit FROM changes WHERE id = ?",
      id,
    );
    expect(rows[0]).toMatchObject({ status: "merged", merged_commit: merged });

    // Promotion releases the lease, so no write token can be minted afterwards.
    const token = await request(`/v1/changes/${id}/token`, {
      method: "POST",
      headers: adminHeaders(),
    });
    expect(token.status).toBe(409);
  });

  it("falls back to the head commit when no merge commit is supplied", async () => {
    const id = await declare({ scope: authScope });
    const head = "f".repeat(40);
    await push(id, { headCommit: head, changedPaths: ["src/auth/x.ts"] });
    const { body } = await promote(id);
    expect(body.mergeCommit).toBe(head);
  });

  it("refuses to promote a conflicted change", async () => {
    const id = await declare({ scope: authScope });
    await push(id, { headCommit: "1".repeat(40), changedPaths: ["src/billing/x.ts"] });
    const { status, body } = await promote(id);
    expect(status).toBe(409);
    expect(body.code).toBe("conflicted");
  });

  it("refuses to promote an unverifiable change that needs review", async () => {
    const id = await declare({ scope: { mode: "exclusive", symbols: ["src/a.ts#foo"] } });
    await push(id, { headCommit: "2".repeat(40), changedPaths: ["src/anything.ts"] });
    const { status, body } = await promote(id);
    expect(status).toBe(409);
    expect(body.code).toBe("needs_review");
  });

  it("refuses to promote a change with no validated push", async () => {
    const id = await declare({ scope: authScope });
    const { status, body } = await promote(id);
    expect(status).toBe(409);
    expect(body.code).toBe("not_validated");
  });

  it("is idempotent once merged — the first merge wins", async () => {
    const id = await declare({ scope: authScope });
    await push(id, { headCommit: "3".repeat(40), changedPaths: ["src/auth/y.ts"] });
    await promote(id, { mergeCommit: "4".repeat(40) });
    const again = await promote(id, { mergeCommit: "5".repeat(40) });
    expect(again.status).toBe(200);
    expect(again.body.mergeCommit).toBe("4".repeat(40));
  });

  it("requires auth and ownership", async () => {
    const id = await declare({ scope: authScope });
    await push(id, { headCommit: "6".repeat(40), changedPaths: ["src/auth/z.ts"] });

    const noAuth = await request(`/v1/changes/${id}/promote`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(noAuth.status).toBe(401);

    const intruder = await signIn(`promote-intruder-${crypto.randomUUID()}@example.com`);
    const denied = await request(`/v1/changes/${id}/promote`, {
      method: "POST",
      ...post({}, intruder),
    });
    expect(denied.status).toBe(403);
    expect(((await denied.json()) as { code: string }).code).toBe("not_owner");
  });

  it("returns 404 for an unknown change", async () => {
    const { status } = await promote("00000000-0000-0000-0000-000000000000");
    expect(status).toBe(404);
  });
});
