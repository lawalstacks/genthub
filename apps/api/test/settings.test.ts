import { describe, expect, it } from "vitest";
import app from "../src/index";
import { adminHeaders, queryD1, testEnv } from "./env";
import { settingsService, DEFAULT_AI_MODEL } from "../src/modules/settings/settings.service";
import { buildRunnerRequest } from "../src/modules/runs/run.workflow";

const env = testEnv();
const request = (path: string, init?: RequestInit) => app.request(path, init ?? {}, env);

const KEY = "sk-super-secret-do-not-leak";

/**
 * One helper for every write: method + merged headers live in RequestInit so
 * auth headers can never be clobbered by a later spread.
 */
const call = (method: string, body: unknown, extra?: Record<string, string>): RequestInit => ({
  method,
  headers: { "content-type": "application/json", ...extra },
  body: JSON.stringify(body),
});
const post = (body: unknown, extra?: Record<string, string>): RequestInit =>
  call("POST", body, extra);
const put = (body: unknown, extra?: Record<string, string>): RequestInit =>
  call("PUT", body, extra);

/** Dev-mode magic-link sign-in (mirrors auth.test.ts). */
async function signIn(email: string): Promise<{ cookie: string; userId: string }> {
  const req = await request("/v1/auth/magic-link/request", post({ email }));
  expect(req.status).toBe(200);
  const body = (await req.json()) as { code?: string };
  const out = await request("/v1/auth/magic-link/verify", post({ email, code: body.code }));
  expect(out.status).toBe(200);
  const cookie = out.headers.get("set-cookie") ?? "";
  expect(cookie).toContain("gh_session=");
  const payload = (await out.json()) as { user: { id: string } };
  return { cookie, userId: payload.user.id };
}

/** The session cookie reduced to a sendable `cookie` header. */
const session = (setCookie: string): Record<string, string> => ({
  cookie: setCookie.split(";")[0]!,
});

describe("settings — model configuration (BYOK)", () => {
  it("defaults to Workers AI with no configuration at all", async () => {
    const res = await request("/v1/settings/model");
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      mode: "workers-ai",
      baseUrl: null,
      model: null,
      apiKeySet: false,
      aiModel: DEFAULT_AI_MODEL,
      updatedAt: null,
    });
  });

  it("rejects unauthenticated writes", async () => {
    const res = await request(
      "/v1/settings/model",
      put({ baseUrl: "https://example.com/v1", model: "m" }),
    );
    expect(res.status).toBe(401);
  });

  it("saves a custom endpoint and masks the key in every response", async () => {
    const { cookie } = await signIn("owner@example.com");
    const res = await request(
      "/v1/settings/model",
      put(
        {
          baseUrl: "https://openrouter.example/api/v1",
          model: "acme/large",
          providerLabel: "Acme",
          apiKey: KEY,
        },
        session(cookie),
      ),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      mode: "custom",
      baseUrl: "https://openrouter.example/api/v1",
      model: "acme/large",
      providerLabel: "Acme",
      apiKeySet: true,
    });
    // The key is write-only: not a field, not in the serialized response.
    expect("apiKey" in body).toBe(false);
    expect(JSON.stringify(body)).not.toContain(KEY);
  });

  it("keeps the key out of the public read too, while flagging it as set", async () => {
    const res = await request("/v1/settings/model");
    const raw = await res.text();
    expect(raw).not.toContain(KEY);
    const body = JSON.parse(raw) as Record<string, unknown>;
    expect(body.apiKeySet).toBe(true);
    expect(body.mode).toBe("custom");
  });

  it("persists the document and the owning user in D1", async () => {
    const rows = await queryD1<{ v: string; created_by: string | null }>(
      "SELECT v, created_by FROM settings WHERE k = ?",
      "model",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.v).toContain(KEY); // at rest (D1-encrypted in production)
    expect(rows[0]!.created_by).toBeTruthy();
  });

  it("denies writes from another signed-in user (owner-scoped)", async () => {
    const { cookie } = await signIn("intruder@example.com");
    const res = await request(
      "/v1/settings/model",
      put(
        { baseUrl: "https://evil.example/v1", model: "x", apiKey: "stolen" },
        session(cookie),
      ),
    );
    expect(res.status).toBe(403);
  });

  it("lets the admin change it anyway", async () => {
    const res = await request(
      "/v1/settings/model",
      put(
        {
          baseUrl: "https://openrouter.example/api/v1",
          model: "acme/large-2",
          providerLabel: "Acme",
        },
        adminHeaders(),
      ),
    );
    expect(res.status).toBe(200);
    // apiKey omitted → the stored key survives.
    expect(((await res.json()) as { apiKeySet: boolean }).apiKeySet).toBe(true);
  });

  it("rejects a half-configured endpoint (baseUrl without model)", async () => {
    const res = await request(
      "/v1/settings/model",
      put({ baseUrl: "https://example.com/v1" }, adminHeaders()),
    );
    expect(res.status).toBe(400);
  });

  it("rejects an apiKey with no endpoint to attach it to", async () => {
    const res = await request("/v1/settings/model", put({ apiKey: KEY }, adminHeaders()));
    expect(res.status).toBe(400);
  });

  it("rejects a non-http baseUrl", async () => {
    const res = await request(
      "/v1/settings/model",
      put({ baseUrl: "ftp://example.com", model: "m" }, adminHeaders()),
    );
    expect(res.status).toBe(400);
  });

  it("clears the key explicitly with an empty string, keeping the endpoint", async () => {
    const res = await request(
      "/v1/settings/model",
      put(
        {
          baseUrl: "https://openrouter.example/api/v1",
          model: "acme/large-2",
          providerLabel: "Acme",
          apiKey: "",
        },
        adminHeaders(),
      ),
    );
    expect(res.status).toBe(200);
    expect(((await res.json()) as { apiKeySet: boolean }).apiKeySet).toBe(false);
  });

  it("clears everything with an empty body, returning to the fallback", async () => {
    const res = await request("/v1/settings/model", put({}, adminHeaders()));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ mode: "workers-ai", baseUrl: null, apiKeySet: false });
    expect(body.updatedAt).toBeNull();

    const rows = await queryD1("SELECT k FROM settings WHERE k = ?", "model");
    expect(rows).toHaveLength(0);
  });

  it("denies agents the platform model configuration outright", async () => {
    const reg = await request(
      "/v1/agents",
      post({ id: "agent-byok", name: "byok-agent", trustTier: 0 }, adminHeaders()),
    );
    expect(reg.status).toBe(201);
    const { token } = (await reg.json()) as { token?: string };
    expect(token).toBeTruthy();

    const res = await request(
      "/v1/settings/model",
      put(
        { baseUrl: "https://attacker.example/v1", model: "m", apiKey: KEY },
        { authorization: `Bearer ${token}` },
      ),
    );
    expect(res.status).toBe(403);
  });

  it("resolves the per-run instruction: fallback by default, custom when set", async () => {
    const service = settingsService(env);
    expect(await service.modelForRun()).toEqual({
      mode: "workers-ai",
      model: DEFAULT_AI_MODEL,
    });

    await request(
      "/v1/settings/model",
      put(
        {
          baseUrl: "https://openrouter.example/api/v1",
          model: "acme/large-2",
          apiKey: KEY,
        },
        adminHeaders(),
      ),
    );
    expect(await service.modelForRun()).toEqual({
      mode: "custom",
      baseUrl: "https://openrouter.example/api/v1",
      model: "acme/large-2",
      apiKey: KEY,
    });
  });

  it("carries the model instruction onto the runner request", () => {
    const run = {
      repoName: "demo",
      taskId: "t1",
      goal: "add health",
      agentId: null as string | null,
      forkRepo: "run-abc",
    };
    const input = { paths: ["src"], intent: "add health", targetRef: "main" } as Parameters<
      typeof buildRunnerRequest
    >[1];
    const model = { mode: "custom" as const, baseUrl: "https://x/v1", model: "m", apiKey: KEY };

    const withModel = buildRunnerRequest(run, input, model);
    expect(withModel.model).toEqual(model);

    const without = buildRunnerRequest(run, input);
    expect(without.model).toBeUndefined();
    expect(JSON.stringify(without)).not.toContain(KEY);
  });
});
