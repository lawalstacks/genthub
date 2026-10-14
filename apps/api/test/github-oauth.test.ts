import { afterEach, describe, expect, it, vi } from "vitest";
import app from "../src/index";
import { verifyOAuthState, verifySessionCookie } from "../src/lib/session";
import { queryD1, testEnv } from "./env";

const REDIRECT_URI = "https://example.test/v1/auth/github/callback";

/** Test env wired with creds so the GitHub provider turns on. */
function ghEnv(overrides: Partial<Env> = {}): Env {
  return {
    ...testEnv(),
    GITHUB_CLIENT_ID: "test-client-id",
    GITHUB_CLIENT_SECRET: "test-client-secret",
    GITHUB_REDIRECT_URI: REDIRECT_URI,
    ...overrides,
  };
}

interface GithubEmail {
  email: string;
  primary: boolean;
  verified: boolean;
}

/** Stub the three GitHub endpoints: token exchange, profile, emails. */
function stubGithub(
  profile: { id: number; login: string; email: string | null } = {
    id: 42,
    login: "octocat",
    email: null,
  },
  emails: GithubEmail[] = [{ email: "octo@example.com", primary: true, verified: true }],
) {
  vi.stubGlobal("fetch", (async (input: Parameters<typeof fetch>[0]) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    if (url.includes("/login/oauth/access_token")) {
      return json({ access_token: "gho_test_token", token_type: "bearer" });
    }
    if (url.endsWith("/user/emails")) return json(emails);
    if (url.endsWith("/api.github.com/user")) return json(profile);
    throw new Error(`github-oauth.test: unexpected fetch: ${url}`);
  }) as typeof fetch);
}

async function startState(env: Env = ghEnv()): Promise<string> {
  const res = await app.request("/v1/auth/github/start", {}, env);
  expect(res.status).toBe(200);
  const body = (await res.json()) as { state: string };
  return body.state;
}

afterEach(() => vi.unstubAllGlobals());

describe("auth — GitHub OAuth", () => {
  it("start: 503 github_not_configured until credentials land", async () => {
    const res = await app.request("/v1/auth/github/start", {}, testEnv());
    expect(res.status).toBe(503);
    expect(((await res.json()) as { code?: string }).code).toBe("github_not_configured");
  });

  it("start: returns a GitHub authorize URL with a verifiable signed state", async () => {
    const env = ghEnv();
    const res = await app.request("/v1/auth/github/start", {}, env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { url: string; state: string };
    expect(body.url).toContain("https://github.com/login/oauth/authorize");
    expect(body.url).toContain("client_id=test-client-id");
    expect(body.url).toContain(`redirect_uri=${encodeURIComponent(REDIRECT_URI)}`);
    expect(body.url).toContain("scope=read%3Auser+user%3Aemail");

    const recovered = await verifyOAuthState(body.state, env.SESSION_SECRET!);
    expect(recovered).toBeTruthy();
  });

  it("session: advertises the github provider once credentials are set", async () => {
    const res = await app.request("/v1/session", {}, ghEnv());
    const body = (await res.json()) as { providers: { github: boolean } };
    expect(body.providers.github).toBe(true);
  });

  it("callback: rejects a forged or expired state", async () => {
    stubGithub();
    const res = await app.request(
      "/v1/auth/github/callback?code=gho_code&state=forged",
      {},
      ghEnv(),
    );
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code?: string }).code).toBe("invalid_state");
  });

  it("callback: rejects a valid state with no authorization code", async () => {
    stubGithub();
    const state = await startState();
    const res = await app.request(
      `/v1/auth/github/callback?state=${encodeURIComponent(state)}`,
      {},
      ghEnv(),
    );
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code?: string }).code).toBe("missing_code");
  });

  it("callback: full flow mints a session and lands the user in the app", async () => {
    stubGithub();
    const state = await startState();
    const res = await app.request(
      `/v1/auth/github/callback?code=gho_code&state=${encodeURIComponent(state)}`,
      {},
      ghEnv(),
    );
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/playground");
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("gh_session=");

    const me = await app.request(
      "/v1/session",
      { headers: { cookie: cookie.split(";")[0]! } },
      ghEnv(),
    );
    const body = (await me.json()) as { user: { email: string; handle: string } };
    expect(body.user?.email).toBe("octo@example.com");
    expect(body.user?.handle).toBe("octocat");
  });

  it("callback: links the GitHub identity to an existing user row by email", async () => {
    const env = ghEnv();
    stubGithub(
      { id: 43, login: "existing-gh", email: null },
      [{ email: "octo@existing.example.com", primary: true, verified: true }],
    );
    await queryD1(
      "INSERT INTO users (id, email, handle, created_at) VALUES (?, ?, ?, ?)",
      "gh-existing",
      "octo@existing.example.com",
      "existing-gh",
      Date.now(),
    );
    const state = await startState(env);
    const res = await app.request(
      `/v1/auth/github/callback?code=gho_code&state=${encodeURIComponent(state)}`,
      {},
      env,
    );
    expect(res.status).toBe(302);
    const cookie = res.headers.get("set-cookie") ?? "";
    const token = cookie.split(";")[0]!.replace(/^gh_session=/, "");
    const payload = await verifySessionCookie(token, env.SESSION_SECRET!);
    expect(payload?.uid).toBe("gh-existing");
  });

  it("callback: honors a safe in-app next path and neutralizes open-redirect attempts", async () => {
    stubGithub();
    const state = await startState();

    const safe = await app.request(
      `/v1/auth/github/callback?code=gho_code&state=${encodeURIComponent(state)}&next=${encodeURIComponent("/playground/coordination")}`,
      {},
      ghEnv(),
    );
    expect(safe.status).toBe(302);
    expect(safe.headers.get("location")).toBe("/playground/coordination");

    const evil = await app.request(
      `/v1/auth/github/callback?code=gho_code&state=${encodeURIComponent(state)}&next=${encodeURIComponent("//evil.example.com")}`,
      {},
      ghEnv(),
    );
    expect(evil.status).toBe(302);
    expect(evil.headers.get("location")).toBe("/playground");
  });

  it("callback: reports github_cancelled when the user declines at GitHub", async () => {
    stubGithub();
    const res = await app.request("/v1/auth/github/callback?error=access_denied", {}, ghEnv());
    expect(res.status).toBe(401);
    expect(((await res.json()) as { code?: string }).code).toBe("github_cancelled");
  });
});