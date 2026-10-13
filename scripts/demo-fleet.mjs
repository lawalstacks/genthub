#!/usr/bin/env node
/**
 * Genthub demo fleet driver.
 *
 * Seeds a realistic coordination scenario so the live console has something to
 * show:
 *   1. ensures a demo repo exists (Artifacts),
 *   2. registers a fleet of named agents,
 *   3. creates a task,
 *   4. has each agent declare a scoped change — including a deliberate,
 *      overlapping claim that the coordinator DENIES (a conflict prevented),
 *   5. optionally releases a lease to show the give-back flow.
 *
 * All mutating calls require admin auth. Reads are public, so the dashboard
 * shows the result without logging in.
 *
 * Usage:
 *   ADMIN_TOKEN=<token> BASE_URL=http://127.0.0.1:8787/v1 node scripts/demo-fleet.mjs
 *   # against prod:
 *   ADMIN_TOKEN=<token> BASE_URL=https://genthub.lawalqozim.workers.dev/v1 node scripts/demo-fleet.mjs
 */

const BASE_URL = (process.env.BASE_URL ?? "http://127.0.0.1:8787/v1").replace(/\/$/, "");
const ADMIN_TOKEN = process.env.ADMIN_TOKEN;
const REPO = process.env.REPO ?? "genthub-demo";
const RELEASE = process.env.RELEASE !== "0";

if (!ADMIN_TOKEN) {
  console.error("✖ ADMIN_TOKEN is required (it authenticates the seed driver).");
  process.exit(1);
}

const headers = {
  authorization: `Bearer ${ADMIN_TOKEN}`,
  "content-type": "application/json",
};

async function call(method, path, body, { auth = true, expect = [200, 201] } = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: auth ? headers : { accept: "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = text;
  }
  if (!expect.includes(res.status)) {
    const err = new Error(`${method} ${path} → ${res.status}: ${text}`);
    err.status = res.status;
    err.body = json;
    throw err;
  }
  return { status: res.status, body: json };
}

/** Non-fatal helper: run a step, warn on failure, keep the demo going. */
async function tryStep(label, fn) {
  try {
    const out = await fn();
    console.log(`  ✓ ${label}`);
    return out;
  } catch (e) {
    console.log(`  ⚠ ${label} — ${e.message}`);
    return undefined;
  }
}

const AGENTS = [
  { id: "agent-architect", name: "architect-agent", trustTier: 3 },
  { id: "agent-api", name: "api-agent", trustTier: 2 },
  { id: "agent-api-helper", name: "api-helper-agent", trustTier: 1 },
  { id: "agent-middleware", name: "middleware-agent", trustTier: 2 },
  { id: "agent-tests", name: "tests-agent", trustTier: 2 },
  { id: "agent-docs", name: "docs-agent", trustTier: 1 },
  { id: "agent-ui", name: "ui-agent", trustTier: 1 },
  { id: "agent-ui-2", name: "ui-components-agent", trustTier: 0 },
];

/** Declared work. Order matters: the overlap must come AFTER its holder. */
const DECLARATIONS = [
  { agent: "agent-api", intent: "Add rate-limit middleware to /users routes", paths: ["src/api"], mode: "exclusive" },
  { agent: "agent-api-helper", intent: "Patch the users route directly (should conflict)", paths: ["src/api/routes/users.ts"], mode: "exclusive" },
  { agent: "agent-middleware", intent: "Implement the sliding-window limiter", paths: ["src/middleware"], mode: "exclusive" },
  { agent: "agent-tests", intent: "Cover limiter edge cases", paths: ["tests/rate-limit"], mode: "exclusive" },
  { agent: "agent-docs", intent: "Document the new headers", paths: ["docs"], mode: "exclusive" },
  { agent: "agent-ui", intent: "Surface 429 state in the console", paths: ["src/ui"], mode: "shared" },
  { agent: "agent-ui-2", intent: "Add a shared 429 toast component", paths: ["src/ui/components"], mode: "shared" },
];

async function main() {
  console.log(`\nGenthub demo fleet → ${BASE_URL} (repo: ${REPO})\n`);

  console.log("1. Repository");
  await tryStep(`ensure repo "${REPO}"`, () =>
    call("POST", "/repos", { name: REPO, description: "Demo repository for the Genthub console" }),
  );

  console.log("\n2. Fleet");
  for (const a of AGENTS) {
    await tryStep(`register ${a.name}`, () => call("POST", "/agents", a));
  }

  console.log("\n3. Task");
  const task = await tryStep("create task", () =>
    call("POST", "/tasks", {
      goal: "Add per-tenant rate limiting to the public API",
      baselineRepo: REPO,
    }),
  );
  const taskId = task?.body?.task?.id;
  if (!taskId) {
    console.error("\n✖ Could not create a task; aborting (declarations need a task id).");
    process.exit(1);
  }
  console.log(`    task id: ${taskId}`);

  console.log("\n4. Declarations (watch for the denied one)");
  const granted = [];
  let denied = 0;
  for (const d of DECLARATIONS) {
    try {
      const res = await call(
        "POST",
        "/changes",
        {
          taskId,
          agentId: d.agent,
          repoName: REPO,
          branch: "main",
          intent: d.intent,
          scope: { paths: d.paths, mode: d.mode },
          ttlMs: 120_000,
        },
        { expect: [200, 201, 409] },
      );
      if (res.status === 201) {
        granted.push(res.body.change.id);
        console.log(`  ✓ granted  ${d.agent.padEnd(18)} ${d.paths.join(", ")} (${d.mode})`);
      } else {
        denied += 1;
        const holders = (res.body.holders ?? []).join(", ");
        console.log(`  ✖ DENIED   ${d.agent.padEnd(18)} ${d.paths.join(", ")} — held by ${holders}`);
      }
    } catch (e) {
      console.log(`  ⚠ ${d.agent} — ${e.message}`);
    }
  }

  if (RELEASE && granted.length > 0) {
    console.log("\n5. Release");
    await tryStep(`release earliest lease (${granted[0]})`, () =>
      call("POST", `/changes/${granted[0]}/release`),
    );
  }

  console.log(
    `\nDone. ${granted.length} lease(s) granted, ${denied} conflict(s) prevented.\n` +
      `Open the console: ${BASE_URL.replace(/\/v1$/, "")}/?repo=${REPO}\n`,
  );
}

main().catch((e) => {
  console.error(`\n✖ demo fleet failed: ${e.message}`);
  process.exit(1);
});
