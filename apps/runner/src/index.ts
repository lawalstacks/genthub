import { Files } from "@cloudflare/sandbox";
import { DurableObject } from "cloudflare:workers";

const WORKSPACE_DIRECTORY = "/workspace";
/**
 * Crash backstop only. The normal path destroys the container the instant a run
 * finishes (see `runAgent`), so an idle sandbox never bills. This timeout just
 * reclaims a container if the Worker dies mid-run and never reaches `reset()`.
 */
const INACTIVITY_BACKSTOP_MS = 2 * 60 * 1_000;
/** The identity the managed runner acts as when it declares changes. */
const RUNNER_AGENT_ID = "runner-managed";

interface Env {
  SANDBOX: DurableObjectNamespace<RunnerSandbox>;
  GENTHUB_URL: string;
  /** Deployment credential used to mint scoped tokens. Set as a secret. */
  GENTHUB_TOKEN?: string;
  /** Shared secret required on every container-triggering endpoint. */
  RUNNER_SECRET?: string;
  ENVIRONMENT?: string;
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
  taskId: string;
  goal: string;
  intent: string;
  paths: string[];
  targetRef: string;
  edit: { files: { path: string; content: string }[]; summary: string; message: string };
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
 * Register (idempotently) the managed runner identity and mint a fresh agent
 * credential for this run. The token is returned exactly once; we never log it.
 */
async function ensureAgent(env: Env): Promise<{ agentId: string; token: string }> {
  const agentId = RUNNER_AGENT_ID;
  await api(env, "/v1/agents", "POST", {
    id: agentId,
    name: "Managed Runner",
    trustTier: 2,
  });
  const minted = await api(env, `/v1/agents/${agentId}/token`, "POST");
  if (!minted.ok) {
    throw new Error(`agent token mint failed: ${minted.status} ${JSON.stringify(minted.body)}`);
  }
  const token = (minted.body as { token?: string }).token;
  if (!token) throw new Error("agent token mint returned no token");
  return { agentId, token };
}

/** Turn a goal into a real file edit. Deterministic today; model-driven next. */
function buildEdit(
  goal: string,
  paths: string[],
): { files: { path: string; content: string }[]; summary: string; message: string } {
  const base = (paths[0] ?? "src/notes").replace(/\/+$/, "");
  const slug =
    goal
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "change";
  const path = `${base}/${slug}.md`;
  const content = [
    `# ${goal}`,
    "",
    "Authored by the Genthub managed runner.",
    "",
    `Generated: ${new Date().toISOString()}`,
    "",
  ].join("\n");
  return {
    files: [{ path, content }],
    summary: `drafted ${path}`,
    message: `docs: ${goal}`,
  };
}

/**
 * Mint a short-lived read token for a repo and return it with the git remote.
 * Reads are public on genthub; only the token endpoint matters here.
 */
async function mintReadToken(
  env: Env,
  repo: string,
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
    body: JSON.stringify({ scope: "read", ttl: 300 }),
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
        url.pathname === "/run"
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
        const { remote, token } = await mintReadToken(env, repo);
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

      // Run one real agent: declare a scoped intent, take a lease, clone, edit,
      // commit, push, validate, merge, promote. Returns the harness result.
      if (url.pathname === "/run" && request.method === "POST") {
        const input = (await request.json()) as {
          repo: string;
          goal: string;
          paths?: string[];
          intent?: string;
          taskId?: string;
          targetRef?: string;
        };
        if (!input.repo || !input.goal) {
          return Response.json({ error: "repo and goal are required" }, { status: 400 });
        }
        const paths = input.paths?.length ? input.paths : ["src/notes"];
        const intent = input.intent ?? input.goal;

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

        const { agentId, token: agentToken } = await ensureAgent(env);

        const meta = await api(env, `/v1/repos/${input.repo}`);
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

        const runId = crypto.randomUUID();
        const sandbox = env.SANDBOX.getByName(`run-${runId}`);
        const config: RunConfig = {
          apiUrl: env.GENTHUB_URL,
          agentToken,
          agentId,
          repo: input.repo,
          remote,
          taskId,
          goal: input.goal,
          intent,
          paths,
          targetRef: input.targetRef ?? "main",
          edit: buildEdit(input.goal, paths),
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
