import { afterEach, describe, expect, it, vi } from "vitest";
import app from "../src/index";
import { adminHeaders, testEnv } from "./env";

/**
 * POST /v1/repos/{name}/seed — the remedy for `repo_unseeded`.
 *
 * A Worker cannot write git content (the Artifacts binding is read-only for
 * content), so the API owns the decision and the runner's container executes
 * the git. These tests pin the API's half of that contract: existence,
 * ownership, path safety, and how the runner is called — with the shared
 * secret, exactly once, and never for a request that should fail locally.
 */
const env = testEnv();
const request = (path: string, init?: RequestInit) => app.request(path, init ?? {}, env);

const post = (body: unknown, extra?: Record<string, string>): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json", ...extra },
  body: JSON.stringify(body),
});

/** Every fetch the app performed, so tests can assert the runner was skipped. */
const calls: Array<{ url: string; init?: RequestInit }> = [];

/** Stub global fetch so only the runner endpoint is answered. */
function stubRunner(
  respond: (body: Record<string, unknown>) => { status?: number; json: unknown },
): void {
  vi.stubGlobal("fetch", (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url !== "https://runner.test/seed") throw new Error(`unexpected fetch: ${url}`);
    const sent = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    const { status, json } = respond(sent);
    return Response.json(json, { status: status ?? 200 });
  }) as unknown as typeof fetch);
}

const seedCalls = () => calls.filter((c) => c.url === "https://runner.test/seed");

async function createRepo(name: string, headers = adminHeaders()): Promise<void> {
  const res = await request("/v1/repos", post({ name }, headers));
  expect([201, 409]).toContain(res.status);
}

/** Magic-link sign-in in dev mode (same dance auth.test.ts uses). */
async function signIn(email: string): Promise<{ cookie: string }> {
  const req = await request("/v1/auth/magic-link/request", post({ email }));
  const body = (await req.json()) as { mode: string; code: string };
  expect(body.mode).toBe("dev");
  const out = await request("/v1/auth/magic-link/verify", post({ email, code: body.code }));
  expect(out.status).toBe(200);
  const cookie = (out.headers.get("set-cookie") ?? "").split(";")[0]!;
  return { cookie };
}

const authCookie = (setCookie: string) => ({ cookie: setCookie, "content-type": "application/json" });

afterEach(() => {
  vi.unstubAllGlobals();
  calls.length = 0;
});

describe("POST /v1/repos/{name}/seed", () => {
  it("delegates to the runner with the shared secret and returns the root commit", async () => {
    await createRepo("seed-basic");
    stubRunner(() => ({
      json: { repo: "seed-basic", ref: "main", seeded: true, commit: "c".repeat(40) },
    }));

    const res = await request("/v1/repos/seed-basic/seed", post({}, adminHeaders()));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      repo: "seed-basic",
      ref: "main",
      seeded: true,
      commit: "c".repeat(40),
    });

    expect(seedCalls()).toHaveLength(1);
    const [call] = seedCalls();
    const headers = new Headers(call!.init?.headers);
    expect(headers.get("x-genthub-runner-secret")).toBe("test-runner-secret");
    const sent = JSON.parse(String(call!.init?.body)) as Record<string, unknown>;
    expect(sent.repo).toBe("seed-basic");
    expect(sent.targetRef).toBe("main");
  });

  it("is idempotent: an already-seeded repo reports seeded:false", async () => {
    await createRepo("seed-idempotent");
    stubRunner(() => ({ json: { repo: "seed-idempotent", ref: "main", seeded: false } }));

    const res = await request("/v1/repos/seed-idempotent/seed", post({}, adminHeaders()));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { seeded: boolean; commit?: string };
    expect(body.seeded).toBe(false);
    expect(body.commit).toBeUndefined();
  });

  it("passes targetRef and initial files through to the runner", async () => {
    await createRepo("seed-passthrough");
    stubRunner(() => ({ json: { repo: "seed-passthrough", ref: "staging", seeded: true, commit: "d" } }));

    const res = await request(
      "/v1/repos/seed-passthrough/seed",
      post(
        { targetRef: "staging", files: { "docs/START.md": "# start" } },
        adminHeaders(),
      ),
    );
    expect(res.status).toBe(200);
    const sent = JSON.parse(String(seedCalls()[0]!.init?.body)) as Record<string, unknown>;
    expect(sent.targetRef).toBe("staging");
    expect(sent.files).toEqual({ "docs/START.md": "# start" });
  });

  it("404s an unknown repo without ever calling the runner", async () => {
    stubRunner(() => ({ json: {} }));
    const res = await request("/v1/repos/seed-no-such-repo/seed", post({}, adminHeaders()));
    expect(res.status).toBe(404);
    expect(seedCalls()).toHaveLength(0);
  });

  it("403s a non-owner — seeding writes repo content, like a write token", async () => {
    const alice = await signIn("seed-alice@example.com");
    const bob = await signIn("seed-bob@example.com");
    await createRepo("seed-owned", authCookie(alice.cookie));
    stubRunner(() => ({ json: {} }));

    const res = await request("/v1/repos/seed-owned/seed", post({}, authCookie(bob.cookie)));
    expect(res.status).toBe(403);
    expect(((await res.json()) as { code?: string }).code).toBe("not_owner");
    expect(seedCalls()).toHaveLength(0);

    // The owner can seed their own repo.
    const owner = await request("/v1/repos/seed-owned/seed", post({}, authCookie(alice.cookie)));
    expect(owner.status).toBe(200);
    expect(seedCalls()).toHaveLength(1);
  });

  it("400s an unsafe file path before calling the runner", async () => {
    await createRepo("seed-unsafe");
    stubRunner(() => ({ json: {} }));

    const res = await request(
      "/v1/repos/seed-unsafe/seed",
      post({ files: { "../escape.md": "nope" } }, adminHeaders()),
    );
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code?: string }).code).toBe("invalid_path");
    expect(seedCalls()).toHaveLength(0);
  });

  it("surfaces a runner failure as 502 with its detail", async () => {
    await createRepo("seed-broken");
    stubRunner(() => ({
      status: 502,
      json: { error: "seed push failed", stderr: "hint: non-fast-forward" },
    }));

    const res = await request("/v1/repos/seed-broken/seed", post({}, adminHeaders()));
    expect(res.status).toBe(502);
    const body = (await res.json()) as { code?: string; error?: string };
    expect(body.code).toBe("seed_failed");
    expect(body.error).toContain("seed push failed");
    expect(body.error).toContain("hint: non-fast-forward");
  });
});
