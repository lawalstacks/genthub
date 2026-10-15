import { describe, expect, it } from "vitest";
import app from "../src/index";
import { adminHeaders, testEnv } from "./env";

const env = testEnv();
const request = (path: string, init?: RequestInit) => app.request(path, init ?? {}, env);

const LEDGER = (env as unknown as { LEDGER_TOKEN?: string }).LEDGER_TOKEN ?? "test-ledger-token";

function supervisorHeaders(): Record<string, string> {
  return { authorization: `Bearer ${LEDGER}`, "content-type": "application/json" };
}

/**
 * P2 — the supervisor identity and its ledger voice.
 *
 * The Thinker authenticates to the API with LEDGER_TOKEN and resolves as the
 * `supervisor` actor; genthub_notify posts through POST /v1/notify, which
 * lands as supervisor.* activity — the exact stream agents read via
 * genthub_list_activity and the Cothink panel renders.
 */
describe("P2 — supervisor notify (genthub_notify)", () => {
  it("accepts the ledger token and records a supervisor verdict", async () => {
    const res = await request("/v1/notify", {
      method: "POST",
      headers: supervisorHeaders(),
      body: JSON.stringify({
        repo: "notify-probe",
        kind: "verdict",
        message: "Lane A contradicts the batch origin — re-scope it.",
      }),
    });
    expect(res.status).toBe(201);
    const { notify } = (await res.json()) as {
      notify: { kind: string; type: string; repoName: string; message: string | null };
    };
    expect(notify.kind).toBe("supervisor");
    expect(notify.type).toBe("supervisor.verdict");
    expect(notify.repoName).toBe("notify-probe");
    expect(notify.message).toContain("contradicts the batch origin");

    // Read side: the exact feed agents + Cothink consume.
    const feed = await request("/v1/activity?repo=notify-probe&type=supervisor.");
    expect(feed.status).toBe(200);
    const { activity } = (await feed.json()) as {
      activity: Array<{ type: string; kind: string }>;
    };
    expect(activity).toHaveLength(1);
    expect(activity[0]?.type).toBe("supervisor.verdict");
    expect(activity[0]?.kind).toBe("supervisor");
  });

  it("defaults kind to note", async () => {
    const res = await request("/v1/notify", {
      method: "POST",
      headers: supervisorHeaders(),
      body: JSON.stringify({ repo: "notify-probe", message: "FYI — origin restated." }),
    });
    expect(res.status).toBe(201);
    const { notify } = (await res.json()) as { notify: { type: string } };
    expect(notify.type).toBe("supervisor.note");
  });

  it("lets the admin break-glass post too", async () => {
    const res = await request("/v1/notify", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ repo: "notify-probe", kind: "warning", message: "human operator here" }),
    });
    expect(res.status).toBe(201);
  });

  it("rejects unknown bearers", async () => {
    const res = await request("/v1/notify", {
      method: "POST",
      headers: { authorization: "Bearer wrong-token", "content-type": "application/json" },
      body: JSON.stringify({ repo: "notify-probe", message: "nope" }),
    });
    expect(res.status).toBe(401);
  });

  it("serves the global supervisor feed across repos", async () => {
    const res = await request("/v1/activity?type=supervisor.&limit=50");
    expect(res.status).toBe(200);
    const { activity } = (await res.json()) as { activity: Array<{ type: string }> };
    expect(activity.length).toBeGreaterThan(0);
    expect(activity.every((a) => a.type.startsWith("supervisor."))).toBe(true);
  });
});

/**
 * P2 — the cothink relay refuses closed: without the supervisor credential
 * configured there is no Thinker to reach, and unit tests never do network.
 */
describe("P2 — cothink relay", () => {
  it("fails closed when LEDGER_TOKEN is unset (503)", async () => {
    const bare = { ...env, LEDGER_TOKEN: undefined } as typeof env;
    const res = await app.request(
      "/v1/cothink",
      {
        method: "POST",
        headers: adminHeaders(),
        body: JSON.stringify({ message: "hello" }),
      },
      bare,
    );
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toContain("not configured");
  });

  it("rejects unauthenticated callers (401)", async () => {
    const res = await request("/v1/cothink", {
      method: "POST",
      body: JSON.stringify({ message: "hello" }),
    });
    expect(res.status).toBe(401);
  });
});
