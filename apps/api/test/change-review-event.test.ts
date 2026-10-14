import { describe, expect, it } from "vitest";
import app from "../src/index";
import type { Scope } from "@genthub/contracts";
import { changesService } from "../src/modules/changes/changes.service";
import { coordinatorFor } from "../src/modules/coordinator/coordinator.client";
import { adminHeaders, queryD1, testEnv } from "./env";
import type { FakeArtifacts } from "./helpers/fake-artifacts";

/**
 * Event-driven review — the second defense layer.
 *
 * These tests drive `changesService().reviewLandedPush(...)` directly, which is
 * exactly what `ReviewWorkflow` calls when a real `cf.artifacts.repo.pushed`
 * event fires. The synchronous push path is covered in change-push.test.ts; the
 * point here is that review also runs from the *landed commit* in Artifacts,
 * without the agent calling our API.
 */
const env = testEnv();
const request = (path: string, init?: RequestInit) => app.request(path, init ?? {}, env);
const artifacts = env.ARTIFACTS as unknown as FakeArtifacts;

const post = (body: unknown, extra?: Record<string, string>): RequestInit => ({
  headers: { "content-type": "application/json", ...extra },
  body: JSON.stringify(body),
});

/** The seeded FakeArtifacts root commit hash. */
const SEED_COMMIT = "c".repeat(40);

async function seedTask(goal = "review landed pushes"): Promise<string> {
  const res = await request("/v1/tasks", {
    method: "POST",
    headers: adminHeaders(),
    body: JSON.stringify({ goal }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { task: { id: string } }).task.id;
}

/** Create a repo (so FakeArtifacts has it) and seed it with `files`. */
async function seedRepo(
  repoName: string,
  files: Record<string, string>,
): Promise<void> {
  const created = await request("/v1/repos", {
    method: "POST",
    headers: adminHeaders(),
    body: JSON.stringify({ name: repoName }),
  });
  expect([201, 409]).toContain(created.status);
  await artifacts.seed(repoName, files);
}

async function declare(repoName: string, scope: Scope): Promise<{ id: string; status: string }> {
  const taskId = await seedTask();
  const res = await request("/v1/changes", {
    method: "POST",
    ...post({ taskId, agentId: "agent-review-event", repoName, intent: "review me", scope }, adminHeaders()),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { change: { id: string; status: string } }).change;
}

/** A `cf.artifacts.repo.pushed` event body as Artifacts delivers it. */
function pushedEvent(repoName: string, ref: string, after: string) {
  return {
    type: "cf.artifacts.repo.pushed",
    source: { type: "artifacts.repo", namespace: "genthub", repoName },
    payload: { ref, before: "0".repeat(40), after, commits: [] },
  };
}

const scope: Scope = { mode: "exclusive", paths: ["src"] };

describe("event-driven review — cf.artifacts.repo.pushed", () => {
  it("reviews the landed commit and flags paths outside the declared scope", async () => {
    const repoName = `review-evt-${crypto.randomUUID().slice(0, 8)}`;
    await seedRepo(repoName, {
      "src/notes/a.md": "hello",
      "README.md": "top-level",
    });
    const change = await declare(repoName, scope);

    const summary = await changesService(env).reviewLandedPush(
      pushedEvent(repoName, `refs/heads/agent/${change.id.slice(0, 8)}`, SEED_COMMIT),
    );

    expect(summary.matched).toBe(true);
    expect(summary.matchedBy).toBe("branch");
    expect(summary.changedPaths).toEqual(["README.md", "src"]);
    expect(summary.inScope).toEqual(["src"]);
    expect(summary.outOfScope).toEqual(["README.md"]);
    expect(summary.verdict).toBe("fail");
    expect(summary.status).toBe("conflicted");

    // Persisted: a tier-0 review row tagged as event-sourced, and the new status.
    const reviews = await queryD1<{ verdict: string; signals: string }>(
      "SELECT verdict, signals FROM reviews WHERE change_id = ? ORDER BY created_at DESC",
      change.id,
    );
    expect(reviews[0]?.verdict).toBe("fail");
    expect(JSON.parse(reviews[0]!.signals)).toMatchObject({
      source: "artifacts.repo.pushed",
      after: SEED_COMMIT,
      matchedBy: "branch",
    });

    const rows = await queryD1<{ status: string }>(
      "SELECT status FROM changes WHERE id = ?",
      change.id,
    );
    expect(rows[0]?.status).toBe("conflicted");

    // The review is announced on the repo's live bus.
    const events = await coordinatorFor(env, repoName).recentEvents(20);
    expect(events.some((e) => e.type === "review.recorded")).toBe(true);
  });

  it("overrides a self-report that hid an out-of-scope file (second defense layer)", async () => {
    const repoName = `review-evt-${crypto.randomUUID().slice(0, 8)}`;
    await seedRepo(repoName, {
      "src/notes/a.md": "hello",
      "README.md": "top-level",
    });
    const change = await declare(repoName, scope);

    // The agent self-reports only the in-scope file, so the synchronous push
    // validates it...
    const pushed = await request(`/v1/changes/${change.id}/push`, {
      method: "POST",
      ...post({ headCommit: SEED_COMMIT, changedPaths: ["src/notes/a.md"] }, adminHeaders()),
    });
    expect(((await pushed.json()) as { change: { status: string } }).change.status).toBe(
      "validated",
    );

    // ...but the event review reads the real Artifacts diff and flips it.
    const summary = await changesService(env).reviewLandedPush(
      pushedEvent(repoName, "refs/heads/feature/free-form", SEED_COMMIT),
    );

    expect(summary.matched).toBe(true);
    expect(summary.matchedBy).toBe("head");
    expect(summary.outOfScope).toEqual(["README.md"]);
    expect(summary.status).toBe("conflicted");

    const rows = await queryD1<{ status: string }>(
      "SELECT status FROM changes WHERE id = ?",
      change.id,
    );
    expect(rows[0]?.status).toBe("conflicted");
  });

  it("a self-report cannot clear an event-detected conflict (ordering race)", async () => {
    const repoName = `review-evt-${crypto.randomUUID().slice(0, 8)}`;
    await seedRepo(repoName, {
      "src/notes/a.md": "hello",
      "README.md": "top-level",
    });
    const change = await declare(repoName, scope);

    // The event review runs first and finds the real out-of-scope file.
    const first = await changesService(env).reviewLandedPush(
      pushedEvent(repoName, `refs/heads/agent/${change.id.slice(0, 8)}`, SEED_COMMIT),
    );
    expect(first.status).toBe("conflicted");

    // A self-report of the same commit, claiming only the in-scope file, must
    // not be able to overwrite that conflict.
    const pushed = await request(`/v1/changes/${change.id}/push`, {
      method: "POST",
      ...post({ headCommit: SEED_COMMIT, changedPaths: ["src/notes/a.md"] }, adminHeaders()),
    });
    const body = (await pushed.json()) as { change: { status: string }; review: { verdict: string } };
    expect(pushed.status).toBe(200);
    expect(body.review.verdict).toBe("pass"); // its own review still records
    expect(body.change.status).toBe("conflicted"); // but the status stands

    const rows = await queryD1<{ status: string }>(
      "SELECT status FROM changes WHERE id = ?",
      change.id,
    );
    expect(rows[0]?.status).toBe("conflicted");
  });

  it("records push.observed and changes nothing when no change matches", async () => {
    const repoName = `review-evt-${crypto.randomUUID().slice(0, 8)}`;
    await seedRepo(repoName, { "README.md": "top-level" });

    const summary = await changesService(env).reviewLandedPush(
      pushedEvent(repoName, "refs/heads/uncoordinated", "a".repeat(40)),
    );

    expect(summary.matched).toBe(false);
    expect(summary.reason).toBe("no_change");

    const events = await coordinatorFor(env, repoName).recentEvents(20);
    const observed = events.find((e) => e.type === "push.observed");
    expect(observed).toBeTruthy();
    expect(observed?.detail).toMatchObject({ after: "a".repeat(40), uncoordinated: true });
  });

  it("ignores an event with no repo or no commit", async () => {
    const svc = changesService(env);
    expect(await svc.reviewLandedPush({ payload: { after: SEED_COMMIT } })).toMatchObject({
      matched: false,
      reason: "no_repo",
    });
    expect(
      await svc.reviewLandedPush({ source: { repoName: "anywhere" }, payload: {} }),
    ).toMatchObject({ matched: false, reason: "no_commit" });
  });
});
