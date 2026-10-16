import { Files } from "@cloudflare/sandbox";
import { DurableObject } from "cloudflare:workers";
import { normalizePath } from "@genthub/core";

const WORKSPACE_DIRECTORY = "/workspace";
/**
 * Crash backstop only. The normal path destroys the container the instant a run
 * finishes (see `runAgent`), so an idle sandbox never bills. This timeout just
 * reclaims a container if the Worker dies mid-run and never reaches `reset()`.
 */
const INACTIVITY_BACKSTOP_MS = 2 * 60 * 1_000;
/**
 * Mirror of the platform's default fallback (settings.service). Only used when
 * a request arrives with no model instruction at all — the API always resolves
 * one per run. Verified live on Workers AI free-tier billing: llama-3.1-8b was
 * deprecated 2026-05-30 and the frontier coding models (glm-5.3, kimi-k2.7,
 * deepseek-v4) require paid Workers AI billing on this account.
 */
const DEFAULT_AI_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
/**
 * Generation budget for ONE /plan call that emits the *program* — NOT a cap on
 * the agent's edits: the program computes file contents in the sandbox, so a
 * small program can produce arbitrarily large (still validated) edits. 8192 is
 * the output ceiling of the larger Workers AI chat models; smaller models
 * simply stop earlier, and the bounded retry surfaces that instead of hiding it.
 */
const PLAN_MAX_TOKENS = 8192;
/** Program execution budget; overridable per deployment (PLAN_TIMEOUT_MS). */
const PLAN_TIMEOUT_MS_DEFAULT = 30_000;

interface Env {
  SANDBOX: DurableObjectNamespace<RunnerSandbox>;
  GENTHUB_URL: string;
  /** Deployment credential used to mint scoped tokens. Set as a secret. */
  GENTHUB_TOKEN?: string;
  /** Shared secret required on every container-triggering endpoint. */
  RUNNER_SECRET?: string;
  ENVIRONMENT?: string;
  /**
   * Model access for the Phase 2 brain. Provider choice is never hard-coded
   * here: config arrives per run from the platform (platform key) and the
   * `env.AI` binding is the fallback for deployments with no key.
   */
  MODEL_API_KEY?: string;
  AI?: unknown;
  /** Dynamic Worker loader — the Code Mode executor (Phase 2.2). */
  LOADER?: WorkerLoader;
  /** Optional override for program execution timeout (ms); default 30s. */
  PLAN_TIMEOUT_MS?: string;
}

/**
 * Gate the endpoints that start containers or mint tokens. Fails closed: if the
 * secret is not configured, the endpoint is unusable rather than open.
 */
function requireRunnerSecret(request: Request, env: Env): Response | null {
  const expected = env.RUNNER_SECRET;
  if (!expected) {
    return Response.json(
      { error: "runner misconfigured: RUNNER_SECRET is not set" },
      { status: 500 },
    );
  }
  if (request.headers.get("x-genthub-runner-secret") !== expected) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  return null;
}

interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/**
 * A container-backed workspace. One instance per run. The container is the real
 * Linux environment: git, node, python, and a shell. `Files` (from
 * @cloudflare/sandbox) writes and reads the workspace; `exec` runs commands.
 */
export class RunnerSandbox extends DurableObject<Env> {
  readonly files: Files;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.files = new Files(this.requireContainer());
    const container = this.requireContainer();
    if (container.running) {
      void ctx.blockConcurrencyWhile(() =>
        container.setInactivityTimeout(INACTIVITY_BACKSTOP_MS),
      );
    }
  }

  /** Run a shell command in the workspace and capture its output. */
  async exec(command: string): Promise<ExecResult> {
    const container = await this.ensureExecution();
    const process = await container.exec(["/bin/sh", "-lc", command], {
      cwd: WORKSPACE_DIRECTORY,
    });
    const output = await process.output();
    const decoder = new TextDecoder();
    return {
      exitCode: output.exitCode,
      stdout: decoder.decode(output.stdout),
      stderr: decoder.decode(output.stderr),
    };
  }

  /** Write a file into the workspace (streamed, native Linux semantics). */
  async writeFile(path: string, content: string): Promise<void> {
    await this.ensureExecution();
    await this.files.writeFile(path, content);
  }

  /** List the workspace directory. */
  async listFiles(): Promise<string[]> {
    await this.ensureExecution();
    const entries = await this.files.readDirectory(WORKSPACE_DIRECTORY);
    return entries.map((entry) => `${entry.type}\t${entry.name}`);
  }

  /**
   * Run one complete agent loop in the container. The harness reads its run
   * config from /workspace/run.json and reports a JSON result on stdout.
   *
   * The container is destroyed in `finally`, so an idle sandbox is never left
   * billing: credits are spent only for the seconds the run actually takes.
   */
  async runAgent(config: RunConfig): Promise<ExecResult> {
    await this.ensureExecution();
    try {
      await this.files.writeFile(
        `${WORKSPACE_DIRECTORY}/run.json`,
        JSON.stringify(config),
      );
      return await this.exec("node /workspace/harness.mjs");
    } finally {
      await this.reset();
    }
  }

  /** Tear the container down, freeing resources immediately. */
  async reset(): Promise<void> {
    const container = this.requireContainer();
    if (container.running) await container.destroy();
  }

  private async ensureExecution(): Promise<Container> {
    const container = this.requireContainer();
    if (!container.running) {
      container.start({
        image: container.images.sandbox,
        instance: "lite",
        // The runner must reach Artifacts (git) and the Genthub API.
        enableInternet: true,
        labels: { app: "genthub-runner" },
      });
      await container.setInactivityTimeout(INACTIVITY_BACKSTOP_MS);
    }
    return container;
  }

  private requireContainer(): Container {
    const container = this.ctx.container;
    if (container === undefined) {
      throw new Error("Container attachment is unavailable");
    }
    return container;
  }
}

/** The full payload handed to the in-container harness. */
export interface RunConfig {
  apiUrl: string;
  agentToken: string;
  agentId: string;
  repo: string;
  remote: string;
  /**
   * Fork-per-run: the run's own fork of `repo`. The harness clones and pushes
   * here with `forkToken`; `remote` (canonical) is touched only at promote,
   * authenticated by the per-change lease token. Absent = shared-repo flow.
   */
  fork?: string;
  forkRemote?: string;
  forkToken?: string;
  taskId: string;
  goal: string;
  intent: string;
  paths: string[];
  targetRef: string;
  /**
   * Origin of this runner, so the harness can call POST /plan from inside
   * the container (context in → edits out; see Code Mode).
   */
  runnerUrl: string;
  /**
   * Per-run model instruction resolved by the platform (BYOK settings → API →
   * runner). The runner never picks a provider; the harness passes this to
   * POST /plan, which falls back to `env.AI` and fails closed without either.
   */
  model?: RunModelConfig;
  /** Carried so the harness can call /plan and /model from inside the container. Dies with the sandbox. */
  runnerSecret?: string;
  /**
   * Dispatch snapshot (P1 unit 3): the shared batch context + the other
   * lanes in this repo. Passed through to POST /plan so the plan model
   * stays consistent with the batch (SPEC §18.1 prompt contract).
   */
  context?: string;
  siblings?: RunnerSibling[];
}

/**
 * The resolved model instruction. Generic OpenAI-compatible wire format only —
 * no provider names anywhere in the runner.
 */
export type RunModelConfig =
  | { mode: "custom"; baseUrl: string; model: string; apiKey?: string }
  | { mode: "workers-ai"; model: string };

/** Another lane working in the same repo — a ledger fact (goal/scope/status). */
export interface RunnerSibling {
  kind?: string;
  id?: string;
  agent?: string;
  goal?: string;
  status?: string;
  scope?: string[];
}

interface ApiResult {
  status: number;
  ok: boolean;
  body: unknown;
}

function adminHeaders(env: Env): Record<string, string> {
  if (!env.GENTHUB_TOKEN) throw new Error("GENTHUB_TOKEN is not configured");
  return {
    authorization: `Bearer ${env.GENTHUB_TOKEN}`,
    "content-type": "application/json",
  };
}

async function api(
  env: Env,
  path: string,
  method = "GET",
  body?: unknown,
): Promise<ApiResult> {
  const res = await fetch(`${env.GENTHUB_URL}${path}`, {
    method,
    headers: adminHeaders(env),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // keep the raw text
  }
  return { status: res.status, ok: res.ok, body: parsed };
}

/**
 * Attach an identity to this run and get its credential.
 *
 * Each run holds its OWN credential:
 * - An assigned identity (fan-out item, task assignee) authenticates as itself.
 * - With no identity, a fresh `runner-<run8>` one is registered, so concurrent
 *   runs never share — or rotate — each other's credential.
 *
 * The raw token is returned exactly once; we never log it.
 */
async function ensureAgent(
  env: Env,
  opts: { agentId?: string; runId: string; paths: string[] },
): Promise<{ agentId: string; token: string }> {
  if (opts.agentId) {
    // The identity already exists (dispatch validated it); issue its run
    // credential without rewriting its profile.
    const minted = await api(env, `/v1/agents/${opts.agentId}/token`, "POST");
    if (!minted.ok) {
      throw new Error(`agent token mint failed: ${minted.status} ${JSON.stringify(minted.body)}`);
    }
    const token = (minted.body as { token?: string }).token;
    if (!token) throw new Error("agent token mint returned no token");
    return { agentId: opts.agentId, token };
  }

  const agentId = `runner-${opts.runId.slice(0, 8)}`;
  // Registered with the run's lane as its capability ceiling: this credential
  // may only declare work inside these paths.
  const registered = await api(env, "/v1/agents", "POST", {
    id: agentId,
    name: `Managed runner ${opts.runId.slice(0, 8)}`,
    trustTier: 2,
    allowedScopes: opts.paths,
  });
  if (!registered.ok) {
    throw new Error(`agent register failed: ${registered.status} ${JSON.stringify(registered.body)}`);
  }
  const token = (registered.body as { token?: string }).token;
  if (token) return { agentId, token };

  // Re-ran a leftover per-run identity: rotate rather than reuse a lost secret.
  const minted = await api(env, `/v1/agents/${agentId}/token`, "POST");
  const rotated = (minted.body as { token?: string }).token;
  if (!minted.ok || !rotated) {
    throw new Error(`agent token mint failed: ${minted.status} ${JSON.stringify(minted.body)}`);
  }
  return { agentId, token: rotated };
}

/** Turn a goal into a real file edit. Deterministic today; model-driven next. */
// ─── Code Mode (Phase 2.2) + model access (2.1) ──────────────────────────
//
// The runner is the brain's execution layer and never hard-codes a provider:
// config arrives per run (`RunModelConfig`, resolved by the platform's BYOK
// settings and passed down through RunConfig).

/** Minimal shape of the Worker Loader binding (Dynamic Workers, env.LOADER). */
interface WorkerLoader {
  load(code: {
    compatibilityDate: string;
    mainModule: string;
    modules: Record<string, string>;
    globalOutbound?: null;
  }): { getEntrypoint(): { fetch(req: Request): Promise<Response> } };
}

type Completion =
  | { ok: true; content: string; source: "custom" | "workers-ai"; model: string }
  | { ok: false; detail: string[] };

/**
 * One completion across providers, shared by POST /model and POST /plan:
 * custom OpenAI-compatible endpoint first (key from BYOK settings or
 * MODEL_API_KEY), Workers AI as the fallback, otherwise fail closed with every
 * reason collected — the caller turns that into `no model configured` (503).
 */
async function complete(
  env: Env,
  messages: { role: string; content: string }[],
  model: RunModelConfig | null | undefined,
  maxTokens = 1024,
  temperature?: number,
): Promise<Completion> {
  const detail: string[] = [];

  // 1) Custom endpoint — OpenAI-compatible wire format (baseUrl from the
  //    platform; key from BYOK settings, else MODEL_API_KEY on the runner).
  if (model?.mode === "custom") {
    const key = model.apiKey || env.MODEL_API_KEY;
    if (key) {
      try {
        const endpoint = `${model.baseUrl.replace(/\/+$/, "")}/chat/completions`;
        const res = await fetch(endpoint, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
          body: JSON.stringify({
            model: model.model,
            messages,
            max_tokens: maxTokens,
            ...(temperature === undefined ? {} : { temperature }),
          }),
        });
        const text = await res.text();
        if (res.ok) {
          let parsed: { choices?: { message?: { content?: unknown } }[] } | null = null;
          try {
            parsed = JSON.parse(text) as { choices?: { message?: { content?: unknown } }[] };
          } catch {
            parsed = null;
          }
          const content = parsed?.choices?.[0]?.message?.content;
          if (typeof content === "string" && content.length > 0) {
            return { ok: true, content, source: "custom", model: model.model };
          }
          detail.push(`custom endpoint: HTTP ${res.status} but no message content`);
        } else {
          detail.push(`custom endpoint: HTTP ${res.status} ${text.slice(0, 200)}`);
        }
      } catch (e) {
        detail.push(`custom endpoint: ${e instanceof Error ? e.message : String(e)}`);
      }
    } else {
      detail.push("custom endpoint: no API key (set one in settings or MODEL_API_KEY)");
    }
  }

  // 2) Workers AI fallback — tried when no custom endpoint is configured or
  //    the custom call failed (spec: fallback, including custom-call failure).
  if (env.AI) {
    const aiModel = model?.mode === "workers-ai" ? model.model : DEFAULT_AI_MODEL;
    try {
      const out = await (env.AI as { run: (m: string, i: unknown) => Promise<unknown> }).run(
        aiModel,
        {
          messages,
          max_tokens: maxTokens,
          ...(temperature === undefined ? {} : { temperature }),
        },
      );
      const content = extractWorkersAiText(out);
      if (content.length > 0) {
        return { ok: true, content, source: "workers-ai", model: aiModel };
      }
      // An unexpected shape must name itself — "empty response" already sent
      // one diagnosis sideways (glm answers in chat-completion shape).
      detail.push(
        `workers-ai (${aiModel}): no text in response (keys: ${
          Object.keys((out as object) ?? {}).join(", ") || "none"
        })`,
      );
    } catch (e) {
      detail.push(`workers-ai: ${e instanceof Error ? e.message : String(e)}`);
    }
  } else {
    detail.push("workers-ai: env.AI binding is not configured");
  }

  return { ok: false, detail };
}

/**
 * Workers AI answers in two families: text-generation models (llama …)
 * return { response }, chat-completion models (glm …) return OpenAI-style
 * choices[].message.content (glm-4.7-flash card, synchronous output — the
 * run-7190d384 failure was this shape read by the old llama-only extractor).
 * A reasoning model may also carry reasoning_content — never the plan text.
 * Pure, so tests pin every shape.
 */
export function extractWorkersAiText(out: unknown): string {
  const o = out as {
    response?: unknown;
    result?: { response?: unknown; choices?: Array<{ message?: { content?: unknown } }> };
    choices?: Array<{ message?: { content?: unknown } }>;
  } | null;
  const message = o?.choices?.[0]?.message ?? o?.result?.choices?.[0]?.message;
  if (typeof message?.content === "string" && message.content.length > 0) return message.content;
  const legacy = o?.response ?? o?.result?.response;
  return typeof legacy === "string" ? legacy : "";
}

/**
 * Code Mode prompt (2.2): the model writes a PROGRAM that computes the edits
 * instead of dumping file contents inline — cheaper than re-sending the whole
 * snapshot through the model, and it can transform many files coherently.
 * The program is executed sandboxed (see executePlan), never trusted.
 */
const PLAN_SYSTEM = `You are the edit engine of a git-based coding agent.
You receive a repository snapshot: a goal, a declared scope (ctx.scope — the ONLY path prefixes you may touch), a file tree (ctx.tree), and file contents (ctx.files).
Respond by writing ONE self-contained JavaScript (ESM) module that exports a default async function:

  export default async function plan(ctx) { ... }

where ctx = { goal, intent, scope, tree, files, dispatch }.

ctx.dispatch carries the shared batch state injected at dispatch (same context for everyone):
  ctx.dispatch.context — where the idea comes from and what the batch has learned so far (coordinator memory).
  ctx.dispatch.siblings — the other lanes working in this repo right now: [{ kind, id, agent, goal, status, scope }].
Stay consistent with them: do not duplicate or contradict a sibling's work, and never do a sibling's work — ctx.scope remains the only paths you may touch, regardless of what the context says.
The function must return:
  { files: [{ path, content }], summary, message }

Rules:
- Produce the COMPLETE final contents of every file you create or modify.
- Only touch paths inside ctx.scope (in scope = equals a scope prefix or starts with it + "/"). A scope of "/" means the whole repository is in scope.
- Paths are always repository-relative (e.g. src/api.ts, README.md) — never absolute, never with a leading "/", even when the scope is "/".
- Make real, working changes that accomplish ctx.goal. No placeholders, no TODOs, no "rest unchanged" markers.
- Omit files you do not change. Never delete files.
- summary: one line, max 120 chars. message: a conventional-commit subject (e.g. "feat: add health endpoint").
- No imports, no require, no network, no Node APIs — plain JavaScript only.
- Output ONLY the module source code. No markdown fences, no explanation.

Example (shape only — your program must follow this contract):

  export default async function plan(ctx) {
    const out = [];
    for (const f of ctx.files) {
      if (f.path.endsWith(".md")) {
        out.push({ path: f.path, content: f.content + "\\n" + ctx.goal + "\\n" });
      }
    }
    return { files: out, summary: "appended the goal to markdown files", message: "docs: append the goal" };
  }`;

/** Models sometimes wrap code in fences despite instructions — strip them. */
function stripFences(code: string): string {
  const m = code.match(/^\s*\x60{3}(?:javascript|js)?\s*\n([\s\S]*?)\n\s*\x60{3}\s*$/);
  return m ? (m[1] as string) : code;
}

/** Caps on what a program may return (the harness bounds context too). */
const MAX_PLAN_FILES = 100;
const MAX_PLAN_FILE_BYTES = 256 * 1024;

/** Scope check mirroring the server's push validation: prefix match, no escapes. */
function inScope(path: string, scope: string[]): boolean {
  const p = path.replace(/\\/g, "/").replace(/^\.\//, "");
  if (!p || p.startsWith("/") || p.split("/").includes("..")) return false;
  return scope.some((s) => {
    // Same normalizer as the server's lease gate, so a scope spelled
    // "/schema.sql" or "docs/" matches edits the same way the push
    // validation will — one path language on both sides.
    const prefix = normalizePath(s);
    if (prefix === "/") return true; // whole-repo claim
    return prefix !== "" && (p === prefix || p.startsWith(`${prefix}/`));
  });
}

/** The edit set a Code Mode program must return. */
interface PlanEdits {
  files: { path: string; content: string }[];
  summary?: string;
  message?: string;
}

/**
 * Hard wall-clock bound on program execution. A runaway program (an infinite
 * loop or an await that never settles — both appear in real model output) fails
 * the plan; it never hangs the run. Racing here frees the request immediately;
 * a CPU-burning isolate is additionally reclaimed by the platform's
 * per-request CPU limits.
 */
async function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms / 1000}s`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer ?? null);
  }
}

/**
 * Execute the model's program in an isolated Dynamic Worker (2.2): no
 * network (globalOutbound: null), no bindings, no filesystem — the context
 * goes in as JSON and the edit set comes back as JSON. Anything the program
 * throws stays inside the sandbox; nothing it returns is trusted until it
 * passes scope/size validation below.
 */
async function executePlan(
  env: Env,
  code: string,
  ctx: {
    goal: string;
    intent: string;
    scope: string[];
    tree: string[];
    files: { path: string; content: string }[];
  },
): Promise<
  { ok: true; edits: PlanEdits } | { ok: false; code: "plan_failed" | "invalid_plan"; detail: string[] }
> {
  const loader = (env as { LOADER?: WorkerLoader }).LOADER;
  if (!loader) {
    return { ok: false, code: "plan_failed", detail: ["LOADER binding is not configured"] };
  }
  const timeoutMs =
    Number(env.PLAN_TIMEOUT_MS) > 0 ? Number(env.PLAN_TIMEOUT_MS) : PLAN_TIMEOUT_MS_DEFAULT;

  let edits: PlanEdits;
  try {
    const worker = loader.load({
      compatibilityDate: "2026-09-02",
      mainModule: "main.js",
      globalOutbound: null,
      modules: {
        "main.js": `
import plan from "./plan.js";
export default {
  async fetch(request) {
    const ctx = await request.json();
    const out = await plan(ctx);
    return Response.json(out);
  },
};
`,
        "plan.js": stripFences(code),
      },
    });
    const res = await withTimeout(
      worker.getEntrypoint().fetch(
        new Request("http://plan/local", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(ctx),
        }),
      ),
      timeoutMs,
      "program execution",
    );
    if (!res.ok) {
      return {
        ok: false,
        code: "plan_failed",
        detail: [`program responded ${res.status}: ${(await res.text()).slice(0, 300)}`],
      };
    }
    edits = (await res.json()) as PlanEdits;
  } catch (e) {
    return {
      ok: false,
      code: "plan_failed",
      detail: [e instanceof Error ? e.message : String(e)],
    };
  }

  // Validate the edit set before it ever touches a workspace.
  const detail: string[] = [];
  if (!edits || !Array.isArray(edits.files) || edits.files.length === 0) {
    detail.push("program returned no files");
  } else {
    if (edits.files.length > MAX_PLAN_FILES) {
      detail.push(`too many files (${edits.files.length} > ${MAX_PLAN_FILES})`);
    }
    for (const f of edits.files) {
      if (typeof f?.path !== "string" || typeof f?.content !== "string") {
        detail.push("files must be { path, content } string pairs");
        break;
      }
      // Models sometimes treat scope "/" as a filesystem root and emit
      // absolute paths ("/salfold.md"). A checkout only has repo-relative
      // paths — normalize instead of rejecting; the ".." guard in inScope
      // still blocks any escape above the workspace.
      f.path = f.path.replace(/^\.\//, "").replace(/^\/+/, "");
      if (!inScope(f.path, ctx.scope)) {
        detail.push(`out-of-scope path: ${f.path} (declared: ${ctx.scope.join(", ")})`);
        break;
      }
      if (f.content.length > MAX_PLAN_FILE_BYTES) {
        detail.push(`file too large: ${f.path} (${f.content.length} bytes)`);
        break;
      }
    }
  }
  if (detail.length > 0) return { ok: false, code: "invalid_plan", detail };
  return { ok: true, edits };
}

/**
 * Mint a short-lived scoped git token for a repo and return it with the remote.
 * Reads are public on genthub; write tokens are owner-gated, so this always
 * authenticates with the deployment's admin token.
 */
async function mintToken(
  env: Env,
  repo: string,
  scope: "read" | "write" = "read",
  ttlSeconds = 300,
): Promise<{ remote: string; token: string }> {
  const metaRes = await fetch(`${env.GENTHUB_URL}/v1/repos/${repo}`);
  if (!metaRes.ok) throw new Error(`repo lookup failed: ${metaRes.status}`);
  const meta = (await metaRes.json()) as { remote?: string };
  if (!meta.remote) throw new Error(`repo ${repo} has no remote`);

  const tokenRes = await fetch(`${env.GENTHUB_URL}/v1/repos/${repo}/tokens`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(env.GENTHUB_TOKEN
        ? { authorization: `Bearer ${env.GENTHUB_TOKEN}` }
        : {}),
    },
    body: JSON.stringify({ scope, ttl: ttlSeconds }),
  });
  if (!tokenRes.ok) throw new Error(`token mint failed: ${tokenRes.status}`);
  const { token } = (await tokenRes.json()) as { token: string };

  return { remote: meta.remote, token };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    try {
      if (url.pathname === "/health") {
        return Response.json({ ok: true, service: "genthub-runner" });
      }

      // Everything below starts a container or mints a credential — require the
      // shared secret so the public workers.dev route cannot be abused.
      if (
        url.pathname === "/smoke" ||
        url.pathname === "/smoke/clone" ||
        url.pathname === "/run" ||
        url.pathname === "/model" ||
        url.pathname === "/plan" ||
        (url.pathname === "/seed" && request.method === "POST")
      ) {
        const denied = requireRunnerSecret(request, env);
        if (denied) return denied;
      }

      // Prove the container boots and has the toolchain we need.
      if (url.pathname === "/smoke") {
        const sandbox = env.SANDBOX.getByName("smoke");
        const result = await sandbox.exec(
          "git --version; node -v; (python3 -V || python -V) 2>&1",
        );
        return Response.json(result);
      }

      // Prove a real, token-authenticated git clone of an Artifacts repo works
      // from inside the container.
      if (url.pathname === "/smoke/clone") {
        const repo = url.searchParams.get("repo") ?? "genthub-demo";
        const { remote, token } = await mintToken(env, repo, "read");
        const sandbox = env.SANDBOX.getByName(`clone-${repo}`);
        const header = `Basic ${btoa(`x:${token}`)}`;
        const result = await sandbox.exec(
          [
            "set -e",
            "rm -rf /workspace/repo",
            `git -c http.extraHeader='Authorization: ${header}' clone --depth 1 '${remote}' /workspace/repo`,
            "cd /workspace/repo && git log --oneline -3 && echo '--- files ---' && ls -la",
          ].join(" && "),
        );
        return Response.json({ repo, remote, ...result });
      }

      // Seed an empty repo: create its first commit and push the target ref.
      //
      // This is repo-admin git work, not an agent task — no declare, no lease,
      // no model, no scope, so no agent ever "owns" a repository's root commit.
      // The API owns the decision (it detects an unseeded repo and refuses to
      // dispatch); a Worker cannot write git content, so it hands the dumb git
      // execution here. The container is destroyed in `finally`, so seeding
      // never leaves a warm sandbox behind.
      if (url.pathname === "/seed" && request.method === "POST") {
        const input = (await request.json().catch(() => ({}))) as {
          repo?: string;
          targetRef?: string;
          files?: Record<string, string>;
        };
        if (!input.repo) {
          return Response.json({ error: "repo is required" }, { status: 400 });
        }
        const targetRef = input.targetRef ?? "main";
        const files: Record<string, string> = { ...(input.files ?? {}) };
        // These strings are interpolated into shell commands: accept a
        // conservative charset (mirrors the API's repo-name rules) and reject
        // relative traversal.
        const safe = (v: string) =>
          /^[A-Za-z0-9.][A-Za-z0-9._/-]*$/.test(v) &&
          !v.split("/").some((seg) => seg === "." || seg === "..");
        if (!safe(targetRef)) {
          return Response.json({ error: "invalid targetRef" }, { status: 400 });
        }
        for (const path of Object.keys(files)) {
          if (!safe(path)) {
            return Response.json({ error: `invalid file path: ${path}` }, { status: 400 });
          }
        }
        // A commit needs content; default to a README so a seed always lands.
        if (!Object.keys(files).length) {
          files["README.md"] =
            `# ${input.repo}\n\nSeeded by Genthub: the first commit, so runs have ` +
            `a ${targetRef} to merge into.\n`;
        }

        const { remote, token } = await mintToken(env, input.repo, "write");
        const header = `Basic ${btoa(`x:${token}`)}`;
        const auth = `-c http.extraHeader='Authorization: ${header}'`;
        const sandbox = env.SANDBOX.getByName(`seed-${input.repo}`);
        const dir = "/workspace/seedrepo";
        try {
          // Idempotent: if the ref already exists there is nothing to seed.
          // `--exit-code` reports "no matching ref" as exit 2, anything else
          // (auth, transport) as a failure we must not paper over.
          const probe = await sandbox.exec(
            `git ${auth} ls-remote --exit-code --heads '${remote}' '${targetRef}'`,
          );
          if (probe.exitCode === 0) {
            return Response.json({ repo: input.repo, ref: targetRef, seeded: false });
          }
          if (probe.exitCode !== 2) {
            return Response.json(
              { error: "ref probe failed", stderr: probe.stderr.slice(-2_000) },
              { status: 502 },
            );
          }

          await sandbox.exec(`rm -rf '${dir}' && git init -q -b '${targetRef}' '${dir}'`);
          const parentDirs = new Set<string>();
          for (const p of Object.keys(files)) {
            const i = p.lastIndexOf("/");
            if (i > 0) parentDirs.add(`${dir}/${p.slice(0, i)}`);
          }
          if (parentDirs.size) {
            await sandbox.exec(
              `mkdir -p ${[...parentDirs].map((d) => `'${d}'`).join(" ")}`,
            );
          }
          for (const [path, content] of Object.entries(files)) {
            await sandbox.writeFile(`${dir}/${path}`, content);
          }

          const pushed = await sandbox.exec(
            [
              "set -e",
              `cd '${dir}'`,
              // `git init` creates no remote; name origin so the push has a target
              // (the original prod failure: `'origin' does not appear to be a repo`).
              `git ${auth} remote add origin '${remote}'`,
              "git -c user.email=genthub@miiglu.com -c user.name=genthub add -A",
              "git -c user.email=genthub@miiglu.com -c user.name=genthub commit -q -m 'chore: seed repository'",
              `git ${auth} push -q origin 'HEAD:refs/heads/${targetRef}'`,
            ].join(" && "),
          );
          if (pushed.exitCode !== 0) {
            // A concurrent seed may have won the race; the ref exists either
            // way, so report the repo as seeded rather than failing.
            const again = await sandbox.exec(
              `git ${auth} ls-remote --exit-code --heads '${remote}' '${targetRef}'`,
            );
            if (again.exitCode === 0) {
              return Response.json({ repo: input.repo, ref: targetRef, seeded: false });
            }
            return Response.json(
              { error: "seed push failed", stderr: pushed.stderr.slice(-2_000) },
              { status: 502 },
            );
          }
          const head = await sandbox.exec(`cd '${dir}' && git rev-parse HEAD`);
          return Response.json({
            repo: input.repo,
            ref: targetRef,
            seeded: true,
            commit: head.stdout.trim(),
          });
        } finally {
          await sandbox.reset();
        }
      }

      // Run one real agent: declare a scoped intent, take a lease, clone, edit,
      // commit, push, validate, merge, promote. Returns the harness result.
      // The brain's model step (2.1). Provider config rides the request (set
      // from the platform per run, see RunConfig.model); Workers AI is the
      // fallback; without either this fails closed as `no model configured`
      // (503) — never a silent default.
      if (url.pathname === "/model" && request.method === "POST") {
        const input = (await request.json().catch(() => ({}))) as {
          messages?: { role: string; content: string }[];
          model?: RunModelConfig | null;
          maxTokens?: number;
        };
        if (!Array.isArray(input.messages) || input.messages.length === 0) {
          return Response.json({ error: "messages are required" }, { status: 400 });
        }
        const out = await complete(
          env,
          input.messages,
          input.model,
          input.maxTokens && input.maxTokens > 0 ? input.maxTokens : 1024,
        );
        if (out.ok) {
          return Response.json({ content: out.content, source: out.source, model: out.model });
        }
        return Response.json({ error: "no model configured", detail: out.detail }, { status: 503 });
      }

      // Code Mode (2.2): the harness hands us the repo snapshot (2.3) and we
      // turn it into real edits — ask the model for a program, execute it in
      // the sandboxed Dynamic Worker, validate the edit set against the
      // declared scope, hand it back. 503 = no model; 422 = the program was
      // produced but its output is unusable (harness retries once with detail).
      if (url.pathname === "/plan" && request.method === "POST") {
        const input = (await request.json().catch(() => ({}))) as {
          goal?: string;
          intent?: string;
          paths?: string[];
          context?: { tree?: unknown; files?: unknown };
          model?: RunModelConfig | null;
          feedback?: string;
          dispatch?: { context?: string; siblings?: RunnerSibling[] };
        };
        if (!input.goal || !Array.isArray(input.paths) || input.paths.length === 0 || !input.context) {
          return Response.json(
            { error: "goal, paths and context are required" },
            { status: 400 },
          );
        }
        const ctx = {
          goal: input.goal,
          intent: input.intent ?? input.goal,
          scope: input.paths.map(String),
          tree: Array.isArray(input.context.tree)
            ? input.context.tree.map(String).slice(0, 600)
            : [],
          files: Array.isArray(input.context.files)
            ? (input.context.files as { path?: unknown; content?: unknown }[])
                .slice(0, 200)
                .filter((f) => typeof f?.path === "string" && typeof f?.content === "string")
                .map((f) => ({ path: f.path as string, content: f.content as string }))
            : [],
          // Dispatch snapshot — optional (older callers omit it); bounded so a
          // runaway coordinator memory can't flood the plan prompt.
          dispatch: {
            context:
              typeof input.dispatch?.context === "string"
                ? input.dispatch.context.slice(0, 12_000)
                : "",
            siblings: Array.isArray(input.dispatch?.siblings)
              ? (input.dispatch.siblings as RunnerSibling[]).slice(0, 40)
              : [],
          },
        };
        const user =
          JSON.stringify(ctx) +
          (input.feedback
            ? `\n\nYour previous attempt was rejected: ${input.feedback}. Correct it.`
            : "");
        const out = await complete(
          env,
          [
            { role: "system", content: PLAN_SYSTEM },
            { role: "user", content: user },
          ],
          input.model,
          PLAN_MAX_TOKENS,
          0.2,
        );
        if (!out.ok) {
          return Response.json({ error: "no model configured", detail: out.detail }, { status: 503 });
        }
        const exec = await executePlan(env, out.content, ctx);
        if (!exec.ok) {
          return Response.json({ error: exec.code, detail: exec.detail }, { status: 422 });
        }
        return Response.json({
          files: exec.edits.files,
          summary: exec.edits.summary || `edited ${exec.edits.files.length} file(s)`,
          message: exec.edits.message || `feat: ${ctx.goal.slice(0, 72)}`,
          source: out.source,
          model: out.model,
        });
      }

      if (url.pathname === "/run" && request.method === "POST") {
        const input = (await request.json()) as {
          repo: string;
          fork?: string;
          goal: string;
          paths?: string[];
          intent?: string;
          taskId?: string;
          agentId?: string;
          targetRef?: string;
          model?: RunModelConfig;
          context?: string;
          siblings?: RunnerSibling[];
        };
        if (!input.repo || !input.goal) {
          return Response.json({ error: "repo and goal are required" }, { status: 400 });
        }
        const paths = input.paths?.length ? input.paths : ["src/notes"];
        const intent = input.intent ?? input.goal;
        const runId = crypto.randomUUID();

        let taskId = input.taskId;
        if (!taskId) {
          const created = await api(env, "/v1/tasks", "POST", { goal: input.goal });
          if (!created.ok) {
            return Response.json(
              { error: "task create failed", detail: created.body },
              { status: 502 },
            );
          }
          taskId = (created.body as { task: { id: string } }).task.id;
        }

        // One credential per run, scoped to this run's lane (see ensureAgent).
        const { agentId, token: agentToken } = await ensureAgent(env, {
          agentId: input.agentId,
          runId,
          paths,
        });

        // Canonical metadata and (when fork-per-run) the run's fork credential
        // are independent lookups, so they resolve in one roundtrip fan-out.
        // The fork token outlives a long run: 30 minutes, well past the
        // workflow's 15-minute ceiling.
        const [meta, forkCred] = await Promise.all([
          api(env, `/v1/repos/${input.repo}`),
          input.fork
            ? mintToken(env, input.fork, "write", 1_800).catch(() => null)
            : Promise.resolve(null),
        ]);
        if (!meta.ok) {
          return Response.json(
            { error: "repo lookup failed", detail: meta.body },
            { status: 502 },
          );
        }
        const remote = (meta.body as { remote?: string }).remote;
        if (!remote) {
          return Response.json(
            { error: `repo ${input.repo} has no remote` },
            { status: 502 },
          );
        }
        if (input.fork && !forkCred) {
          return Response.json(
            { error: `fork credential failed for ${input.fork}` },
            { status: 502 },
          );
        }

        const sandbox = env.SANDBOX.getByName(`run-${runId}`);
        const config: RunConfig = {
          apiUrl: env.GENTHUB_URL,
          agentToken,
          agentId,
          repo: input.repo,
          remote,
          fork: forkCred ? input.fork : undefined,
          forkRemote: forkCred?.remote,
          forkToken: forkCred?.token,
          taskId,
          goal: input.goal,
          intent,
          paths,
          targetRef: input.targetRef ?? "main",
          // The harness calls POST /plan back into this Worker with the repo
          // snapshot; Code Mode turns it into real edits (no more buildEdit).
          runnerUrl: new URL(request.url).origin,
          // Per-run model instruction + the secret that lets the harness call
          // /plan from inside the container (both die with the sandbox).
          model: input.model,
          runnerSecret: env.RUNNER_SECRET,
          // Dispatch snapshot, passed straight through to the harness → /plan.
          context: input.context,
          siblings: input.siblings,
        };
        const result = await sandbox.runAgent(config);

        let parsed: unknown = null;
        try {
          parsed = JSON.parse(result.stdout);
        } catch {
          parsed = null;
        }
        return Response.json({
          runId,
          taskId,
          repo: input.repo,
          exitCode: result.exitCode,
          result: parsed,
          stderr: result.stderr.slice(-4_000),
        });
      }

      return new Response("genthub-runner", { status: 404 });
    } catch (e) {
      return Response.json({ error: (e as Error).message }, { status: 500 });
    }
  },
} satisfies ExportedHandler<Env>;
