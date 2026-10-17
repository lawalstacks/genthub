#!/usr/bin/env node
// Genthub managed agent. Runs inside the sandbox as a real agent and performs
// the whole coordination loop against the Genthub API:
//
//   declare intent -> atomic lease -> clone -> Code Mode edit (model program,
//   executed sandboxed by the runner) -> commit -> push -> validate
//   -> merge into target -> promote -> release
//
// Coarse milestones are reported to the live console; the heavy detail stays in
// git and in D1. stdout ends with a single JSON result; progress goes to stderr.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { execFileSync } from "node:child_process";

const cfg = JSON.parse(readFileSync("/workspace/run.json", "utf8"));
const {
  apiUrl,
  agentToken,
  agentId,
  repo,
  remote,
  fork,
  forkRemote,
  forkToken,
  taskId,
  goal,
  intent,
  paths,
  targetRef = "main",
  runnerUrl,
  model,
  runnerSecret,
  context,
  siblings,
} = cfg;

const auth = {
  authorization: `Bearer ${agentToken}`,
  "content-type": "application/json",
};
const steps = [];
const repoDir = "/workspace/repo";

function note(step, message) {
  steps.push({ step, message });
  process.stderr.write(`[agent] ${step}${message ? ": " + message : ""}\n`);
}

async function api(path, method = "GET", body) {
  const res = await fetch(apiUrl + path, {
    method,
    headers: auth,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text;
  }
  return { status: res.status, ok: res.ok, body: parsed };
}

function finish(result) {
  process.stdout.write(JSON.stringify({ ...result, steps }, null, 2));
}

// Git credentials, one per authority — injected as an HTTP header, never in
// the URL:
// - forkAuth:  the run's fork token. Opens ONLY this run's fork; used to
//   clone and to push the scratch branch. Empty on the shared-repo flow.
// - leaseAuth: the per-change lease token, minted in step 2. The ONLY
//   credential that touches the canonical repo (fetch + merge + push at
//   promote). Nothing else ever writes the shared ref.
const forkAuth = forkToken
  ? [
      "-c",
      `http.extraHeader=Authorization: Basic ${Buffer.from(`x:${forkToken}`).toString("base64")}`,
    ]
  : [];
let leaseAuth = [];
function git(args, opts = {}) {
  const { gitAuth, ...rest } = opts;
  return execFileSync("git", [...(gitAuth ?? leaseAuth), ...args], {
    cwd: repoDir,
    encoding: "utf8",
    ...rest,
  });
}
function commit(name, message) {
  return git(["-c", `user.email=${name}@genthub`, "-c", `user.name=${name}`, "commit", "-m", message]);
}

// ─── Repo context (2.3): a bounded, deterministic snapshot of the checkout. ──
// Contents are inlined for text files up to per-file and total budgets so the
// prompt stays bounded no matter how large the repo is; everything else stays
// tree-only. The runner re-bounds whatever arrives here (belt and braces).
const MAX_TREE = 600;
const MAX_CONTEXT_FILES = 200;
const MAX_FILE_BYTES = 48 * 1024;
const MAX_CONTEXT_BYTES = 400 * 1024;
const TEXT_EXT =
  /\.(c|cc|conf|cpp|cjs|css|csv|env|go|gql|graphql|html|ini|java|js|json|jsonc|jsx|lock|md|mjs|mod|py|rb|rs|sh|sql|sum|svelte|toml|ts|tsx|txt|vue|xml|yaml|yml)$/i;

function collectContext() {
  const listed = git(["ls-files"])
    .split("\n")
    .filter((s) => s.length > 0)
    .sort();
  const tree = listed.slice(0, MAX_TREE);
  const files = [];
  let budget = MAX_CONTEXT_BYTES;
  for (const p of listed) {
    if (files.length >= MAX_CONTEXT_FILES || budget <= 0) break;
    if (!TEXT_EXT.test(p)) continue;
    let content;
    try {
      content = readFileSync(`${repoDir}/${p}`, "utf8");
    } catch {
      continue;
    }
    if (content.includes("\0")) continue; // binary despite the extension
    const size = Buffer.byteLength(content, "utf8");
    if (size > MAX_FILE_BYTES) continue;
    files.push({ path: p, content });
    budget -= size;
  }
  return { tree, files };
}

async function main() {
  // 1. Declare the intent; the coordinator grants or denies an atomic lease.
  //    `forkRepo` binds the change to this run's fork — the API rejects a
  //    fork no dispatch created for this task (403 invalid_fork).
  const dec = await api("/v1/changes", "POST", {
    taskId,
    agentId,
    repoName: repo,
    forkRepo: fork,
    intent,
    scope: { paths, mode: "exclusive" },
    ttlMs: 600_000,
  });
  if (dec.status === 409) {
    note("blocked", `lease denied; holders: ${JSON.stringify(dec.body.holders ?? [])}`);
    return finish({ status: "blocked", holders: dec.body.holders ?? [] });
  }
  if (!dec.ok) {
    note("error", `declare failed: ${JSON.stringify(dec.body)}`);
    return finish({ status: "failed", error: dec.body });
  }
  const changeId = dec.body.change.id;
  note("declared", `scope ${paths.join(", ")}${fork ? ` (fork ${fork})` : ""}`);

  // 2. Mint the scoped write token (only issued while the lease is held). On
  //    the fork flow this credential is used ONLY for the canonical fetch and
  //    push at promote; the fork token does the cloning and scratch push.
  const tok = await api(`/v1/changes/${changeId}/token`, "POST");
  if (!tok.ok) {
    note("error", `no lease token: ${JSON.stringify(tok.body)}`);
    return finish({ status: "failed", error: tok.body });
  }
  const leaseB64 = Buffer.from(`x:${tok.body.token}`).toString("base64");
  leaseAuth = ["-c", `http.extraHeader=Authorization: Basic ${leaseB64}`];

  // 3. Clone into an ephemeral workspace on a scratch branch. Fork flow: the
  //    run clones ITS OWN fork; shared-repo flow: the canonical repo, exactly
  //    as before.
  const workRemote = fork ? forkRemote : remote;
  execFileSync("rm", ["-rf", repoDir]);
  execFileSync(
    "git",
    [...(fork ? forkAuth : leaseAuth), "clone", "--depth", "1", workRemote, repoDir],
    { cwd: "/workspace", encoding: "utf8" },
  );
  note("cloned", workRemote);
  const scratch = `agent/${changeId.slice(0, 8)}`;
  git(["checkout", "-b", scratch]);

  // 4. Code Mode (2.2): snapshot the checkout (2.3) and ask the runner to
  //    turn it into edits. The model writes a PROGRAM; the runner executes it
  //    in an isolated Dynamic Worker (no network, no bindings) and validates
  //    the result against our declared scope before returning it. One bounded
  //    retry with the rejection detail; `no model configured` (503) fails
  //    closed — no silent stub fallback.
  if (!runnerUrl || !runnerSecret) {
    note("error", "run config missing runnerUrl/runnerSecret");
    return finish({ status: "failed", error: "run config missing runnerUrl/runnerSecret" });
  }
  const context = collectContext();
  note("context", `${context.files.length} files / ${context.tree.length} paths`);
  let plan = null;
  let planErr = "";
  for (let attempt = 0; attempt < 2 && !plan; attempt++) {
    const res = await fetch(`${runnerUrl}/plan`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-genthub-runner-secret": runnerSecret,
      },
      body: JSON.stringify({
        goal,
        intent,
        paths,
        context,
        model,
        feedback: planErr || undefined,
        // Dispatch snapshot from the platform (SPEC §18.1) — undefined is
        // fine, /plan defaults it to an empty block.
        dispatch:
          context || (Array.isArray(siblings) && siblings.length)
            ? { context: context ?? "", siblings: siblings ?? [] }
            : undefined,
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (res.ok && Array.isArray(body.files) && body.files.length > 0) {
      plan = body;
      break;
    }
    const detail = Array.isArray(body.detail) ? body.detail.join("; ") : "";
    if (res.status === 503) {
      note("error", `no model configured: ${detail}`);
      return finish({ status: "failed", error: `no model configured: ${detail}` });
    }
    planErr = res.ok
      ? "model returned an empty edit set"
      : `${body.error ?? res.status}${detail ? `: ${detail}` : ""}`;
  }
  if (!plan) {
    note("error", `plan failed: ${planErr || "no plan"}`);
    return finish({ status: "failed", error: `plan failed: ${planErr || "no plan"}` });
  }
  note("brain", `${plan.source ?? "unknown"}:${plan.model ?? "?"}`);

  const changedPaths = [];
  for (const f of plan.files) {
    const rel = String(f.path).replace(/^\.\//, "").replace(/^\/+/, "");
    if (!rel || rel.split("/").includes("..")) continue;
    const abs = `${repoDir}/${rel}`;
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, f.content);
    changedPaths.push(rel);
  }
  if (changedPaths.length === 0) {
    note("error", "plan produced no applicable files");
    return finish({ status: "failed", error: "plan produced no applicable files" });
  }
  await api(`/v1/changes/${changeId}/activity`, "POST", {
    type: "editing",
    message: plan.summary || `edited ${changedPaths.length} file(s)`,
  });
  note("edited", changedPaths.join(", "));

  // 5. Commit.
  git(["add", "-A"]);
  commit(agentId, plan.message || `feat: ${goal.slice(0, 72)}`);
  const head = git(["rev-parse", "HEAD"]).trim();
  note("commit", head.slice(0, 7));

  // 6. Push the scratch branch — to the run's own fork when fork-per-run
  //    (the shared-repo flow pushes its scratch to the canonical repo, as
  //    always). Either way the diff is validated server-side before promote.
  git(["push", "-q", "origin", `${scratch}:${scratch}`], {
    gitAuth: fork ? forkAuth : leaseAuth,
  });
  note("pushed", fork ? `${scratch} -> ${fork}` : scratch);

  // 7. Ask the server to validate the diff against the declared scope.
  //    A lost or unreadable reply must not orphan a good diff: /push is a
  //    pure re-verification for the same head+paths, so a missing status is
  //    retried before halting. Run 54319892 — the server validated (review
  //    recorded, 6/6 in scope) but the reply came back empty; the halt left
  //    change 851535f4 stranded at "validated" with no one left to promote.
  let pushed = await api(`/v1/changes/${changeId}/push`, "POST", {
    headCommit: head,
    changedPaths,
  });
  let status = pushed.body?.change?.status;
  for (let attempt = 0; status === undefined && attempt < 2; attempt++) {
    note("validate-retry", `no status in reply (http ${pushed.status}); retry ${attempt + 1}/2`);
    await new Promise((r) => setTimeout(r, 2_000 * (attempt + 1)));
    pushed = await api(`/v1/changes/${changeId}/push`, "POST", {
      headCommit: head,
      changedPaths,
    });
    status = pushed.body?.change?.status;
  }
  note("validated", String(status));
  if (status !== "validated") {
    note("halt", `push status ${status}; not promoting`);
    return finish({ status: status ?? "failed", changeId, head });
  }

  // 7b. Pre-merge authorization: the server weighs trust tier + review state
  //     BEFORE any git merge happens. On refusal the run stops here and the
  //     target ref is never touched — the gate is not post-hoc bookkeeping.
  const authz = await api(`/v1/changes/${changeId}/authorize-merge`, "POST");
  if (!authz.ok) {
    const code = authz.body?.code ?? "not_authorized";
    note("blocked", `merge not authorized (${code}): ${authz.body?.error ?? ""}`);
    return finish({ status: "blocked", changeId, head, error: `merge not authorized: ${code}` });
  }
  note("authorized", "server cleared the merge (trust + review)");

  // 8. Merge into the target ref and push it — the real reintegration, always
  //    on the CANONICAL repo (with fork-per-run `origin` is the run's fork, so
  //    the baseline is fetched/pushed by URL with the lease token: the only
  //    credential that writes the shared ref). The ref is guaranteed to exist
  //    — dispatch refuses unseeded repos — so nothing here bootstraps history.
  //
  //    Concurrent promotes are a compare-and-swap: another run may land its
  //    merge between our fetch and our push, which the server rejects as a
  //    stale ref. Re-fetch, re-merge and retry — bounded (6 attempts, capped
  //    backoff), so a hot ref delays this run by seconds instead of failing
  //    it. A genuine conflict still throws immediately (merge runs outside
  //    the retry's swallow); retries only ever re-merge cleanly.
  //
  //    The fetch is deliberately NOT shallow. A depth-1 fetch of a tip that
  //    moved under us severs ancestry from our baseline, and git then
  //    (correctly) refuses to merge unrelated histories — the retry could
  //    never recover. Pulling the ref's full (small) history keeps the real
  //    merge-base reachable. The clone stays shallow: scratch work needs only
  //    the baseline tip, which is itself the merge-base.
  const canonical = fork ? remote : "origin";
  let merge = "";
  for (let attempt = 0; ; attempt++) {
    git(["fetch", canonical, targetRef]);
    git(["checkout", "-B", targetRef, "FETCH_HEAD"]);
    git([
      "-c",
      `user.email=${agentId}@genthub`,
      "-c",
      `user.name=${agentId}`,
      "merge",
      "--no-ff",
      "-m",
      `merge ${scratch}`,
      scratch,
    ]);
    merge = git(["rev-parse", "HEAD"]).trim();
    try {
      git(["push", "-q", canonical, `${targetRef}:${targetRef}`], { gitAuth: leaseAuth });
      break;
    } catch (e) {
      if (attempt >= 5) throw e;
      note("promote-retry", `ref moved under us (attempt ${attempt + 1}/6); re-merging`);
      await new Promise((r) => setTimeout(r, Math.min(1_000, 250 * (attempt + 1))));
    }
  }
  note("merged", merge.slice(0, 7));

  // 9. Promote (records the merge, releases the lease) and release explicitly.
  const prom = await api(`/v1/changes/${changeId}/promote`, "POST", {
    mergeCommit: merge,
    ref: targetRef,
  });
  note("promoted", JSON.stringify(prom.body?.change ?? prom.body));
  await api(`/v1/changes/${changeId}/release`, "POST");

  return finish({ status: "done", changeId, head, merge });
}

main().catch((e) => {
  note("error", String(e?.stack ?? e));
  finish({ status: "failed", error: String(e) });
});
