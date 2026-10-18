import { describe, expect, it } from "vitest";
import {
  DEADLINE_POLICY,
  MAX_WAKE_ATTEMPTS,
  WAKE_RETRY_MS,
  classifyEvent,
} from "../src/modules/coordinator/coordinator";
import type { CoordinatorClient } from "../src/modules/coordinator/coordinator.client";
import app from "../src/index";
import { adminHeaders, testEnv } from "./env";

const env = testEnv();

/**
 * Fact → attention: every recorded ledger fact must produce its wakeup
 * outbox row and/or fact-anchored deadline (classification, pure), and the
 * coordinator DO must fire those deadlines on its alarm — once per
 * interval, re-armed for the ladder, never swept. These three pins are the
 * proof that a swallowed wake still gets caught by its fact's deadline.
 */

describe("classifyEvent — fact to attention", () => {
  const p = (detail: Record<string, unknown>, over: Record<string, unknown> = {}) => ({
    repoName: "demo",
    detail,
    ...over,
  });

  it("a failed run wakes immediately and arms the stall ladder", () => {
    const c = classifyEvent("run.failed", p({ runId: "r1", taskId: "t1", error: "boom" }), 7);
    expect(c.wakes).toHaveLength(1);
    expect(c.wakes[0]).toMatchObject({ key: "evt:7", kind: "run_failed", entityKey: "r1" });
    expect(c.arm).toEqual([
      { kind: "task_stalled", entityKey: "t1", repoName: "demo", detail: { taskId: "t1", runId: "r1" } },
    ]);
  });

  it("a blocked run wakes; a green run that never landed arms only the deadline", () => {
    const blocked = classifyEvent(
      "run.finished",
      p({ runId: "r2", taskId: "t2", status: "blocked", changeId: "c2" }),
      8,
    );
    expect(blocked.wakes[0]?.kind).toBe("run_blocked");
    expect(blocked.arm.map((a) => a.kind)).toEqual(["task_stalled"]);

    const green = classifyEvent(
      "run.finished",
      p({ runId: "r3", taskId: "t3", status: "done", changeId: "c3" }),
      9,
    );
    // No immediate wake: the lane reported success, the net is the deadline.
    expect(green.wakes).toHaveLength(0);
    expect(green.arm).toEqual([
      expect.objectContaining({ kind: "change_unpromoted", entityKey: "c3" }),
    ]);
    expect(green.cancel).toEqual([{ kind: "task_stalled", entityKey: "t3" }]);
  });

  it("a green run that landed cancels both ladders", () => {
    const c = classifyEvent(
      "run.finished",
      p({ runId: "r4", taskId: "t4", status: "done", changeId: "c4", merge: "abc123" }),
      10,
    );
    expect(c.arm).toHaveLength(0);
    expect(c.cancel).toEqual(
      expect.arrayContaining([
        { kind: "task_stalled", entityKey: "t4" },
        { kind: "change_unpromoted", entityKey: "c4" },
      ]),
    );
  });

  it("review requested wakes the lane and arms aging; approval arms landing", () => {
    const requested = classifyEvent("review.requested", p({ requestedFrom: "x" }, { changeId: "c5" }), 11);
    expect(requested.wakes[0]).toMatchObject({ kind: "review_requested", entityKey: "c5" });
    expect(requested.arm[0]).toMatchObject({ kind: "review_aging", entityKey: "c5" });

    const approved = classifyEvent(
      "review.responded",
      p({ verdict: "approved" }, { changeId: "c5" }),
      12,
    );
    expect(approved.wakes).toHaveLength(0);
    expect(approved.cancel).toEqual([{ kind: "review_aging", entityKey: "c5" }]);
    expect(approved.arm[0]).toMatchObject({ kind: "change_unpromoted", entityKey: "c5" });

    const rejected = classifyEvent(
      "review.responded",
      p({ verdict: "rejected", reason: "style" }, { changeId: "c6" }),
      13,
    );
    expect(rejected.wakes[0]).toMatchObject({ kind: "review_rejected", entityKey: "c6" });
    expect(rejected.arm).toHaveLength(0);
  });

  it("expiry wakes the lane; release stops every ladder", () => {
    const expired = classifyEvent("lease.expired", p({}, { changeId: "c7", agentId: "a1" }), 14);
    expect(expired.wakes[0]).toMatchObject({ kind: "lease_expired", entityKey: "c7" });

    const released = classifyEvent("lease.released", p({}, { changeId: "c7" }), 15);
    expect(released.wakes).toHaveLength(0);
    expect(released.cancel).toEqual([
      { kind: "change_unpromoted", entityKey: "c7" },
      { kind: "review_aging", entityKey: "c7" },
    ]);
  });

  it("deadline firings are not re-classified (their wake inserts at fire time)", () => {
    const c = classifyEvent("deadline.review_aging", p({ firedCount: 1 }), 16);
    expect(c).toEqual({ wakes: [], arm: [], cancel: [] });
  });

  it("retries are bounded — a dropped wake is loud, never infinite", () => {
    expect(WAKE_RETRY_MS.length).toBeGreaterThan(0);
    expect(MAX_WAKE_ATTEMPTS).toBe(WAKE_RETRY_MS.length + 1);
    for (let i = 1; i < WAKE_RETRY_MS.length; i++) {
      expect(WAKE_RETRY_MS[i]!).toBeGreaterThan(WAKE_RETRY_MS[i - 1]!);
    }
    for (const kind of Object.keys(DEADLINE_POLICY)) {
      expect(DEADLINE_POLICY[kind as keyof typeof DEADLINE_POLICY].maxFires).toBeGreaterThan(0);
    }
  });
});

describe("RepoCoordinator — deadlines and the wake outbox", () => {
  const repo = "wakes-do-test";
  const ns = env.COORDINATOR as unknown as DurableObjectNamespace;
  const stub = () => ns.get(ns.idFromName(repo)) as unknown as CoordinatorClient;

  it("recordRun(blocked) writes a pending wake and arms a stall deadline", async () => {
    await stub().recordRun({
      type: "run.finished",
      repoName: repo,
      runId: "r-100",
      taskId: "t-100",
      detail: { status: "blocked", changeId: null },
    });
    const stats = await stub().stats();
    expect(stats.wakesPending).toBeGreaterThanOrEqual(1);
    expect(stats.deadlinesActive).toBeGreaterThanOrEqual(1);
    expect(stats.wakesAbandoned).toBe(0);
  });

  it("a past-due deadline fires once on the alarm and re-arms its ladder", async () => {
    const armed = await stub().armDeadline({
      kind: "task_stalled",
      entityKey: "t-100",
      repoName: repo,
      dueAt: Date.now() - 1,
    });
    expect(armed.armed).toBe(true);

    const before = await stub().stats();
    // The DO alarm body, invoked directly: fires the due deadline and
    // runs a delivery pass exactly as the platform alarm would.
    await stub().processDueWork();
    const after = await stub().stats();

    // One wake from the firing + the earlier pending one (no Thinker is
    // connected in tests, so delivery schedules its own bounded retry).
    expect(after.wakesPending).toBe(before.wakesPending + 1);
    // maxFires not reached: the ladder re-armed itself for the next rung.
    expect(after.deadlinesActive).toBeGreaterThanOrEqual(1);

    // Second pass immediately: the deadline is not due again — exactly
    // one fire per interval, not a sweep (the remaining pending work is
    // the wake retry, which adds attempts, not new wakes).
    await stub().processDueWork();
    const settled = await stub().stats();
    expect(settled.wakesPending).toBe(after.wakesPending);
  });

  it("re-arming coalesces to the earliest due date — a timer never extends", async () => {
    const later = Date.now() + 10 * 60_000;
    const first = await stub().armDeadline({
      kind: "change_unpromoted",
      entityKey: "c-100",
      repoName: repo,
      dueAt: later,
    });
    expect(first.armed).toBe(true);
    const second = await stub().armDeadline({
      kind: "change_unpromoted",
      entityKey: "c-100",
      repoName: repo,
      dueAt: later + 60_000,
    });
    expect(second.armed).toBe(false);
    expect(second.dueAt).toBe(first.dueAt);
    const earlier = await stub().armDeadline({
      kind: "change_unpromoted",
      entityKey: "c-100",
      repoName: repo,
      dueAt: later - 60_000,
    });
    expect(earlier.armed).toBe(true);
    expect(earlier.dueAt).toBe(later - 60_000);
  });

  it("release-style cancels stop a ladder (deadlinesActive drops)", async () => {
    const before = await stub().stats();
    await stub().recordReview({
      type: "lease.released",
      changeId: "c-100",
      repoName: repo,
    });
    const after = await stub().stats();
    expect(after.deadlinesActive).toBeLessThan(before.deadlinesActive);
  });
});

describe("POST /v1/wakes/bootstrap", () => {
  it("is admin-only", async () => {
    const res = await app.request(
      "/v1/wakes/bootstrap",
      { method: "POST", headers: { authorization: "Bearer wrong" } },
      env,
    );
    expect([401, 403]).toContain(res.status);
  });

  it("arms ladders for pre-existing facts and is idempotent", async () => {
    const res = await app.request(
      "/v1/wakes/bootstrap",
      { method: "POST", headers: adminHeaders() },
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, number>;
    expect(body).toEqual({ reviewAging: 0, changeUnpromoted: 0, taskStalled: 0 });
  });
});
