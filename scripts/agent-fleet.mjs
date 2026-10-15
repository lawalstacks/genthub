#!/usr/bin/env node
/**
 * Genthub agent fleet — the live coordination demo.
 *
 * Spins up N *independent* agents, each authenticated with its OWN agent token
 * (agt_…), and has them work CONCURRENTLY against one repo. Every agent runs the
 * real loop end to end:
 *
 *     declare intent ──▶ (atomic scoped lease) ──▶ activity ──▶ lease token
 *         ──▶ push (diff verified against scope) ──▶ promote (review-gated)
 *
 * One agent deliberately claims a scope that overlaps a teammate's live lease,
 * so the coordinator DENIES it up front (a conflict prevented) — then the agent
 * retries once the holder merges. That is the whole point of genthub: agents
 * proceed in parallel without stepping on each other.
 *
 * Setup (repo, agents, tasks) uses the admin token; every mutating step of the
 * work loop uses the agent's own token, so ownership and scoping are real.
 *
 * Usage:
 *   ADMIN_TOKEN=<token> node scripts/agent-fleet.mjs
 *   ADMIN_TOKEN=<token> BASE_URL=https://genthub.miiglu.com/v1 node scripts/agent-fleet.mjs
 *
 * Env:
 *   BASE_URL     API root (default http://127.0.0.1:8787/v1)
 *   ADMIN_TOKEN  required — authenticates the seed/setup phase
 *   REPO         target repo (default genthub-demo)
 *   STAGGER_MS   delay between agent starts, ms (default 250)
 *   STEP_MS      think/act time between loop steps, ms (default 350)
 *   TTL_MS       lease TTL requested by agents (default 90000)
 *   CONFLICT     set 0 to skip the deliberate overlap (default 1)
 *   JSON         set 1 for a compact JSON summary instead of the narrative
 */

import { randomBytes } from "node:crypto";

const BASE_URL = (process.env.BASE_URL ?? "http://127.0.0.1:8787/v1").replace(/\/+$/, "");
const ADMIN_TOKEN = process.env.ADMIN_TOKEN;
const REPO = process.env.REPO ?? "genthub-demo";
const STAGGER_MS = number(process.env.STAGGER_MS, 250);
const STEP_MS = number(process.env.STEP_MS, 350);
const TTL_MS = number(process.env.TTL_MS, 90_000);
const WANT_CONFLICT = process.env.CONFLICT !== "0";
const JSON_OUT = process.env.JSON === "1";

if (!ADMIN_TOKEN) {
  console.error("✖ ADMIN_TOKEN is required (it runs the setup phase).");
  process.exit(1);
}

function number(v, dflt) {
  const n = Number(v);
  return Number.isFinite(n) ? n : dflt;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = () => randomBytes(20).toString("hex");

// ── HTTP ─────────────────────────────────────────────────────────────────────
// Plain fetch, GET retried on transient network errors (this sandbox and flaky
// WiFi both drop connections). POSTs are never auto-retried: a lease is a real
// side effect and we must not risk a silent double-declare.

async function call(method, path, { token, body, expect = [] } = {}) {
  const headers = { accept: "application/json" };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (token) headers.authorization = `Bearer ${token}`;

  const attempts = method === "GET" ? 5 : 1;
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(`${BASE_URL}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      let json;
      try {
        json = text ? JSON.parse(text) : undefined;
      } catch {
        json = text;
      }
      if (!res.ok && !expect.includes(res.status)) {
        const err = new Error(`${method} ${path} → ${res.status}`);
        err.status = res.status;
        err.body = json;
        throw err;
      }
      return { status: res.status, body: json };
    } catch (e) {
      lastErr = e;
      if (e.status !== undefined) throw e; // real HTTP error — don't retry
      await sleep(300 * (i + 1));
    }
  }
  throw lastErr;
}

const admin = (method, path, body, expect) =>
  call(method, path, { token: ADMIN_TOKEN, body, expect });
const asAgent = (token) => (method, path, body, expect) =>
  call(method, path, { token, body, expect });

// ── Roster + work ────────────────────────────────────────────────────────────
// Scopes are chosen to tile the repo cleanly. `files` is what the agent actually
// edits — kept inside the declared scope so push-time verification passes.

const FLEET = [
  { id: "agent-architect", name: "architect-agent", trustTier: 3 },
  { id: "agent-api", name: "api-agent", trustTier: 2 },
  { id: "agent-api-helper", name: "api-helper-agent", trustTier: 1 },
  { id: "agent-middleware", name: "middleware-agent", trustTier: 2 },
  { id: "agent-tests", name: "tests-agent", trustTier: 2 },
  { id: "agent-docs", name: "docs-agent", trustTier: 1 },
  { id: "agent-ui", name: "ui-agent", trustTier: 1 },
  { id: "agent-ui-2", name: "ui-components-agent", trustTier: 0 },
];

const WORK = [
  {
    agent: "agent-architect",
    intent: "Lay down the rate-limit core: token bucket + clock",
    scope: { paths: ["src/core"], mode: "exclusive" },
    files: ["src/core/bucket.ts", "src/core/clock.ts"],
  },
  {
    agent: "agent-api",
    intent: "Wire the limiter into the /users routes",
    scope: { paths: ["src/api"], mode: "exclusive" },
    files: ["src/api/routes/users.ts", "src/api/plugin.ts"],
  },
  {
    agent: "agent-middleware",
    intent: "Implement the sliding-window middleware",
    scope: { paths: ["src/middleware"], mode: "exclusive" },
    files: ["src/middleware/rate-limit.ts"],
  },
  {
    agent: "agent-tests",
    intent: "Cover the limiter's edge cases",
    scope: { paths: ["tests/rate-limit"], mode: "exclusive" },
    files: ["tests/rate-limit/window.test.ts", "tests/rate-limit/burst.test.ts"],
  },
  {
    agent: "agent-docs",
    intent: "Document the 429 response and Retry-After header",
    scope: { paths: ["docs"], mode: "exclusive" },
    files: ["docs/rate-limiting.md"],
  },
  {
    agent: "agent-ui",
    intent: "Surface the 429 state in the console",
    scope: { paths: ["src/ui"], mode: "shared" },
    files: ["src/ui/RateLimitBanner.tsx"],
  },
  {
    agent: "agent-ui-2",
    intent: "Add a shared 429 toast component",
    scope: { paths: ["src/ui/components"], mode: "shared" },
    files: ["src/ui/components/toast.tsx"],
  },
  // The deliberate conflict: a helper edits a file INSIDE api-agent's live
  // `src/api` lease. It must be denied, then succeed after api-agent merges.
  ...(WANT_CONFLICT
    ? [
        {
          agent: "agent-api-helper",
          intent: "Patch the users route directly (should conflict)",
          scope: { paths: ["src/api/routes/users.ts"], mode: "exclusive" },
          files: ["src/api/routes/users.ts"],
          conflictsWith: "agent-api",
          startDelayMs: 700,
          retries: 25,
        },
      ]
    : []),
];

// ── Pretty logging ───────────────────────────────────────────────────────────
const pad = (s, n) => (s.length >= n ? s : s + " ".repeat(n - s.length));
const WIDTH = Math.max(...FLEET.map((a) => a.name.length));
const color = {
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
  green: (s) => `\x1b[32m${s}\x1b[0m`,
  red: (s) => `\x1b[31m${s}\x1b[0m`,
  yellow: (s) => `\x1b[33m${s}\x1b[0m`,
  bold: (s) => `\x1b[1m${s}\x1b[0m`,
};
const say = (name, msg) => console.log(`  ${pad(name, WIDTH)}  ${msg}`);

function title(t) {
  console.log(`\n${color.bold(t)}`);
}

// ── Setup ────────────────────────────────────────────────────────────────────
async function setup() {
  title("Setup");
  const existing = await admin("GET", `/repos/${encodeURIComponent(REPO)}`, undefined, [200, 404]);
  if (existing.status === 404) {
    await admin("POST", "/repos", {
      name: REPO,
      description: "Live agent-fleet demo repository",
    });
  }
  console.log(`  ✓ repo            ${REPO}${existing.status === 404 ? " (created)" : ""}`);

  const tokens = new Map();
  for (const a of FLEET) {
    await admin("POST", "/agents", {
      id: a.id,
      name: a.name,
      trustTier: a.trustTier,
    }, [200, 201, 400, 409]);
    const minted = await admin("POST", `/agents/${encodeURIComponent(a.id)}/token`);
    tokens.set(a.id, minted.body.token);
  }
  console.log(`  ✓ agents          ${FLEET.length} registered, ${tokens.size} tokens minted`);

  const tasks = new Map();
  for (const w of WORK) {
    const created = await admin("POST", "/tasks", {
      goal: w.intent,
      baselineRepo: REPO,
    });
    const taskId = created.body.task.id;
    await admin("POST", `/tasks/${taskId}/assign`, { agentId: w.agent });
    await admin("POST", `/tasks/${taskId}/status`, { status: "in_progress" });
    tasks.set(w.agent, taskId);
  }
  console.log(`  ✓ tasks           ${tasks.size} created and assigned`);
  return { tokens, tasks };
}

// ── One agent's full loop ────────────────────────────────────────────────────
async function runWork(w, ctx, results) {
  const name = FLEET.find((a) => a.id === w.agent)?.name ?? w.agent;
  const token = ctx.tokens.get(w.agent);
  const taskId = ctx.tasks.get(w.agent);
  const api = asAgent(token);
  const files = w.files;
  const scopePaths = w.scope.paths.join(", ");

  if (w.startDelayMs) await sleep(w.startDelayMs);

  // 1. Declare the intent + attempt the atomic scoped lease, retrying if a
  //    teammate currently holds overlapping scope (the conflict story).
  const maxAttempts = 1 + (w.retries ?? 0);
  let declared;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const res = await api(
      "POST",
      "/changes",
      {
        taskId,
        agentId: w.agent,
        repoName: REPO,
        branch: "main",
        intent: w.intent,
        scope: w.scope,
        ttlMs: TTL_MS,
      },
      [201, 409],
    );
    if (res.status === 201) {
      declared = res.body;
      say(
        name,
        `${color.dim("declare")}  ${pad(scopePaths, 26)} ${color.green("lease granted")}`,
      );
      break;
    }
    const holders = (res.body.holders ?? []).join(", ") || "another agent";
    if (attempt === 1) {
      results.conflicts.push({ agent: w.agent, scope: scopePaths, holders: res.body.holders });
      say(
        name,
        `${color.dim("declare")}  ${pad(scopePaths, 26)} ${color.red("DENIED")} ${color.dim(`— held by ${holders}`)}`,
      );
    }
    if (attempt < maxAttempts) {
      await sleep(900);
      if (attempt === maxAttempts - 1) say(name, color.dim("…retrying once the holder merges"));
    }
  }
  if (!declared) {
    say(name, color.red("gave up — scope stayed contended"));
    results.denied.push(w.agent);
    return;
  }

  const changeId = declared.change.id;
  const act = (type, message) =>
    api("POST", `/changes/${changeId}/activity`, { type, message }).catch(() => {});

  // 2. Think, edit, verify — reporting coarse milestones that ping the live bus.
  await sleep(STEP_MS);
  await act("planning", `mapped ${files.length} file(s) for "${w.intent}"`);
  say(name, `${color.dim("plan")}     ${files.length} file(s)`);

  await sleep(STEP_MS);
  await act("editing", `editing ${files[0]}`);
  say(name, `${color.dim("edit")}     ${files.join(", ")}`);

  // 3. Mint the lease-scoped write token (only exists while the lease is live).
  const lease = await api("POST", `/changes/${changeId}/token`);
  say(name, `${color.dim("token")}    ${color.dim(lease.body.token.slice(0, 22) + "…")}`);

  // 4. Push the commit; the server verifies the diff against the declared scope.
  const head = sha();
  const pushed = await api("POST", `/changes/${changeId}/push`, {
    headCommit: head,
    changedPaths: files,
  });
  const validation = pushed.body.validation ?? {};
  say(
    name,
    `${color.dim("push")}     ${head.slice(0, 10)}  ${color.green(`verified (${validation.inScope?.length ?? 0} in scope)`)}`,
  );

  // 5. Promote (review-gated). Only a validated change may merge.
  await sleep(STEP_MS);
  const merge = sha();
  const promoted = await api(
    "POST",
    `/changes/${changeId}/promote`,
    { mergeCommit: merge, ref: "main" },
    [200, 409],
  );
  if (promoted.status === 200) {
    await act("done", `merged ${files[0]} to main`);
    say(name, `${color.dim("promote")}  ${color.green("merged → main @" + merge.slice(0, 10))}`);
    results.merged.push({ agent: w.agent, changeId, files });
  } else {
    say(name, `${color.dim("promote")}  ${color.yellow("held for review")}`);
    results.held.push(w.agent);
  }
}

// ── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  if (!JSON_OUT) {
    console.log(color.bold(`\nGenthub agent fleet → ${BASE_URL}`));
    console.log(color.dim(`${REPO} · ${FLEET.length} agents · ${WORK.length} work items${WANT_CONFLICT ? " · 1 deliberate conflict" : ""}\n`));
  }

  const ctx = await setup();

  title("Run");
  const results = { merged: [], held: [], denied: [], conflicts: [] };
  await Promise.all(
    WORK.map(async (w, i) => {
      await sleep(i * STAGGER_MS);
      try {
        await runWork(w, ctx, results);
      } catch (e) {
        const name = FLEET.find((a) => a.id === w.agent)?.name ?? w.agent;
        say(name, color.red(`error: ${e.message}`));
        results.denied.push(w.agent);
      }
    }),
  );

  const summary = {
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
    `  ${color.green(summary.merged + " merged")} · ` +
      `${color.red(summary.conflictsPrevented + " conflict(s) prevented")} · ` +
      `${summary.failed} failed`,
  );
  for (const c of results.conflicts) {
    console.log(color.dim(`  ↳ ${c.agent} was blocked by ${(c.holders ?? []).join(", ")}, then proceeded`));
  }
  console.log(`\n  Console: ${BASE_URL.replace(/\/v1$/, "")}/?repo=${REPO}\n`);

  if (summary.failed > 0 && summary.merged === 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(`\n✖ fleet failed: ${e.message}`);
  if (e.body) console.error(JSON.stringify(e.body));
  process.exit(1);
});
