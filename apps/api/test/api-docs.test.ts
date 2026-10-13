import { describe, expect, it } from "vitest";
import app from "../src/index";
import { adminHeaders, testEnv } from "./env";

const env = testEnv();
const request = (path: string, init?: RequestInit) => app.request(path, init ?? {}, env);

describe("API documentation — Hono OpenAPI + Scalar", () => {
  it("serves a valid OpenAPI document covering every module", async () => {
    const res = await request("/v1/openapi.json");
    expect(res.status).toBe(200);

    const doc = (await res.json()) as {
      openapi: string;
      info: { title: string };
      paths: Record<string, unknown>;
    };
    expect(doc.info.title).toBe("Genthub API");
    const paths = Object.keys(doc.paths);
    for (const segment of ["repos", "tasks", "changes", "leases"]) {
      expect(paths.some((p) => p.includes(segment))).toBe(true);
    }
  });

  it("serves the Scalar reference UI", async () => {
    const res = await request("/v1/reference");
    expect(res.status).toBe(200);
    const html = (await res.text()).toLowerCase();
    expect(html).toContain("scalar");
  });
});

describe("request validators", () => {
  it("rejects an invalid scope mode with a structured 400", async () => {
    const res = await request("/v1/changes", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({
        taskId: "t",
        agentId: "a",
        repoName: "r",
        intent: "x",
        scope: { mode: "bogus", paths: ["src/a"] },
      }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; issues: unknown[] };
    expect(body.error).toBe("validation_error");
    expect(Array.isArray(body.issues)).toBe(true);
  });

  it("rejects an invalid repo name at the edge", async () => {
    const res = await request("/v1/repos", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ name: "Not Valid!" }),
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe("validation_error");
  });

  it("rejects a task without a goal", async () => {
    const res = await request("/v1/tasks", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe("validation_error");
  });
});
