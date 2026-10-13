import { describe, expect, it } from "vitest";
import { SELF } from "cloudflare:test";
import app from "../src/index";
import { adminHeaders, testEnv } from "./env";

const env = testEnv();
const request = (path: string, init?: RequestInit) => app.request(path, init ?? {}, env);

async function seedTask(goal = "ws test"): Promise<string> {
  const res = await request("/v1/tasks", {
    method: "POST",
    headers: adminHeaders(),
    body: JSON.stringify({ goal }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { task: { id: string } }).task.id;
}

function declare(taskId: string, agentId: string, repo: string, paths: string[]) {
  return request("/v1/changes", {
    method: "POST",
    headers: adminHeaders(),
    body: JSON.stringify({
      taskId,
      agentId,
      repoName: repo,
      intent: "work",
      scope: { mode: "exclusive", paths },
    }),
  });
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Poll the collected frames until `predicate` holds, or fail loudly. */
async function waitFor(
  frames: string[],
  predicate: (joined: string) => boolean,
  timeoutMs = 3_000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const joined = frames.join("\n");
    if (predicate(joined)) return joined;
    await delay(25);
  }
  throw new Error(`timed out waiting for event; received: ${frames.join("\n")}`);
}

async function openFeed(repo: string, since = 0): Promise<{ ws: WebSocket; frames: string[] }> {
  const res = await SELF.fetch(`https://genthub.test/v1/leases/stream?repo=${repo}&since=${since}`, {
    headers: { Upgrade: "websocket" },
  });
  expect(res.status).toBe(101);
  const ws = res.webSocket;
  expect(ws).toBeTruthy();
  ws!.accept();
  const frames: string[] = [];
  ws!.addEventListener("message", (event) => {
    frames.push(String(event.data));
  });
  return { ws: ws!, frames };
}

/**
 * The live console is push, not poll. The coordinator serves it over a
 * hibernatable WebSocket (so the Durable Object can sleep while idle) and falls
 * back to Server-Sent Events otherwise.
 */
describe("leases — live feed", () => {
  it("upgrades to a hibernatable WebSocket and backfills history", async () => {
    const taskId = await seedTask();
    const repo = "ws-backfill";
    expect((await declare(taskId, "ws-back-1", repo, ["src/ws-back"])).status).toBe(201);

    const { ws, frames } = await openFeed(repo, 0);
    try {
      const text = await waitFor(frames, (t) => t.includes('"lease.granted"'));
      expect(text).toContain('"agentId":"ws-back-1"');
    } finally {
      ws.close();
    }
  });

  it("pushes a fresh grant to an already-open WebSocket", async () => {
    const taskId = await seedTask();
    const repo = "ws-live";

    // Cursor past the end: no history, so anything observed is a genuine push.
    const { ws, frames } = await openFeed(repo, 999_999);
    try {
      await delay(150);
      expect(frames.join("\n")).not.toContain("lease.granted");

      expect((await declare(taskId, "ws-live-1", repo, ["src/ws-live"])).status).toBe(201);

      const text = await waitFor(frames, (t) => t.includes('"lease.granted"'));
      expect(text).toContain('"agentId":"ws-live-1"');
      expect(text).toContain('"type":"lease.granted"');
    } finally {
      ws.close();
    }
  });

  it("falls back to Server-Sent Events when the client does not upgrade", async () => {
    const res = await request("/v1/leases/stream?repo=ws-sse-fallback&since=0");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    await res.body?.cancel();
  });

  it("requires the repo query param", async () => {
    const res = await request("/v1/leases/stream");
    expect(res.status).toBe(400);
  });
});
