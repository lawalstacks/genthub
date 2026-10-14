#!/usr/bin/env node
/**
 * Genthub MCP fleet — prove multi-agent coordination USING THE MCP.
 *
 * Unlike scripts/agent-fleet.mjs (which talks to the HTTP API directly), this
 * driver speaks the Model Context Protocol to the deployed genthub MCP server:
 * every coordination step is an MCP `tools/call` over streamable HTTP, and each
 * agent authenticates with its OWN agent token. If this passes, any MCP client
 * (Claude Code, Cursor, …) can run the same loop.
 *
 *     declare (scoped lease) ─▶ activity ─▶ lease token ─▶ push (scope-verified)
 *         ─▶ promote (review-gated) ─▶ done
 *
 * Eight agents work one repo CONCURRENTLY on disjoint scopes; one extra agent
 * deliberately claims scope that overlaps a live lease and is DENIED up front,
 * then succeeds once the holder merges. That is the whole point of genthub.
 *
 * Usage:
 *   ADMIN_TOKEN=<token> node scripts/mcp-fleet.mjs
 *
 * Env:
 *   MCP_URL      MCP endpoint (default the deployed worker)
 *   ADMIN_TOKEN  required — seeds repo/agents/tasks
 *   REPO         target repo (default mcp-fleet-demo)
 *   STAGGER_MS   delay between agent starts (default 250)
 *   TTL_MS       lease TTL requested by agents (default 90000)
 *   CONFLICT     set 0 to skip the deliberate overlap (default 1)
 *   JSON         set 1 for a compact JSON summary (default narrative)
 */

const MCP_URL =
  process.env.MCP_URL ?? "https://genthub-mcp.lawalqozim.workers.dev/mcp";
const ADMIN_TOKEN = process.env.ADMIN_TOKEN;
const REPO = process.env.REPO ?? "mcp-fleet-demo";
const STAGGER_MS = num(process.env.STAGGER_MS, 250);
const TTL_MS = num(process.env.TTL_MS, 90_000);
const WANT_CONFLICT = process.env.CONFLICT !== "0";
const JSON_OUT = process.env.JSON === "1";

if (!ADMIN_TOKEN) {
  console.error("ADMIN_TOKEN is required (it runs the setup phase).");
  process.exit(1);
}

function num(v, dflt) {
  const n = Number(v);
  return Number.isFinite(n) ? n : dflt;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = () => Math.random().toString(16).slice(2).padEnd(40, "0");

// ── MCP transport (JSON-RPC over streamable HTTP) ────────────────────────────
let rpcId = 0;

async function rpc(method, params, token) {
  const id = ++rpcId;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30_000);
  let text;
  try {
    const res = await fetch(MCP_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "user-agent": "genthub-mcp-fleet/1.0",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      signal: ctrl.signal,
    });
    text = await res.text();
  } finally {
    clearTimeout(timer);
  }

  // The server streams SSE; pull the frame whose id matches and that carries a
  // result or error (notifications share the id space).
  let frame;
  for (const line of text.split("\n")) {
    if (!line.startsWith("data:")) continue;
    let j;
    try {
      j = JSON.parse(line.slice(5).trim());
    } catch {
      continue;
    }
    if (j.id === id && (j.result !== undefined || j.error !== undefined)) frame = j;
  }
  if (!frame) {
    try {
      frame = JSON.parse(text);
    } catch {
      throw new Error(`no JSON-RPC frame in response: ${text.slice(0, 200)}`);
    }
  }
  if (frame.error) throw new Error(`rpc error: ${JSON.stringify(frame.error)}`);
  return frame.result;
}

/** Call an MCP tool; returns { isError, value } where value is the parsed JSON. */
async function tool(name, args, token) {
  const result = await rpc("tools/call", { name, arguments: args }, token);
  const text = result?.content?.[0]?.text ?? "";
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    value = text;
  }
  return { isError: Boolean(result?.isError), value };
}

const asAdmin = (name, args) => tool(name, args, ADMIN_TOKEN);
const asAgent = (token) => (name, args) => tool(name, args, token);

// ── Roster + work ────────────────────────────────────────────────────────────
const FLEET = [
  { id: "mcp-architect", name: "architect-agent", trustTier: 3 },
  { id: "mcp-api", name: "api-agent", trustTier: 2 },
  { id: "mcp-api-helper", name: "api-helper-agent", trustTier: 1 },
  { id: "mcp-middleware", name: "middleware-agent", trustTier: 2 },
  { id: "mcp-tests", name: "tests-agent", trustTier: 2 },
  { id: "mcp-docs", name: "docs-agent", trustTier: 1 },
  { id: "mcp-ui", name: "ui-agent", trustTier: 1 },
  { id: "mcp-ui-2", name: "ui-components-agent", trustTier: 0 },
];

const WORK = [
  { agent: "mcp-architect", intent: "Rate-limit core: token bucket + clock", scope: ["src/core"], mode: "exclusive", files: ["src/core/bucket.ts", "src/core/clock.ts"] },
  { agent: "mcp-api", intent: "Wire the limiter into /users", scope: ["src/api"], mode: "exclusive", files: ["src/api/routes/users.ts", "src/api/plugin.ts"], holdMs: 9000 },
  { agent: "mcp-middleware", intent: "Sliding-window middleware", scope: ["src/middleware"], mode: "exclusive", files: ["src/middleware/rate-limit.ts"] },
  { agent: "mcp-tests", intent: "Edge-case coverage for the limiter", scope: ["tests/rate-limit"], mode: "exclusive", files: ["tests/rate-limit/window.test.ts"] },
  { agent: "mcp-docs", intent: "Document 429 + Retry-After", scope: ["docs"], mode: "exclusive", files: ["docs/rate-limiting.md"] },
  { agent: "mcp-ui", intent: "Surface the 429 state", scope: ["src/ui"], mode: "shared", files: ["src/ui/RateLimitBanner.tsx"] },
  { agent: "mcp-ui-2", intent: "Shared 429 toast component", scope: ["src/ui/components"], mode: "shared", files: ["src/ui/components/toast.tsx"] },
  ...(WANT_CONFLICT
    ? [{
        agent: "mcp-api-helper",
        intent: "Patch the users route directly (should conflict)",
        scope: ["src/api/routes/users.ts"],
        mode: "exclusive",
        files: ["src/api/routes/users.ts"],
        startDelayMs: 0,
        retries: 30,
      }]
    : []),
];

// ── Pretty logging ───────────────────────────────────────────────────────────
const pad = (s, n) => (s.length >= n ? s : s + " ".repeat(n - s.length));
const WIDTH = Math.max(...FLEET.map((a) => a.name.length));
const c = {
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
  green: (s) => `\x1b[32m${s}\x1b[0m`,
  red: (s) => `\x1b[31m${s}\x1b[0m`,
  yellow: (s) => `\x1b[33m${s}\x1b[0m`,
  bold: (s) => `\x1b[1m${s}\x1b[0m`,
};
const say = (name, msg) => console.log(`  ${pad(name, WIDTH)}  ${msg}`);
const title = (t) => console.log(`\n${c.bold(t)}`);

// ── Setup (admin) ────────────────────────────────────────────────────────────
async function setup() {
  title("Setup (via MCP tools, admin token)");
  await asAdmin("genthub_create_repo", {
    name: REPO,
    description: "MCP-driven agent-fleet demo repository",
  });
  console.log(`  repo            ${REPO}`);

  const tokens = new Map();
  for (const a of FLEET) {
    await asAdmin("genthub_register_agent", { id: a.id, name: a.name, trustTier: a.trustTier });
    const minted = await asAdmin("genthub_agent_token", { agentId: a.id });
    tokens.set(a.id, minted.value.token);
  }
  console.log(`  agents          ${FLEET.length} registered, ${tokens.size} tokens minted`);

  const tasks = new Map();
  for (const w of WORK) {
    const created = await asAdmin("genthub_create_task", { goal: w.intent, baselineRepo: REPO });
    const taskId = created.value.task.id;
    await asAdmin("genthub_assign_task", { taskId, agentId: w.agent });
    await asAdmin("genthub_set_task_status", { taskId, status: "in_progress" });
    tasks.set(w.agent, taskId);
  }
  console.log(`  tasks           ${tasks.size} created and assigned`);
  return { tokens, tasks };
}

// ── One agent's loop, entirely through MCP ───────────────────────────────────
async function runWork(w, ctx, results) {
  const name = FLEET.find((a) => a.id === w.agent)?.name ?? w.agent;
  const mcp = asAgent(ctx.tokens.get(w.agent));
  const taskId = ctx.tasks.get(w.agent);
  const scopePaths = w.scope.join(", ");

  if (w.startDelayMs) await sleep(w.startDelayMs);

  const maxAttempts = 1 + (w.retries ?? 0);
  let change;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const res = await mcp("genthub_declare_change", {
      taskId,
      agentId: w.agent,
      repoName: REPO,
      intent: w.intent,
      scopePaths: w.scope,
      mode: w.mode,
      branch: "main",
      ttlMs: TTL_MS,
    });
    if (!res.isError) {
      change = res.value.change;
      say(name, `${c.dim("declare")}  ${pad(scopePaths, 28)} ${c.green("lease granted")}`);
      break;
    }
    const holders = (res.value?.details?.holders ?? res.value?.holders ?? []) 
      .map((h) => h.agentId ?? h.agent ?? h)
      .join(", ") || "another agent";
    if (attempt === 1) {
      results.conflicts.push({ agent: w.agent, scope: scopePaths, holders });
      say(name, `${c.dim("declare")}  ${pad(scopePaths, 28)} ${c.red("DENIED")} ${c.dim(`held by ${holders}`)}`);
    }
    if (attempt < maxAttempts) await sleep(900);
  }
  if (!change) {
    say(name, c.red("gave up — scope stayed contended"));
    results.denied.push(w.agent);
    return;
  }

  const changeId = change.id;
  const act = (type, message) =>
    mcp("genthub_record_activity", { changeId, type, message }).catch(() => {});

  await sleep(150);
  await act("planning", `mapped ${w.files.length} file(s)`);
  await act("editing", `editing ${w.files[0]}`);
  say(name, `${c.dim("edit")}     ${w.files.join(", ")}`);

  await mcp("genthub_change_token", { changeId });
  say(name, `${c.dim("token")}    ${c.dim("lease-scoped write token minted")}`);

  const head = sha();
  const pushed = await mcp("genthub_push_change", { changeId, headCommit: head, changedPaths: w.files });
  if (pushed.isError) {
    say(name, c.red(`push rejected: ${pushed.value?.error ?? "unknown"}`));
    results.denied.push(w.agent);
    return;
  }
  const inScope = pushed.value?.validation?.inScope?.length ?? 0;
  say(name, `${c.dim("push")}     ${head.slice(0, 10)}  ${c.green(`verified (${inScope} in scope)`)}`);

  const merge = sha();
  if (w.holdMs) {
    say(name, `${c.dim("hold")}     holding the lease ${w.holdMs}ms to force the overlap`);
    await sleep(w.holdMs);
  }
  const promoted = await mcp("genthub_promote_change", { changeId, mergeCommit: merge, ref: "main" });
  if (promoted.isError) {
    say(name, `${c.dim("promote")}  ${c.yellow("held for review")}`);
    results.held.push(w.agent);
    return;
  }
  await act("done", `merged ${w.files[0]} to main`);
  say(name, `${c.dim("promote")}  ${c.green("merged → main @" + merge.slice(0, 10))}`);
  results.merged.push({ agent: w.agent, changeId, files: w.files });
}

// ── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  if (!JSON_OUT) {
    console.log(c.bold(`\nGenthub MCP fleet → ${MCP_URL}`));
    console.log(c.dim(`${REPO} · ${FLEET.length} agents · ${WORK.length} work items${WANT_CONFLICT ? " · 1 deliberate conflict" : ""}`));
  }

  const ctx = await setup();

  title("Run (concurrent, each agent on its own MCP token)");
  const results = { merged: [], held: [], denied: [], conflicts: [] };
  await Promise.all(
    WORK.map(async (w, i) => {
      await sleep(i * STAGGER_MS);
      try {
        await runWork(w, ctx, results);
      } catch (e) {
        say(w.agent, c.red(`error: ${e.message}`));
        results.denied.push(w.agent);
      }
    }),
  );

  const summary = {
    transport: "mcp",
    repo: REPO,
    agents: FLEET.length,
    workItems: WORK.length,
    merged: results.merged.length,
    held: results.held.length,
    failed: results.denied.length,
    conflictsPrevented: results.conflicts.length,
  };

  if (JSON_OUT) {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  title("Done");
  console.log(
    `  ${c.green(summary.merged + " merged")} · ` +
      `${c.red(summary.conflictsPrevented + " conflict(s) prevented")} · ` +
      `${summary.failed} failed`,
  );
  for (const cf of results.conflicts) {
    console.log(c.dim(`  ↳ ${cf.agent} blocked by ${cf.holders}, then proceeded`));
  }
  console.log(`\n  Console: https://genthub.miiglu.com/?repo=${REPO}\n`);

  if (summary.failed > 0 || summary.merged === 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(`\nfleet failed: ${e.message}`);
  process.exit(1);
});
