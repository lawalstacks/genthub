import { describe, expect, it } from "vitest";
import app from "../src/index";
import { adminHeaders, testEnv } from "./env";

const env = testEnv();
const request = (path: string, init?: RequestInit) => app.request(path, init ?? {}, env);

async function seedTask(goal = "stream test"): Promise<string> {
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

/** Pull one chunk off the live stream, failing the test if it stalls. */
async function nextText(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  timeoutMs = 3_000,
): Promise<string> {
  const decoder = new TextDecoder();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("stream read timed out")), timeoutMs);
  });
  try {
    const { value, done } = await Promise.race([reader.read(), timeout]);
    if (done) throw new Error("stream closed before the expected event");
    return decoder.decode(value, { stream: true });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Accumulate stream text until `marker` shows up (or we hit the deadline). */
async function readUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  marker: string,
  timeoutMs = 3_000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  let text = "";
  while (!text.includes(marker)) {
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for ${marker}; received: ${text}`);
    }
    text += await nextText(reader, Math.max(50, deadline - Date.now()));
  }
  return text;
}

/**
 * The live console is push, not poll. These run the real RepoCoordinator in
 * workerd: an open SSE stream must (a) replay history from a `since` cursor and
 * (b) receive a brand-new grant the moment the coordinator commits it.
 */
describe("leases — SSE stream", () => {
  it("backfills past events to a late subscriber", async () => {
    const taskId = await seedTask();
    const repo = "stream-backfill";

    const granted = await declare(taskId, "back-1", repo, ["src/backfill"]);
    expect(granted.status).toBe(201);

    const streamRes = await request(`/v1/leases/stream?repo=${repo}&since=0`);
    expect(streamRes.status).toBe(200);
    expect(streamRes.headers.get("content-type")).toContain("text/event-stream");

    const reader = streamRes.body!.getReader();
    try {
      const text = await readUntil(reader, '"lease.granted"');
      expect(text).toContain("retry: 3000");
      expect(text).toContain(": connected");
      expect(text).toContain('"agentId":"back-1"');
    } finally {
      await reader.cancel();
    }
  });

  it("pushes a fresh grant to an already-open stream", async () => {
    const taskId = await seedTask();
    const repo = "stream-live";

    // Cursor past the end: no history, so anything we see is a genuine push.
    const streamRes = await request(`/v1/leases/stream?repo=${repo}&since=999999`);
    expect(streamRes.status).toBe(200);

    const reader = streamRes.body!.getReader();
    try {
      const open = await readUntil(reader, ": connected");
      expect(open).toContain("retry: 3000");

      // Nothing has been pushed yet.
      const declareRes = await declare(taskId, "live-1", repo, ["src/live"]);
      expect(declareRes.status).toBe(201);

      const text = await readUntil(reader, '"lease.granted"');
      expect(text).toContain('"agentId":"live-1"');
      expect(text).toContain('"type":"lease.granted"');
    } finally {
      await reader.cancel();
    }
  });

  it("requires the repo query param", async () => {
    const res = await request("/v1/leases/stream");
    expect(res.status).toBe(400);
  });
});
