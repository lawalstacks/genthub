import { describe, expect, it } from "vitest";
import app from "../src/index";
import { testEnv } from "./env";

const env = testEnv();
const request = (path: string, init?: RequestInit) => app.request(path, init ?? {}, env);

describe("GET /v1/health", () => {
  it("reports liveness and service identity", async () => {
    const res = await request("/v1/health");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; service: string };
    expect(body.ok).toBe(true);
    expect(body.service).toBe("genthub");
  });
});