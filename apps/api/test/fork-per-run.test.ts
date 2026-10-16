import { describe, expect, it } from "vitest";
import type { Scope } from "@genthub/contracts";
import app from "../src/index";
import { changesService } from "../src/modules/changes/changes.service";
import { coordinatorFor } from "../src/modules/coordinator/coordinator.client";
import { buildRunnerRequest } from "../src/modules/runs/run.workflow";
import { ensureRunFork } from "../src/modules/tasks/tasks.service";
import { adminHeaders, queryD1, testEnv } from "./env";
import type { FakeArtifacts } from "./helpers/fake-artifacts";

/**
 * Fork-per-run (Phase 1.6) — physical isolation.
 *
 * Dispatch forks the baseline per run; the run works only inside that fork
 * with its own token; the canonical ref is written solely by the lease token
 * at promote. These tests pin every seam: dispatch creates + persists the fork
 * before enqueue, declare may only bind a change to a run-verified fork, and
 * both push validation and event review read the fork (while announcing on the
 * canonical bus).
 */
const env = testEnv();
const artifacts = env.ARTIFACTS as unknown as FakeArtifacts;
const request = (path: string, init?: RequestInit) => app.request(path, init ?? {}, env);

/** Enqueue recorder — also captures the fork state AT enqueue time, because
 *  the workflow reads run.forkRepo as soon as the queue admits the run. */
const queueLog: Array<{ runId: string; forkAtEnqueue: string | null }> = [];
(
  env.RUN_QUEUE as unknown as { send: (m: { runId: string }) => Promise<void> }
).send = async (m) => {
  const rows = await queryD1<{ fork_repo: string | null }>(
    "SELECT fork_repo FROM runs WHERE id = ?",
    m.runId,
  );
  queueLog.push({ runId: m.runId, forkAtEnqueue: rows[0]?.fork_repo ?? null });
};

import { forkNameFor } from "../src/lib/fork-name";

const SEED_COMMIT = "c".repeat(40);
const scope: Scope = { mode: "exclusive", paths: ["src"] };

const forkNameOf = (repoName: string, runId: string) => forkNameFor({ repoName, runId });

async function seedRepo(name: string, files: Record<string, string>): Promise<void> {
  const res = await request("/v1/repos", {
    method: "POST",
    headers: adminHeaders(),
    body: JSON.stringify({ name }),
  });
  expect([201, 409]).toContain(res.status);
  await artifacts.seed(name, files);
}

async function seedTask(goal: string, baselineRepo?: string): Promise<string> {
  const res = await request("/v1/tasks", {
    method: "POST",
    headers: adminHeaders(),
    body: JSON.stringify({ goal, baselineRepo }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { task: { id: string } }).task.id;
}

function dispatch(taskId: string, body: unknown) {
  return request(`/v1/tasks/${taskId}/dispatch`, {
    method: "POST",
    headers: adminHeaders(),
    body: JSON.stringify(body),
  });
}

async function declareForked(
  taskId: string,
  repoName: string,
  forkRepo: string,
  changeScope: Scope = scope,
) {
  return request("/v1/changes", {
    method: "POST",
    headers: adminHeaders(),
    body: JSON.stringify({
      taskId,
      agentId: "fork-agent",
      repoName,
      forkRepo,
      intent: "forked work",
      scope: changeScope,
    }),
  });
}

const forkRepos = () => [...artifacts.repos.keys()].filter((n) => n.includes("-fork-"));

describe("fork-per-run — dispatch isolates every run", () => {
  it("forks the baseline per run, persists it, and enqueues only afterwards", async () => {
    await seedRepo("fp-baseline", { "README.md": "# baseline" });
    const taskId = await seedTask("fork me", "fp-baseline");
    const before = queueLog.length;

    const res = await dispatch(taskId, { paths: ["src"] });
    expect(res.status).toBe(201);
    const run = ((await res.json()) as { run: { id: string; forkRepo: string | null } }).run;
    const fork = forkNameOf("fp-baseline", run.id);
    expect(run.forkRepo).toBe(fork);

    // Registered in the namespace and carrying the baseline's content.
    expect(artifacts.repos.has(fork)).toBe(true);
    const forkHandle = await artifacts.get(fork);
    expect(await forkHandle.log({ limit: 1 })).toHaveLength(1);

    // Persisted on the run row...
    const rows = await queryD1<{ fork_repo: string }>(
      "SELECT fork_repo FROM runs WHERE id = ?",
      run.id,
    );
    expect(rows[0].fork_repo).toBe(fork);
    // ...and already set at enqueue time (the workflow reads it immediately).
    expect(queueLog[before]).toEqual({ runId: run.id, forkAtEnqueue: fork });
  });

  it("never forks an unseeded baseline (the guard fires before the fork)", async () => {
    const created = await request("/v1/repos", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ name: "fp-empty" }),
    });
    expect([201, 409]).toContain(created.status);
    const taskId = await seedTask("no commits", "fp-empty");

    const forksBefore = forkRepos().length;
    const res = await dispatch(taskId, { paths: ["src"] });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { code?: string }).code).toBe("repo_unseeded");
    expect(forkRepos()).toHaveLength(forksBefore);
  });

  it("gives every fleet item its own fork", async () => {
    await seedRepo("fp-fleet", { "README.md": "# fleet" });
    const res = await request("/v1/fleet", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({
        repo: "fp-fleet",
        items: [
          { goal: "lane a", paths: ["docs/a"] },
          { goal: "lane b", paths: ["docs/b"] },
        ],
      }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      items: Array<{ runId: string; agentId: string }>;
    };

    const forks = body.items.map((i) =>
      forkNameFor({ repoName: "fp-fleet", agentId: i.agentId, runId: i.runId }),
    );
    expect(new Set(forks).size).toBe(2);
    for (const f of forks) expect(artifacts.repos.has(f)).toBe(true);
    // Each fork carries the baseline's content independently.
    for (const f of forks) expect(await (await artifacts.get(f)).log({ limit: 1 })).toHaveLength(1);
  });

  it("is idempotent: re-running the fork helper for a taken name succeeds", async () => {
    await seedRepo("fp-idem", { "README.md": "# idem" });
    await ensureRunFork(env, "fp-idem", "run-idem-fixed");
    await ensureRunFork(env, "fp-idem", "run-idem-fixed"); // no throw, no second fork

    // The fake mirrors the binding: forking an existing name fails loudly.
    const src = await artifacts.get("fp-idem");
    await expect(src.fork("run-idem-fixed")).rejects.toThrow("ALREADY_EXISTS");
  });

  it("buildRunnerRequest hands the fork to the runner", () => {
    const base = { repoName: "r", taskId: "t", goal: "g", agentId: null as string | null };
    expect(buildRunnerRequest({ ...base, forkRepo: "run-abc" }, { paths: ["src"] }).fork).toBe(
      "run-abc",
    );
    expect(buildRunnerRequest(base, { paths: ["src"] }).fork).toBeUndefined();
  });
});

describe("fork-per-run — declare binds to a verified fork", () => {
  it("accepts the run's fork and stores it on the change", async () => {
    await seedRepo("fp-declare", { "README.md": "# d" });
    const taskId = await seedTask("forked declare", "fp-declare");
    const dispatched = await dispatch(taskId, { paths: ["src"] });
    const run = ((await dispatched.json()) as { run: { id: string } }).run;
    const fork = forkNameOf("fp-declare", run.id);

    const res = await declareForked(taskId, "fp-declare", fork);
    expect(res.status).toBe(201);
    const change = ((await res.json()) as { change: { id: string } }).change;

    const rows = await queryD1<{ fork_repo: string }>(
      "SELECT fork_repo FROM changes WHERE id = ?",
      change.id,
    );
    expect(rows[0].fork_repo).toBe(fork);
  });

  it("rejects a fork no dispatch created for this task (403 invalid_fork)", async () => {
    await seedRepo("fp-bogus", { "README.md": "# b" });
    const taskId = await seedTask("bogus fork", "fp-bogus");

    const res = await declareForked(taskId, "fp-bogus", "run-never-dispatched");
    expect(res.status).toBe(403);
    const body = (await res.json()) as { code?: string };
    expect(body.code).toBe("invalid_fork");
  });

  it("rejects another task's fork (403 invalid_fork)", async () => {
    await seedRepo("fp-cross", { "README.md": "# c" });
    const taskA = await seedTask("task a", "fp-cross");
    const dispatched = await dispatch(taskA, { paths: ["src"] });
    const forkA = forkNameOf("fp-cross", ((await dispatched.json()) as { run: { id: string } }).run.id);

    const taskB = await seedTask("task b", "fp-cross");
    const res = await declareForked(taskB, "fp-cross", forkA);
    expect(res.status).toBe(403);
    expect(((await res.json()) as { code?: string }).code).toBe("invalid_fork");
  });

  it("still accepts a declare without a fork (shared-repo flow, path B)", async () => {
    await seedRepo("fp-shared", { "README.md": "# s" });
    const taskId = await seedTask("external agent", "fp-shared");
    const res = await request("/v1/changes", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({
        taskId,
        agentId: "external-agent",
        repoName: "fp-shared",
        intent: "shared work",
        scope,
      }),
    });
    expect(res.status).toBe(201);
    const change = ((await res.json()) as { change: { id: string } }).change;
    const rows = await queryD1<{ fork_repo: string | null }>(
      "SELECT fork_repo FROM changes WHERE id = ?",
      change.id,
    );
    expect(rows[0].fork_repo).toBeNull();
  });
});

describe("fork-per-run — validation and review read the fork", () => {
  it("computes the push diff from the fork's content, not the canonical repo", async () => {
    await seedRepo("fp-read", { "README.md": "canonical only" });
    const taskId = await seedTask("read the fork", "fp-read");
    const dispatched = await dispatch(taskId, { paths: ["docs"] });
    const fork = forkNameOf("fp-read", ((await dispatched.json()) as { run: { id: string } }).run.id);

    const declared = await declareForked(taskId, "fp-read", fork, {
      mode: "exclusive",
      paths: ["docs"],
    });
    expect(declared.status).toBe(201);
    const change = ((await declared.json()) as { change: { id: string } }).change;

    // The fork diverges from the baseline: its content is what the run pushed.
    await artifacts.seed(fork, { "docs/fork-only.md": "fork content" });

    const pushed = await request(`/v1/changes/${change.id}/push`, {
      method: "POST",
      headers: adminHeaders(),
      // No self-reported paths => the server reads Artifacts (the FORK).
      body: JSON.stringify({ headCommit: SEED_COMMIT }),
    });
    expect(pushed.status).toBe(200);
    const body = (await pushed.json()) as {
      change: { status: string };
      validation: { source: string; changedPaths: string[] };
    };
    expect(body.validation.source).toBe("artifacts");
    // Root-commit diffs report top-level entries (pinned by
    // change-review-event.test.ts); what matters is WHICH repo was read:
    // the fork's `docs`, never the canonical `README.md`.
    expect(body.validation.changedPaths).toEqual(["docs"]);
    expect(body.validation.changedPaths).not.toContain("README.md");
    expect(body.change.status).toBe("validated");
  });

  it("reviews a fork-side push event against the fork, announcing on the canonical bus", async () => {
    await seedRepo("fp-evt", { "README.md": "canonical" });
    const taskId = await seedTask("fork event", "fp-evt");
    const dispatched = await dispatch(taskId, { paths: ["src"] });
    const fork = forkNameOf("fp-evt", ((await dispatched.json()) as { run: { id: string } }).run.id);

    const declared = await declareForked(taskId, "fp-evt", fork);
    const change = ((await declared.json()) as { change: { id: string } }).change;

    // The fork's content differs from canonical: the review must read THIS.
    await artifacts.seed(fork, { "src/a.md": "in scope", "README.md": "out of scope" });

    const summary = await changesService(env).reviewLandedPush({
      source: { type: "artifacts.repo", namespace: "genthub", repoName: fork },
      payload: {
        ref: `refs/heads/agent/${change.id.slice(0, 8)}`,
        before: "0".repeat(40),
        after: SEED_COMMIT,
        commits: [],
      },
    });

    expect(summary.matched).toBe(true);
    expect(summary.matchedBy).toBe("branch");
    expect(summary.forkRepo).toBe(fork);
    expect(summary.changedPaths).toEqual(["README.md", "src"]);
    expect(summary.outOfScope).toEqual(["README.md"]);
    expect(summary.status).toBe("conflicted");

    // A tier-0 review row exists...
    const reviews = await queryD1<{ verdict: string }>(
      "SELECT verdict FROM reviews WHERE change_id = ? ORDER BY created_at DESC",
      change.id,
    );
    expect(reviews[0]?.verdict).toBe("fail");

    // ...and the event was announced on the CANONICAL bus (what the console
    // and other agents watch), not silently on the fork.
    const events = await coordinatorFor(env, "fp-evt").recentEvents(20);
    expect(
      events.some((e) => e.type === "review.recorded" && e.changeId === change.id),
    ).toBe(true);
  });

  it("matches a promotion's merge push on the canonical ref (matchedBy: merged)", async () => {
    await seedRepo("fp-merge", { "README.md": "# m" });
    const taskId = await seedTask("merge push", "fp-merge");
    const declared = await request("/v1/changes", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({
        taskId,
        agentId: "merge-agent",
        repoName: "fp-merge",
        intent: "merge me",
        scope,
      }),
    });
    const change = ((await declared.json()) as { change: { id: string } }).change;

    await request(`/v1/changes/${change.id}/push`, {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ headCommit: "a".repeat(40), changedPaths: ["src/x.ts"] }),
    });
    const promoted = await request(`/v1/changes/${change.id}/promote`, {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ mergeCommit: "b".repeat(40), ref: "main" }),
    });
    expect(promoted.status).toBe(200);

    // The merge push lands on canonical main AFTER the promote — it must find
    // its change instead of reading as an uncoordinated `push.observed`.
    const summary = await changesService(env).reviewLandedPush({
      source: { type: "artifacts.repo", namespace: "genthub", repoName: "fp-merge" },
      payload: { ref: "refs/heads/main", before: "a".repeat(40), after: "b".repeat(40), commits: [] },
    });
    expect(summary.matched).toBe(true);
    expect(summary.matchedBy).toBe("merged");
    expect(summary.changeId).toBe(change.id);
    // Never downgraded: a merged change stays merged.
    const rows = await queryD1<{ status: string }>(
      "SELECT status FROM changes WHERE id = ?",
      change.id,
    );
    expect(rows[0].status).toBe("merged");
  });

  it("matches a merge push racing the promote via the merge's parent (matchedBy: parent)", async () => {
    await seedRepo("fp-parent", { "README.md": "# p" });
    const taskId = await seedTask("parent push", "fp-parent");
    const declared = await request("/v1/changes", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({
        taskId,
        agentId: "parent-agent",
        repoName: "fp-parent",
        intent: "parent",
        scope,
      }),
    });
    const change = ((await declared.json()) as { change: { id: string } }).change;
    await request(`/v1/changes/${change.id}/push`, {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ headCommit: "a".repeat(40), changedPaths: ["src/x.ts"] }),
    });

    // The merge commit exists in Artifacts but promote has not been recorded
    // yet (event wins the race): its parent IS the change's scratch head.
    const mergeHash = "d".repeat(40);
    const src = await artifacts.get("fp-parent");
    src.addCommit({
      hash: mergeHash,
      treeHash: "root-tree",
      message: "merge agent/xyz",
      author: { name: "a", email: "a@genthub" },
      committer: { name: "a", email: "a@genthub" },
      parents: ["a".repeat(40), SEED_COMMIT],
      authoredAt: 1_700_000_100,
      committedAt: 1_700_000_100,
    });

    const summary = await changesService(env).reviewLandedPush({
      source: { type: "artifacts.repo", namespace: "genthub", repoName: "fp-parent" },
      payload: { ref: "refs/heads/main", before: SEED_COMMIT, after: mergeHash, commits: [] },
    });
    expect(summary.matched).toBe(true);
    expect(summary.matchedBy).toBe("parent");
    expect(summary.changeId).toBe(change.id);
  });
});
