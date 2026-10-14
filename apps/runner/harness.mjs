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

// git auth is injected as an HTTP header (never in the URL). It is the lease
// token — minted per change — not the agent token, so it is computed after the
// lease is granted (see step 2).
let authArgs = [];
function git(args, opts = {}) {
  return execFileSync("git", [...authArgs, ...args], {
    cwd: repoDir,
    encoding: "utf8",
    ...opts,
  });
}
function commit(name, message) {
  return git(["-c", `user.email=${name}@genthub`, "-c", `user.name=${name}`, "commit", "-m", message]);
}

async function main() {
  // 1. Declare the intent; the coordinator grants or denies an atomic lease.
  const dec = await api("/v1/changes", "POST", {
    taskId,
    agentId,
    repoName: repo,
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
  note("declared", `scope ${paths.join(", ")}`);

  // 2. Mint the scoped write token (only issued while the lease is held). This
  //    is also the git credential for clone/push.
  const tok = await api(`/v1/changes/${changeId}/token`, "POST");
  if (!tok.ok) {
    note("error", `no lease token: ${JSON.stringify(tok.body)}`);
    return finish({ status: "failed", error: tok.body });
  }
  const leaseB64 = Buffer.from(`x:${tok.body.token}`).toString("base64");
  authArgs = ["-c", `http.extraHeader=Authorization: Basic ${leaseB64}`];

  // 3. Clone the repo into an ephemeral workspace on a scratch branch.
  execFileSync("rm", ["-rf", repoDir]);
  execFileSync("git", [...authArgs, "clone", "--depth", "1", remote, repoDir], {
    cwd: "/workspace",
    encoding: "utf8",
  });
  note("cloned", remote);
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

  // 6. Push the scratch branch.
  git(["push", "-q", "origin", `${scratch}:${scratch}`]);
  note("pushed", scratch);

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

  // 8. Merge into the target ref and push it (this is the real reintegration).
  //    The target ref is guaranteed to exist: the API refuses to dispatch to a
  //    repo with no commits (`repo_unseeded`), and seeding is an explicit
  //    operator step (POST /v1/repos/{name}/seed). The harness never decides
  //    whether to bootstrap a repository.
  git(["fetch", "origin", targetRef, "--depth", "1"]);
  git(["checkout", "-B", targetRef, `origin/${targetRef}`]);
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
  const merge = git(["rev-parse", "HEAD"]).trim();
  git(["push", "-q", "origin", `${targetRef}:${targetRef}`]);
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
