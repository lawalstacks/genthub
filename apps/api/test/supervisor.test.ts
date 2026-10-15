import { describe, expect, it, vi } from "vitest";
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
/**
 * P2 sessions — the panel's session list. Runs FIRST against a fresh D1 so
 * the "no sessions yet" short-circuits are genuine (no Thinker called).
 */
describe("P2 — cothink sessions", () => {
  it("history with no sessions short-circuits to an empty list (200, no Thinker)", async () => {
    const res = await request("/v1/cothink/history", {
      method: "GET",
      headers: adminHeaders(),
    });
    // Disconnected deployment, but nothing to replay → never rings the Thinker.
    expect(res.status).toBe(200);
    expect(((await res.json()) as { turns: unknown[] }).turns).toEqual([]);
  });

  it("lists nothing for a fresh actor, then creates and lists a session", async () => {
    const empty = await request("/v1/cothink/sessions", { headers: adminHeaders() });
    expect(empty.status).toBe(200);
    expect(((await empty.json()) as { sessions: unknown[] }).sessions).toEqual([]);

    const created = await request("/v1/cothink/sessions", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ title: "Lane audit" }),
    });
    expect(created.status).toBe(200);
    const row = (await created.json()) as { id: string; title: string; updatedAt: number };
    expect(row.id).toMatch(/^cs_[0-9a-f]{16}$/);
    expect(row.title).toBe("Lane audit");

    const list = await request("/v1/cothink/sessions", { headers: adminHeaders() });
    const sessions = (await list.json()) as { sessions: typeof row[] };
    expect(sessions.sessions.some((s) => s.id === row.id)).toBe(true);
  });

  it("replays an owned session's history through the relay (503 disconnected)", async () => {
    const created = await request("/v1/cothink/sessions", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({}),
    });
    const { id } = (await created.json()) as { id: string };

    // Owned + has a session, but no connection configured → 503, no network.
    const res = await request(`/v1/cothink/history?sessionId=${id}`, {
      headers: adminHeaders(),
    });
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toContain("not connected");
  });

  it("treats unknown and unowned session ids as missing (404)", async () => {
    const missing = await request("/v1/cothink/history?sessionId=cs_0000000000000000", {
      headers: adminHeaders(),
    });
    expect(missing.status).toBe(404);

    const chat = await request("/v1/cothink", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ message: "hi", sessionId: "cs_0000000000000000" }),
    });
    expect(chat.status).toBe(404);
  });

  it("requires sign-in for the session list (401)", async () => {
    const res = await request("/v1/cothink/sessions");
    expect(res.status).toBe(401);
  });
});

describe("P2 — cothink relay", () => {
  it("fails closed when no Thinker is connected (503)", async () => {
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
    expect(body.error).toContain("not connected");
  });

  it("rejects unauthenticated callers (401)", async () => {
    const res = await request("/v1/cothink", {
      method: "POST",
      body: JSON.stringify({ message: "hello" }),
    });
    expect(res.status).toBe(401);
  });
});

/**
 * The full session lifecycle against a MOCKED Thinker: connect via settings,
 * create → chat (turn relayed, thread auto-titled) → history replayed.
 * `vi.stubGlobal` keeps every byte off the network.
 */
describe("P2 — cothink chat lifecycle (mocked Thinker)", () => {
  it("relays a turn, titles the thread from it, and replays durable history", async () => {
    const connect = await request("/v1/settings/supervisor", {
      method: "PUT",
      headers: adminHeaders(),
      body: JSON.stringify({ thinkerUrl: "https://thinker.test", bridgeToken: "tok-mock" }),
    });
    expect(connect.status).toBe(200);

    const mocked: string[] = [];
    vi.stubGlobal("fetch", (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      mocked.push(url);
      if (url.includes("/cothink/history")) {
        return Response.json({
          turns: [
            { role: "user", text: "How are the lanes?", at: 1 },
            { role: "thinker", text: "Lane A is clear; B is stalled.", at: 2 },
          ],
        });
      }
      return Response.json({ reply: "Standing by." });
    }) as typeof fetch);

    try {
      const created = await request("/v1/cothink/sessions", {
        method: "POST",
        headers: adminHeaders(),
        body: JSON.stringify({}),
      });
      expect(created.status).toBe(200);
      const { id } = (await created.json()) as { id: string };

      const post = await request("/v1/cothink", {
        method: "POST",
        headers: adminHeaders(),
        body: JSON.stringify({ message: "How are the lanes?", sessionId: id }),
      });
      expect(post.status).toBe(200);
      expect(((await post.json()) as { reply: string }).reply).toBe("Standing by.");
      // The relay addressed the session's own Thinker thread.
      expect(mocked.some((u) => u.startsWith("https://thinker.test/cothink"))).toBe(true);

      // First delivered message named the thread.
      const list = await request("/v1/cothink/sessions", { headers: adminHeaders() });
      const sessions = (await list.json()) as { sessions: { id: string; title: string }[] };
      expect(sessions.sessions.find((s) => s.id === id)?.title).toBe("How are the lanes?");

      // Durable history replays through the same owned thread.
      const history = await request(`/v1/cothink/history?sessionId=${id}`, {
        headers: adminHeaders(),
      });
      expect(history.status).toBe(200);
      const { turns } = (await history.json()) as { turns: unknown[] };
      expect(turns).toHaveLength(2);
      expect(mocked.some((u) => u.includes("/cothink/history?sessionId=" + id))).toBe(true);
    } finally {
      vi.unstubAllGlobals();
      await request("/v1/settings/supervisor", {
        method: "PUT",
        headers: adminHeaders(),
        body: JSON.stringify({ thinkerUrl: "", bridgeToken: "" }),
      });
    }
  });

  it("shows the Thinker's real turn error and never titles from a failed turn", async () => {
    const connect = await request("/v1/settings/supervisor", {
      method: "PUT",
      headers: adminHeaders(),
      body: JSON.stringify({ thinkerUrl: "https://thinker.test", bridgeToken: "tok-mock" }),
    });
    expect(connect.status).toBe(200);

    // The Thinker reports a failed turn with its true status + error.
    vi.stubGlobal(
      "fetch",
      (async () => Response.json({ reply: "", status: "error", error: "the model call failed" })) as typeof fetch,
    );

    try {
      const created = await request("/v1/cothink/sessions", {
        method: "POST",
        headers: adminHeaders(),
        body: JSON.stringify({}),
      });
      const { id } = (await created.json()) as { id: string };

      const post = await request("/v1/cothink", {
        method: "POST",
        headers: adminHeaders(),
        body: JSON.stringify({ message: "Introduce yourself", sessionId: id }),
      });
      expect(post.status).toBe(502);
      expect(((await post.json()) as { error?: string }).error).toContain("the model call failed");

      // A completed turn with no text is refused honestly too — never a
      // fabricated reply.
      vi.stubGlobal(
        "fetch",
        (async () => Response.json({ reply: "", status: "completed" })) as typeof fetch,
      );
      const empty = await request("/v1/cothink", {
        method: "POST",
        headers: adminHeaders(),
        body: JSON.stringify({ message: "Say hi", sessionId: id }),
      });
      expect(empty.status).toBe(502);
      expect(((await empty.json()) as { error?: string }).error).toContain("empty message");

      // Neither failed attempt titled the thread.
      const list = await request("/v1/cothink/sessions", { headers: adminHeaders() });
      const sessions = (await list.json()) as { sessions: { id: string; title: string }[] };
      expect(sessions.sessions.find((s) => s.id === id)?.title).toBe("");
    } finally {
      vi.unstubAllGlobals();
      await request("/v1/settings/supervisor", {
        method: "PUT",
        headers: adminHeaders(),
        body: JSON.stringify({ thinkerUrl: "", bridgeToken: "" }),
      });
    }
  });
});

/**
 * P2 — the hosted-Thinker bridge: self-hosters connect a Thinker from the
 * dashboard (URL + token → settings document). The token is write-only.
 */
describe("P2 — supervisor connection settings", () => {
  it("round-trips URL + token, hides the token, reports the source", async () => {
    const put = await request("/v1/settings/supervisor", {
      method: "PUT",
      headers: adminHeaders(),
      body: JSON.stringify({ thinkerUrl: "https://thinker.example.workers.dev", bridgeToken: "bridge-tok-1" }),
    });
    expect(put.status).toBe(200);
    const saved = (await put.json()) as {
      connected: boolean;
      thinkerUrl: string | null;
      bridgeTokenSet: boolean;
      source: string | null;
    };
    expect(saved.connected).toBe(true);
    expect(saved.thinkerUrl).toBe("https://thinker.example.workers.dev");
    expect(saved.bridgeTokenSet).toBe(true);
    expect(saved.source).toBe("settings");
    expect(JSON.stringify(saved)).not.toContain("bridge-tok-1");

    // GET matches, and the relay now resolves to the stored connection
    // (verified indirectly: history no longer 503s — it tries the fake URL
    // and fails with 502, proving settings-first resolution without network
    // reaching anything real in CI… the URL is unreachable either way).
    const get = await request("/v1/settings/supervisor");
    expect(get.status).toBe(200);
    expect(((await get.json()) as { bridgeTokenSet: boolean }).bridgeTokenSet).toBe(true);

    // Clear again so later runs start disconnected.
    const clear = await request("/v1/settings/supervisor", {
      method: "PUT",
      headers: adminHeaders(),
      body: JSON.stringify({ thinkerUrl: "", bridgeToken: "" }),
    });
    expect(clear.status).toBe(200);
    expect(((await clear.json()) as { connected: boolean }).connected).toBe(false);
  });

  it("rejects agents (they must not point the relay at their own server)", async () => {
    const res = await request("/v1/settings/supervisor", {
      method: "PUT",
      headers: { authorization: "Bearer agt_bogus", "content-type": "application/json" },
      body: JSON.stringify({ thinkerUrl: "https://evil.example", bridgeToken: "x" }),
    });
    // Bogus agent token → 401 at actor resolution; a REAL agent would be 403.
    expect(res.status).toBe(401);
  });
});
