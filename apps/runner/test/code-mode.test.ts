import { env as runtimeEnv } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import runner from "../src/index";

/**
 * Code Mode tests (2.2) — the full brain path: model output → sandboxed
 * Dynamic Worker execution (a REAL env.LOADER, local workerd) → validation.
 * No network is involved: the "model" is a stubbed env.AI whose completion is a
 * ready-made program, exactly the shape a Workers AI chat completion returns.
 */

const LOADER = (runtimeEnv as unknown as { LOADER?: unknown }).LOADER;
type RunnerEnv = Parameters<typeof runner.fetch>[1];

const SECRET = "test-runner-secret";

function testEnv(overrides: Record<string, unknown> = {}): RunnerEnv {
  return {
    LOADER,
    RUNNER_SECRET: SECRET,
    GENTHUB_URL: "https://api.test",
    ...overrides,
  } as unknown as RunnerEnv;
}

/** A stubbed Workers AI whose completion is a ready-made program. */
const ai = (program: string) => ({ run: async () => ({ response: program }) });

const call = (path: string, body: unknown, e: RunnerEnv, secret = SECRET): Promise<Response> =>
  runner.fetch(
    new Request(`https://runner.test${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-genthub-runner-secret": secret },
      body: JSON.stringify(body),
    }),
    e,
  );

const planRequest = (overrides: Record<string, unknown> = {}) => ({
  goal: "add a greeting",
  intent: "add a greeting",
  paths: ["src/notes"],
  context: { tree: ["README.md"], files: [{ path: "README.md", content: "# hi\n" }] },
  ...overrides,
});

/** A well-formed program: one in-scope file derived from the context. */
const GOOD_PROGRAM = `
export default async function plan(ctx) {
  return {
    files: [{ path: ctx.scope[0] + "/hello.md", content: "# " + ctx.goal + "\\n" }],
    summary: "wrote a greeting note",
    message: "docs: add a greeting note",
  };
}
`;

describe("POST /plan — Code Mode", () => {
  it("executes the model program in the Dynamic Worker and returns scoped edits", async () => {
    const res = await call("/plan", planRequest(), testEnv({ AI: ai(GOOD_PROGRAM) }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      files: { path: string; content: string }[];
      summary: string;
      message: string;
      source: string;
      model: string;
    };
    expect(body.files).toEqual([{ path: "src/notes/hello.md", content: "# add a greeting\n" }]);
    expect(body.summary).toBe("wrote a greeting note");
    expect(body.message).toBe("docs: add a greeting note");
    expect(body.source).toBe("workers-ai");
    expect(body.model).toBe("@cf/meta/llama-3.3-70b-instruct-fp8-fast");
  });

  it("surfaces the injected dispatch context + siblings to the program", async () => {
    // The program echoes what it was given — proving the snapshot survives
    // harness → /plan → ctx (SPEC §18.1 prompt contract).
    const program = `
export default async function plan(ctx) {
  return {
    files: [{ path: ctx.scope[0] + "/dispatch.md", content: ctx.dispatch.context + "\\n" + JSON.stringify(ctx.dispatch.siblings) }],
    summary: "recorded the dispatch snapshot",
    message: "docs: dispatch context",
  };
}
`;
    const res = await call(
      "/plan",
      planRequest({
        dispatch: {
          context: "Shared batch context: origin of the idea.",
          siblings: [
            { kind: "change", id: "chg_1", agent: "other", goal: "parallel lane", status: "declared", scope: ["src/x"] },
          ],
        },
      }),
      testEnv({ AI: ai(program) }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { files: { path: string; content: string }[] };
    expect(body.files[0]?.content).toContain("Shared batch context: origin of the idea.");
    expect(body.files[0]?.content).toContain("parallel lane");
    expect(body.files[0]?.path).toBe("src/notes/dispatch.md");
  });

  it("defaults the dispatch block when older callers omit it", async () => {
    const program = `
export default async function plan(ctx) {
  return {
    files: [{ path: ctx.scope[0] + "/no-dispatch.md", content: String(ctx.dispatch.context === "" && ctx.dispatch.siblings.length === 0) }],
    summary: "dispatch defaults empty",
    message: "docs: dispatch defaults",
  };
}
`;
    const res = await call("/plan", planRequest(), testEnv({ AI: ai(program) }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { files: { content: string }[] };
    expect(body.files[0]?.content).toBe("true");
  });

  it("survives markdown fences around the program (weak-model defense)", async () => {
    const fenced = "```javascript\n" + GOOD_PROGRAM.trim() + "\n```";
    const res = await call("/plan", planRequest(), testEnv({ AI: ai(fenced) }));
    expect(res.status).toBe(200);
  });

  it("rejects edits outside the declared scope with 422 invalid_plan", async () => {
    const bad = `export default async function plan() {
  return { files: [{ path: "secrets/creds.txt", content: "x" }], summary: "s", message: "m" };
}`;
    const res = await call("/plan", planRequest(), testEnv({ AI: ai(bad) }));
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string; detail: string[] };
    expect(body.error).toBe("invalid_plan");
    expect(body.detail.join(" ")).toContain("out-of-scope");
  });

  it("matches a slash-spelled declared scope with the server's normalizer", async () => {
    // Operators type scopes as "/src/notes/" while the checkout says
    // "src/notes/hello.md". The sandbox-side check must agree with push
    // validation (one normalizePath), or a valid edit dies as invalid_plan
    // inside the run while the lease gate would have accepted it.
    const res = await call(
      "/plan",
      planRequest({ paths: ["/src/notes/"] }),
      testEnv({
        AI: ai(`export default async function plan() {
  return { files: [{ path: "src/notes/hello.md", content: "x" }], summary: "s", message: "m" };
}`),
      }),
    );
    expect(res.status).toBe(200);
  });

  it("accepts any file under a whole-repo scope ('/')", async () => {
    const whole = `export default async function plan() {
  return {
    files: [
      { path: "/salfold.md", content: "x" },
      { path: "src/deep/new.ts", content: "y" },
    ],
    summary: "s",
    message: "m",
  };
}`;
    const res = await call("/plan", planRequest({ paths: ["/"] }), testEnv({ AI: ai(whole) }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { files: { path: string }[] };
    // Absolute paths are normalized to repo-relative, never rejected.
    expect(body.files.map((f) => f.path)).toEqual(["salfold.md", "src/deep/new.ts"]);
  });

  it("rejects a program that returns no files", async () => {
    const empty = `export default async function plan() { return { files: [] }; }`;
    const res = await call("/plan", planRequest(), testEnv({ AI: ai(empty) }));
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string; detail: string[] };
    expect(body.detail.join(" ")).toContain("no files");
  });

  it("fails a program that never settles, bounded by the execution timeout", async () => {
    const hang = `export default async function plan() { return new Promise(() => {}); }`;
    const e = testEnv({ AI: ai(hang), PLAN_TIMEOUT_MS: "500" });
    const res = await call("/plan", planRequest(), e);
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string; detail: string[] };
    expect(body.error).toBe("plan_failed");
    // Either backstop may fire first: our withTimeout race, or workerd's own
    // hung-request detector (observed in local workerd — it beats the timer).
    expect(body.detail.join(" ")).toMatch(/timed out|hung|canceled/i);
  });

  it("fails a program with a syntax error (422 plan_failed)", async () => {
    const broken = "export default function plan( { oops";
    const res = await call("/plan", planRequest(), testEnv({ AI: ai(broken) }));
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe("plan_failed");
  });

  it("fails closed with 503 no model configured", async () => {
    const res = await call("/plan", planRequest(), testEnv());
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: string; detail: string[] };
    expect(body.error).toBe("no model configured");
    expect(body.detail.length).toBeGreaterThan(0);
  });

  it("requires goal, paths and context (400)", async () => {
    const res = await call("/plan", { goal: "x" }, testEnv({ AI: ai(GOOD_PROGRAM) }));
    expect(res.status).toBe(400);
  });

  it("401 without the runner secret", async () => {
    const res = await call("/plan", planRequest(), testEnv({ AI: ai(GOOD_PROGRAM) }), "wrong");
    expect(res.status).toBe(401);
  });
});

describe("POST /model", () => {
  const messages = [{ role: "user", content: "say hi" }];

  it("returns a Workers AI completion", async () => {
    const e = testEnv({ AI: { run: async () => ({ response: "hello" }) } });
    const res = await call("/model", { messages }, e);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { content: string; source: string; model: string };
    expect(body).toEqual({
      content: "hello",
      source: "workers-ai",
      model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    });
  });

  it("falls back to Workers AI when the custom endpoint is unreachable", async () => {
    const e = testEnv({ AI: { run: async () => ({ response: "fallback" }) } });
    const custom = {
      mode: "custom",
      baseUrl: "http://127.0.0.1:9",
      model: "gpt-x",
      apiKey: "sk-unused",
    };
    const res = await call("/model", { messages, model: custom }, e);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { content: string; source: string };
    expect(body.source).toBe("workers-ai");
    expect(body.content).toBe("fallback");
  });

  it("fails closed with 503 when nothing is configured", async () => {
    const res = await call("/model", { messages }, testEnv());
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: string; detail: string[] };
    expect(body.error).toBe("no model configured");
    expect(body.detail.join(" ")).toContain("env.AI binding is not configured");
  });

  it("400 without messages", async () => {
    const e = testEnv({ AI: { run: async () => ({ response: "x" }) } });
    const res = await call("/model", {}, e);
    expect(res.status).toBe(400);
  });

  it("401 without the runner secret", async () => {
    const e = testEnv({ AI: { run: async () => ({ response: "x" }) } });
    const res = await call("/model", { messages }, e, "wrong");
    expect(res.status).toBe(401);
  });
});
