#!/usr/bin/env node
// Genthub managed agent. Runs inside the sandbox as a real agent and performs
// the whole coordination loop against the Genthub API:
//
//   declare intent -> atomic lease -> clone -> edit -> commit -> push
//   -> validate -> merge into target -> promote -> release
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
  edit,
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

  // 4. Apply the edit (produced by the runner's model).
  const changedPaths = [];
  for (const f of edit.files) {
    const abs = `${repoDir}/${f.path}`;
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, f.content);
    changedPaths.push(f.path);
  }
  await api(`/v1/changes/${changeId}/activity`, "POST", {
    type: "editing",
    message: edit.summary,
  });
  note("edited", changedPaths.join(", "));

  // 5. Commit.
  git(["add", "-A"]);
  commit(agentId, edit.message);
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
  const pushed = await api(`/v1/changes/${changeId}/push`, "POST", {
    headCommit: head,
    changedPaths,
  });
  const status = pushed.body?.change?.status;
  note("validated", String(status));
  if (status !== "validated") {
    note("halt", `push status ${status}; not promoting`);
    return finish({ status: status ?? "failed", changeId, head });
  }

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
