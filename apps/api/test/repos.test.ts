import { describe, expect, it } from "vitest";
import app from "../src/index";
import { adminHeaders, testEnv, queryD1 } from "./env";

const env = testEnv();
const request = (path: string, init?: RequestInit) => app.request(path, init ?? {}, env);

describe("repos — Artifacts repo lifecycle", () => {
  it("protects POST /v1/repos behind admin auth", async () => {
    const res = await request("/v1/repos", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "sneaky" }),
    });
    expect(res.status).toBe(401);
  });

  it("requires a name", async () => {
    const res = await request("/v1/repos", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe("validation_error");
  });

  it("rejects invalid repo names", async () => {
    for (const name of ["BadName", "has_underscore", "a b", "UPPER"]) {
      const res = await request("/v1/repos", {
        method: "POST",
        headers: adminHeaders(),
        body: JSON.stringify({ name }),
      });
      expect(res.status).toBe(400);
    }
  });

  it("creates a repo with remote + write token", async () => {
    const res = await request("/v1/repos", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ name: "demo-app", description: "test repo" }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      name: string;
      remote: string;
      defaultBranch: string;
      token: string;
    };
    expect(body.name).toBe("demo-app");
    expect(body.remote).toContain("demo-app");
    expect(body.defaultBranch).toBe("main");
    expect(body.token).toBeTruthy();
  });

  it("lists created repos", async () => {
    await request("/v1/repos", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ name: "listed-repo" }),
    });
    const res = await request("/v1/repos");
    expect(res.status).toBe(200);
    const { repos } = (await res.json()) as { repos: Array<{ name: string }> };
    expect(repos.some((r) => r.name === "listed-repo")).toBe(true);
  });

  it("forks a source repo into an isolated working copy", async () => {
    await request("/v1/repos", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ name: "starter" }),
    });
    const res = await request("/v1/repos/starter/fork", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ name: "agent-42-working" }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { name: string; remote: string; token: string };
    expect(body.name).toBe("agent-42-working");
    expect(body.token).toBeTruthy();
  });

  it("mints a scoped token and clamps ttl to [60, 86400]", async () => {
    await request("/v1/repos", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ name: "tok-repo" }),
    });

    const clamped = await request("/v1/repos/tok-repo/tokens", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ scope: "write", ttl: 5 }),
    });
    expect(clamped.status).toBe(201);
    const clampedBody = (await clamped.json()) as { ttlSeconds: number; token: string; expiresAt: string };
    expect(clampedBody.ttlSeconds).toBe(60);
    expect(clampedBody.token).toBeTruthy();
    expect(new Date(clampedBody.expiresAt).getTime()).toBeGreaterThan(Date.now());

    const capped = await request("/v1/repos/tok-repo/tokens", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ ttl: 999_999 }),
    });
    expect(((await capped.json()) as { ttlSeconds: number }).ttlSeconds).toBe(86_400);
  });

  it("returns 400 when minting a token for a missing repo", async () => {
    const res = await request("/v1/repos/no-such-repo/tokens", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
  });

  it("requires auth to delete a repo", async () => {
    await request("/v1/repos", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ name: "protected-delete" }),
    });
    const res = await request("/v1/repos/protected-delete", { method: "DELETE" });
    expect(res.status).toBe(401);
  });

  it("deletes a repo and 404s on a second attempt", async () => {
    await request("/v1/repos", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ name: "delete-me" }),
    });

    const res = await request("/v1/repos/delete-me", {
      method: "DELETE",
      headers: adminHeaders(),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { repo: string; deleted: boolean };
    expect(body.repo).toBe("delete-me");
    expect(body.deleted).toBe(true);

    // Gone from the listing, and a repeat delete is a 404.
    const list = await request("/v1/repos");
    const { repos } = (await list.json()) as { repos: Array<{ name: string }> };
    expect(repos.some((r) => r.name === "delete-me")).toBe(false);

    const again = await request("/v1/repos/delete-me", {
      method: "DELETE",
      headers: adminHeaders(),
    });
    expect(again.status).toBe(404);
  });

  it("requires auth to import a repo", async () => {
    const res = await request("/v1/repos/import", {
      method: "POST",
      body: JSON.stringify({ url: "https://github.com/owner/repo.git", name: "imported" }),
    });
    expect(res.status).toBe(401);
  });

  it("imports a public remote and lists it", async () => {
    const res = await request("/v1/repos/import", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({
        url: "https://github.com/owner/repo.git",
        name: "imported",
        branch: "main",
      }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { name: string; remote: string; token: string };
    expect(body.name).toBe("imported");
    expect(body.token).toBe("tok-imported");

    const list = await request("/v1/repos");
    const { repos } = (await list.json()) as { repos: Array<{ name: string }> };
    expect(repos.some((r) => r.name === "imported")).toBe(true);
  });

  it("maps a private remote to a clear 400", async () => {
    const artifacts = env.ARTIFACTS as unknown as {
      import: () => Promise<unknown>;
    };
    const original = artifacts.import;
    artifacts.import = async () => {
      const e = new Error("authentication required") as Error & { code: string };
      e.code = "REMOTE_AUTH_REQUIRED";
      throw e;
    };
    try {
      const res = await request("/v1/repos/import", {
        method: "POST",
        headers: adminHeaders(),
        body: JSON.stringify({ url: "https://github.com/owner/private.git", name: "nope" }),
      });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { code: string }).code).toBe("remote_auth_required");
    } finally {
      artifacts.import = original;
    }
  });
});

describe("D1 persistence", () => {
  it("runs real SQL against the emulated D1 with migrations applied", async () => {
    // D1 here is Miniflare's SQLite-backed emulation. These tables only exist
    // if our real migration (migrations/0000_odd_chameleon.sql) was applied by
    // the pool on startup — this asserts the whole pipeline.
    const rows = await queryD1<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('agents', 'changes', 'tasks') ORDER BY name",
    );
    expect(rows.map((r) => r.name)).toEqual(["agents", "changes", "tasks"]);
  });
});