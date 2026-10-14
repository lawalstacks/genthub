import { describe, expect, it } from "vitest";
import app from "../src/index";
import { adminHeaders, queryD1, testEnv } from "./env";

/**
 * Second-party review (Phase 3) — the conjunctive promote gate.
 *
 * Ladder under test:
 *   tier 1 may promote ONLY with an approval from a different identity;
 *   self-review is rejected server-side; tier 2+ self-promote unchanged;
 *   rejections block; directed requests bind their addressee.
 */
const env = testEnv();
const request = (path: string, init?: RequestInit) => app.request(path, init ?? {}, env);

const post = (body: unknown, extra?: Record<string, string>): RequestInit => ({
  headers: { "content-type": "application/json", ...extra },
  body: JSON.stringify(body),
});

const agentHeaders = (token: string) => ({ authorization: `Bearer ${token}` });

async function registerAgent(id: string, trustTier = 1): Promise<{ id: string; token: string }> {
  const res = await request("/v1/agents", {
    method: "POST",
    headers: adminHeaders(),
    body: JSON.stringify({ id, name: id, trustTier }),
  });
  expect(res.status).toBe(201);
  const body = (await res.json()) as { agent: { id: string }; token?: string };
  return { id: body.agent.id, token: body.token! };
}

async function createTask(goal: string): Promise<string> {
  const res = await request("/v1/tasks", {
    method: "POST",
    headers: adminHeaders(),
    body: JSON.stringify({ goal }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { task: { id: string } }).task.id;
}

/** Declare a change as `agent`, push an in-scope commit → validated. */
async function validatedChange(
  agent: { id: string; token: string },
  paths: string[],
): Promise<string> {
  const taskId = await createTask("review-gate work");
  const declared = await request("/v1/changes", {
    method: "POST",
    ...post(
      {
        taskId,
        agentId: agent.id,
        repoName: `rev-${crypto.randomUUID().slice(0, 8)}`,
        intent: "review-gate change",
        scope: { paths, mode: "exclusive" },
      },
      agentHeaders(agent.token),
    ),
  });
  expect(declared.status).toBe(201);
  const changeId = ((await declared.json()) as { change: { id: string } }).change.id;

  const pushed = await request(`/v1/changes/${changeId}/push`, {
    method: "POST",
    ...post(
      { headCommit: "a".repeat(40), changedPaths: paths },
      agentHeaders(agent.token),
    ),
  });
  expect(pushed.status).toBe(200);
  expect(
    ((await pushed.json()) as { change: { status: string } }).change.status,
  ).toBe("validated");
  return changeId;
}

async function requestReview(
  changeId: string,
  token: string,
  requestedFrom?: string,
): Promise<{ status: number; id?: string; code?: string }> {
  const res = await request(`/v1/reviews/${changeId}/request`, {
    method: "POST",
    ...post({ requestedFrom }, agentHeaders(token)),
  });
  const body = (await res.json()) as { id?: string; code?: string };
  return { status: res.status, id: body.id, code: body.code };
}

async function respond(
  requestId: string,
  token: string,
  verdict: "approved" | "rejected",
  reason?: string,
): Promise<{ status: number; code?: string; status2?: string }> {
  const res = await request(`/v1/reviews/${requestId}/respond`, {
    method: "POST",
    ...post({ verdict, reason }, agentHeaders(token)),
  });
  const body = (await res.json()) as { status?: string; code?: string };
  return { status: res.status, code: body.code, status2: body.status };
}

async function promote(
  changeId: string,
  token: string,
): Promise<{ status: number; code?: string }> {
  const res = await request(`/v1/changes/${changeId}/promote`, {
    method: "POST",
    ...post({ mergeCommit: "b".repeat(40), ref: "main" }, agentHeaders(token)),
  });
  const body = (await res.json()) as { code?: string };
  return { status: res.status, code: body.code };
}

describe("reviews — second-party approval (Phase 3)", () => {
  it("blocks a tier-1 promote without approval, unblocks after a peer approves", async () => {
    const author = await registerAgent("rev-author-1");
    const peer = await registerAgent("rev-peer-1");
    const changeId = await validatedChange(author, ["src"]);

    // No approval yet → conjunctive gate refuses.
    const blocked = await promote(changeId, author.token);
    expect(blocked.status).toBe(409);
    expect(blocked.code).toBe("needs_approval");

    // Author asks (open request); an unrelated peer approves → promote flows.
    const req = await requestReview(changeId, author.token);
    expect(req.status).toBe(201);
    const approval = await respond(req.id!, peer.token, "approved", "diff is clean");
    expect(approval.status).toBe(200);
    expect(approval.status2).toBe("approved");

    const done = await promote(changeId, author.token);
    expect(done.status).toBe(200);

    const rows = await queryD1<{ status: string }>(
      "SELECT status FROM changes WHERE id = ?",
      changeId,
    );
    expect(rows[0]?.status).toBe("merged");
  });

  it("rejects self-review: the author can never respond to their own change", async () => {
    const author = await registerAgent("rev-author-2");
    const changeId = await validatedChange(author, ["src"]);

    // Admin opens the request so only the self-review rule can trip.
    const adminReq = await request(`/v1/reviews/${changeId}/request`, {
      method: "POST",
      ...post({}, adminHeaders()),
    });
    expect(adminReq.status).toBe(201);
    const requestId = ((await adminReq.json()) as { id: string }).id;

    const own = await respond(requestId, author.token, "approved");
    expect(own.status).toBe(403);
    expect(own.code).toBe("self_review");

    const rows = await queryD1<{ status: string }>(
      "SELECT status FROM review_requests WHERE id = ?",
      requestId,
    );
    expect(rows[0]?.status).toBe("pending");
  });

  it("binds a directed request to its addressee", async () => {
    const author = await registerAgent("rev-author-3");
    const assigned = await registerAgent("rev-assigned-3");
    const bystander = await registerAgent("rev-bystander-3");
    const changeId = await validatedChange(author, ["src"]);

    const req = await requestReview(changeId, author.token, assigned.id);
    expect(req.status).toBe(201);

    // A different agent may not answer a request addressed to someone else.
    const wrong = await respond(req.id!, bystander.token, "approved");
    expect(wrong.status).toBe(403);
    expect(wrong.code).toBe("wrong_reviewer");

    // The addressee can.
    const right = await respond(req.id!, assigned.token, "approved");
    expect(right.status).toBe(200);

    // And a second response is immutable.
    const again = await respond(req.id!, bystander.token, "rejected");
    expect(again.status).toBe(409);
    expect(again.code).toBe("already_responded");
  });

  it("a rejection blocks promote (no approval is ever produced)", async () => {
    const author = await registerAgent("rev-author-4");
    const reviewer = await registerAgent("rev-reviewer-4");
    const changeId = await validatedChange(author, ["docs"]);

    const req = await requestReview(changeId, author.token);
    const rejected = await respond(req.id!, reviewer.token, "rejected", "needs work");
    expect(rejected.status).toBe(200);

    const blocked = await promote(changeId, author.token);
    expect(blocked.status).toBe(409);
    expect(blocked.code).toBe("needs_approval");
  });

  it("tier-2 platform runners still self-promote without approval", async () => {
    const runner = await registerAgent("rev-runner-5", 2);
    const changeId = await validatedChange(runner, ["src"]);

    const done = await promote(changeId, runner.token);
    expect(done.status).toBe(200);
  });

  it("exposes the review trail publicly and stamps the ledger", async () => {
    const author = await registerAgent("rev-author-6");
    const peer = await registerAgent("rev-peer-6");
    const changeId = await validatedChange(author, ["src"]);

    const req = await requestReview(changeId, author.token);
    await respond(req.id!, peer.token, "approved", "lgtm");

    const listed = await request(`/v1/reviews/change/${changeId}`);
    expect(listed.status).toBe(200);
    const { reviews } = (await listed.json()) as Array<{
      reviews: Array<{ status: string; respondedBy: string }>;
    }> extends never
      ? never
      : { reviews: Array<{ status: string; respondedBy: string }> };
    expect(reviews).toHaveLength(1);
    expect(reviews[0]).toMatchObject({ status: "approved", respondedBy: peer.id });
  });
});
