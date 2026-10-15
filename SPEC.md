# Genthub — the Git platform for the agentic era

> **GitHub was built for humans merging at the end. Genthub is built for the agents that
> come next: hundreds of thousands working on one codebase at once.**

**Status**: Full-mode spec · platform live in production · **Date**: 2026-10-15
**Owner**: Miiglu LTD
**Challenge**: Entered Cloudflare *"Build the next GitHub"*, but the competition is not
open to our region — **ineligible on location, not on merit**. No panel to wait for:
all energy now goes into shipping the product itself (see §18, the post-challenge
build phase).
**Foundation**: Cloudflare Workers, Artifacts, Durable Objects, Queues, Workflows,
Containers/Sandbox, Vectorize, Analytics Engine
**Related**: `ROADMAP.md`, `DEMO.md`

---

## Table of Contents

1. [Position, Problem & Thesis](#1-position-problem--thesis)
2. [Goals & Non-Goals](#2-goals--non-goals)
3. [Design Principles (binding)](#3-design-principles-binding)
4. [The Primitive Model — Git, Inverted](#4-the-primitive-model--git-inverted)
5. [Architecture — Seven Layers](#5-architecture--seven-layers)
6. [The Concurrency Model](#6-the-concurrency-model)
7. [Merge & Reintegration](#7-merge--reintegration)
8. [Review at Scale](#8-review-at-scale)
9. [Context Preservation — Why-Chains](#9-context-preservation--why-chains)
10. [Agent Identity & Trust](#10-agent-identity--trust)
11. [Data Model](#11-data-model)
12. [Scale & Sharding](#12-scale--sharding)
13. [Security, Tenancy & Jurisdiction](#13-security-tenancy--jurisdiction)
14. [Product Experience & Observability](#14-product-experience--observability)
15. [API Surface](#15-api-surface)
16. [Failure Modes & Recovery](#16-failure-modes--recovery)
17. [Open Questions](#17-open-questions)
18. [Phase-P Extensions — Post-Challenge Build](#18-phase-p-extensions--post-challenge-build)

---

## 1. Position, Problem & Thesis

### 1.1 The vision — build the next GitHub, for agents

Cloudflare's challenge is blunt: *build a new way for hundreds of thousands of agents to
work on changes concurrently*, and rethink repositories, branches, pull requests,
worktrees, code review, and merge conflicts for a world where most code is written by
agents that never sleep. **Genthub is that platform.** Its first-class user is the agent,
not the human at the end of the queue.

GitHub's shape — branch, open a PR, wait for review, resolve conflicts, merge — assumes a
small number of humans reconciling work asynchronously. Genthub keeps what GitHub is good
at (real repositories, real Git, real review) and lifts the work humans do *at the end* to
the moment work *starts*: a declared, arbitrated scope; continuous review; durable context;
and a merge engine that decides what ships.

### 1.2 The problem

Git's collaboration primitives — repositories, branches, pull requests, worktrees,
merge — were designed around a specific assumption: **a small number of humans, working
asynchronously, who reconcile their work periodically.** Branches diverge slowly; review
is a gate before merge; conflicts are resolved by a human at the end.

That model degrades as the number of concurrent writers grows:

- Branches diverge faster than humans can reconcile them.
- Conflicts are **discovered too late** — after both agents have done all their work.
- Merge cost grows super-linearly with concurrency (N branches → O(N²) pairwise pain).
- Review becomes the bottleneck: one PR queue, human reviewers, serial merge.
- **Intent is lost**: git records *what* changed, never *why*.

At hundreds or thousands of concurrent agents, the git model stops being a coordination
mechanism and becomes a **collision generator**.

### 1.3 The thesis

> **Detect collisions at intent time, before any work starts — not at merge time, after
> all the work is done.**

An agent does not fork a branch and hope. It **declares an intent** — a scoped claim over
the code regions it will touch. A coordinator grants atomic leases. Disjoint intents run
fully in parallel; overlapping intents serialize or are denied *with the holder's identity*
so agents can negotiate. Merge conflicts become rare *by construction*, because two agents
never knowingly worked on the same region at the same time.

Everything else in Genthub follows from this inversion: continuous review (because changes
arrive continuously), why-chains (because intent is known up front), and ephemeral
worktrees (because agents never need the whole repo).

### 1.4 What Cloudflare already gives us

Genthub does **not** rebuild Git storage. **Artifacts** is a versioned filesystem that speaks
Git and scales to tens of millions of repositories. It provides:

| Primitive | Artifacts provides |
|---|---|
| Repo lifecycle | `create()`, `fork()`, `import()`, `delete()` — programmatic, from a Worker binding |
| Git protocol | Standard `git clone`/`push`/`fetch`; agents use the git CLI they know |
| Access | Repo-scoped, auto-expiring `read`/`write` tokens minted by our Worker |
| Events | `cf.artifacts.repo.*` (created/imported/forked/deleted/pushed/cloned/fetched) |
| Durability | Synchronous multi-DC replication + async object-store snapshot |
| Jurisdiction | U.S. or EU data residency |

> **The gap we build:** Artifacts isolates work cheaply (repo-per-task); it does not solve
> *how concurrent work coordinates, gets reviewed, gets merged, or preserves why.* That is
> Genthub.

### 1.5 What is being judged

The challenge rubric drives the whole design. Genthub is built so every point is
demonstrable live, not just described.

| Weight | Criterion | Where Genthub answers it |
|---|---|---|
| 50% | Originality & quality of the prototype for agent-oriented collaboration | §4 (Git, inverted), §6 (intent leases), §7.4 (tournament mode) |
| 25% | Effectiveness of multi-agent concurrency, coordination, context preservation, review, conflict handling | §6, §7, §8, §9 — evidenced by a live, watchable console |
| 25% | Ease of use & product experience | §14 — one public URL, magic-link sign-in, the whole loop watchable with no terminal |

---

## 2. Goals & Non-Goals

### 2.1 Goals (full mode)

1. **Scale to 100k+ concurrent agents** on one logical codebase without a merge avalanche.
2. **Prevent conflicts before work** via intent leases; catch the remainder at validation.
3. **Continuous review**: every change reviewed as it lands, layered by cost.
4. **Context preservation**: every change carries a durable why-chain.
5. **Git-compatible**: interoperate with real git clients and existing repos via Artifacts.
6. **Scale to zero**: no idle-cost for dormant agents/repos.
7. **Deterministic, observable, auditable**: every state transition is a recorded event.

### 2.2 Non-goals (explicitly out)

- Being a full GitHub replacement for human OSS (issues, stars, social — not the ask).
- Building our own Git server or object store (that's Artifacts' job).
- A perfect CRDT for every language on day one (semantic merge is staged).
- Enterprise SSO/billing/org management in early phases.

---

## 3. Design Principles (binding)

| # | Principle | Consequence |
|---|---|---|
| G1 | **Coordination before action** | Never let two agents knowingly write the same region; leases precede work |
| G2 | **Optimistic isolation** | Every agent works in its own Artifacts repo; nothing blocks on locks while working |
| G3 | **Predict, then verify** | Leases are *predictions*; diff-vs-head validation is the *fact*. Both layers required |
| G4 | **Event-sourced** | Every state change (intent, lease, push, review, merge) is an append-only event |
| G5 | **Append-only provenance** | Changes and why-chains are immutable; corrections are new events |
| G6 | **One door per write class** | All coordination writes flow through the coordinator DO; all merges through the merge engine |
| G7 | **Idempotent by key** | Every event/review/merge keyed for exactly-once effect |
| G8 | **Single coordinator per scope** | A Durable Object serializes its scope's mutations (atomic grants) |
| G9 | **Fail closed on ambiguity** | Unknown overlap ⇒ deny/queue, never silently allow |
| G10 | **Bounded review cost** | Deterministic → agent → human, escalating only on risk |
| G11 | **Git-compatible edges** | External contract stays git; internal model is ours |
| G12 | **Scale to zero** | No always-on servers; work is event-driven and ephemeral |

---

## 4. The Primitive Model — Git, Inverted

| Git primitive | Assumes | Genthub replacement | Mechanism |
|---|---|---|---|
| **Repository** | One shared truth | **Logical repo** = a graph + per-task Artifacts repos | Artifacts `fork()` + coordinator registry |
| **Branch** | Cheap divergence | **Intent scope** (lease over code regions) | Durable Object atomic grant |
| **Commit** | Snapshot of tree | **Change** = immutable op batch + provenance | Append-only change log |
| **Pull request** | Gate before merge | **Continuous change stream** | Event subscription → review Workflows |
| **Worktree** | Full checkout | **Ephemeral materialized view** (path-scoped) | Stream needed paths from Artifacts |
| **Merge conflict** | Resolve at end | **Prevent at intent**; resolve remainder | Leases + op merge + semantic resolver |
| **Blame** | Who, this line | **Why-chain** (who, why, session, rationale) | Context store keyed to change |
| **Tags/releases** | Human sign-off | **Promotion** gated by review signals + trust | Merge engine + reputation |

**Key insight:** in git, isolation (branch/worktree) is *cheap* and coordination (merge) is
*expensive*. Genthub inverts the cost: **coordination is cheap and up-front; isolation is
ephemeral and nearly free** (Artifacts repo-per-task).

### 4.1 Where permission actually lives: repos, branches, and scopes

Git has three nouns — repository, branch, region — and so does Genthub, but they enforce
*different* things. Conflating them is the most common way to misunderstand the model:

| Layer | Unit | What is enforced | Bounded by |
|---|---|---|---|
| **Physical** | repository | Artifacts `read`/`write` token, repo-wide, TTL only | the **fork**: an agent's token only opens the agent's own fork |
| **Target** | branch / ref | which ref a change reintegrates into; protected refs | merge/review/promotion gate (not the token) |
| **Logical** | region within the repo | the path/symbol/region an agent may claim | `RepoCoordinator` lease + push-time validation |

Two consequences worth stating plainly:

1. **The lease is a reservation on the *merge target*, not on the fork.** Every agent edits
   its own Artifacts fork freely; two agents only collide when their work is reintegrated
   onto the same branch. A leased region is therefore a promise about the *merge*, and the
   coordinator arbitrates the target, not the working copy.
2. **Artifacts tokens are repo-scoped, never branch-scoped.** `createToken(scope, ttl)`
   grants whole-repo `read` or `write`. Branch- or path-level *permission* cannot be a token
   property. It is enforced instead in two honest places: **fork isolation** (a stray write
   can never touch the baseline) and the **server-side gate** (push validation, review,
   promotion). Anything stronger — "only trust-tier ≥ 2 may write `main`" — belongs in the
   coordinator's release policy, not the credential.

`changes.branch` names the *target* ref for a change (default `main`). A fork's own branch
is the agent's scratch workspace, and it is disposable.

---

## 5. Architecture — Seven Layers

```
┌───────────────────────────────────────────────────────────────────────────┐
│ L7  Experience        │ Dashboard · live fleet view · why-chain explorer    │
├───────────────────────────────────────────────────────────────────────────┤
│ L6  Fleet Runtime     │ Agent containers · ephemeral worktrees · scheduler  │
├───────────────────────────────────────────────────────────────────────────┤
│ L5  Context           │ Why-chains · session capture · decision records     │
├───────────────────────────────────────────────────────────────────────────┤
│ L4  Review            │ Push events → review Workflows · layered reviewers  │
├───────────────────────────────────────────────────────────────────────────┤
│ L3  Merge Engine      │ Op merge · semantic resolver · speculative compose │
├───────────────────────────────────────────────────────────────────────────┤
│ L2  Coordination      │ RepoCoordinator DO · intents · leases · registry    │
├───────────────────────────────────────────────────────────────────────────┤
│ L1  Storage / Repos   │ Cloudflare Artifacts (Git-compatible, at scale)     │
└───────────────────────────────────────────────────────────────────────────┘
        Cross-cutting: Queues · Workflows · Vectorize · Analytics Engine · D1
```

### L1 — Storage / repos
Artifacts holds every repo. Genthub mints scoped tokens on demand. No custom storage.

### L2 — Coordination engine (the heart)
`RepoCoordinator` Durable Object owns: intent registration, lease granting, the change
registry, lease expiry, and conflict detection. Single-threaded → atomic grants.
Sharded per logical repo (and further per hot region — see §12).

### L3 — Merge engine
Turns in-flight changes into a new head: commutative op fast-path, semantic resolver for
overlaps, speculative composition to predict future conflicts.

### L4 — Review
Subscribes to `cf.artifacts.repo.pushed`; fans out layered reviewers via Workflows; emits
review signals that gate promotion.

### L5 — Context
Captures intent + rationale + agent session; stores why-chains; indexes them for
semantic recall ("why is this code like this?").

### L6 — Fleet runtime
Agents execute in Containers/Sandbox with ephemeral worktrees over Artifacts.
Scheduler (Queues/Workflows) dispatches tasks; agents never clone the whole repo.

### L7 — Experience
Live dashboard over the fleet: agents, leases, active changes, conflicts prevented,
review queue, merge outcomes, and a why-chain explorer.

---

## 6. The Concurrency Model

### 6.1 The lifecycle of a change

```
  task ──▶ DECLARE INTENT ──▶ GRANT LEASE ──▶ WORK (isolated Artifacts repo)
             │                     │                        │
             │ overlap?            │ denied (holder known)  ▼
             ▼                     ▼                    PUSH (git)
        negotiate / queue     retry / reassign             │
                                                           ▼
                             ◀── VALIDATE diff vs head ── event
                                     │
                        ┌────────────┴────────────┐
                   no conflict                 overlap
                        │                         │
                   REINTEGRATE              SEMANTIC MERGE / resolver agent
                        └────────────┬────────────┘
                                     ▼
                              NEW HEAD + why-chain
                                     │
                              RELEASE LEASE + emit events
```

### 6.2 Intent

An intent declares the **scope** an agent will touch:

```ts
type Intent = {
  changeId: string;
  agentId: string;
  taskId: string;
  scope: Scope;          // paths, symbols, or AST regions
  intent: string;        // human/agent-readable description of the work
  ttlMs: number;         // leases expire so dead agents never wedge a region
};

type Scope = {
  paths?: string[];              // "src/auth/*.ts"
  symbols?: string[];            // "src/auth/session.ts#refreshToken"
  regions?: { file: string; start: number; end: number }[]; // AST ranges
  mode: "exclusive" | "shared";  // shared = read-only observers
};
```

### 6.3 Lease granting (atomic, in the DO)

1. Normalize the scope to a canonical region set.
2. Compare against active leases:
   - **No overlap** → grant immediately (parallel).
   - **Overlap with `exclusive`** → deny, return holder identity + expiry.
   - **Compatible (`shared`/`shared`)** → grant.
3. Persist the lease; set expiry via `alarm()`.
4. Emit `lease.granted` / `lease.denied` events.

The DO's single-threaded execution makes step 2–3 atomic — no two conflicting grants.

**The lease is also the key.** A change's Artifacts write token is minted through
`POST /v1/changes/:id/token`, which refuses unless the change is `leased` *and* the
coordinator still holds a live lease for it. The token TTL is clamped to the lease's
remaining lifetime, so **write access can never outlive coordination** — no lease, no key.

### 6.4 Validation (the second layer)

Leases are *predictions*. The agent may stray, or a lease may have been granted while a
disjoint-looking change touched a shared dependency. At push time:

- The **actual changed paths** come from the pushed commit. `POST /v1/changes/:id/push`
  accepts them from the harness (which reads the real `git diff`), or computes them from
  Artifacts by walking the commit's tree against its first parent.
- Each path is checked against the canonical lease scope (`partitionPathsByScope` in
  `@genthub/core` — the same pure prefix model the coordinator uses to *grant*).
- The change lands as `validated` (every path inside the lease), `conflicted` (the
  offending paths are named in the response), or `pushed` when the scope is symbol-only
  and cannot be path-verified.

**Two levels are non-negotiable:** prediction prevents *most* conflicts cheaply;
validation catches the *rest* correctly. Neither alone is sufficient.

### 6.5 Lease lifetimes & dead agents

- Leases carry a TTL; a DO `alarm()` reclaims expired leases automatically.
- A crashed agent cannot wedge a region.
- Heartbeats extend active leases; stale ones are reclaimed.

---

## 7. Merge & Reintegration

### 7.1 Fast path — commutative ops

Most changes touch disjoint regions and can be applied as an operation batch with no
reconciliation. This is the common case and must be O(1)-ish.

### 7.2 Semantic merge

When ops overlap, Genthub attempts, in order:

1. **Textual 3-way** (git's own merge) for trivially separable overlaps.
2. **Structural/AST merge** — merge at symbol/function granularity where possible.
3. **Resolver agent** — an LLM merge agent given both intents + why-chains + the head;
   it produces a candidate merge plus a rationale (recorded as a why-chain).

### 7.3 Speculative composition

The coordinator continuously (on a schedule) test-composes in-flight changes against
head to detect **future** conflicts before they become real — surfacing "these two
agents will collide in 20 minutes" so the scheduler can reorder.

### 7.4 Tournament mode

For a single task, dispatch **N agents** with competing solutions in forked repos; the
merge engine promotes the winner by deterministic checks → agent review → score. Losing
changes are retained (branchless comparison) but not merged. This is a headline
differentiator: "compare many changes at once, decide which ships."

### 7.5 Promotion

Reintegrated changes land on a **staging ref**. Promotion to `main` is gated by review
signals + trust tier (§8, §10). Promotion is itself an event → why-chain.

---

## 8. Review at Scale

### 8.1 Continuous, not gated

A push emits `cf.artifacts.repo.pushed`. A Queues consumer starts a **review Workflow**;
review streams *alongside* authoring, and its signals accumulate on the change.

### 8.2 Layered reviewers (bounded cost)

| Tier | Reviewer | When |
|---|---|---|
| 0 | **Deterministic** — lint, types, tests, policy | Every change |
| 1 | **Agent reviewer** — semantic/logic review w/ context | Every change (parallel) |
| 2 | **Cross-agent** — a second agent reviews the first | Risky/large diffs |
| 3 | **Human spot-check** | Low trust, high blast radius, or policy hits |

Escalation is risk-driven: blast radius, trust tier, test results, historical conflict rate.

### 8.3 Signals gate promotion

Review produces structured **signals** (`pass|fail|concern`, kind, evidence). Promotion
reads signals; it does not require a human PR approval.

---

## 9. Context Preservation — Why-Chains

The blog asks the exact question Genthub answers: *"how do you keep track of not just what
changed, but why a change was made?"*

Every change carries an immutable **why-chain**:

```ts
type WhyChain = {
  changeId: string;
  intent: string;            // declared up front
  rationale: string;         // agent's reasoning at decision points
  task: TaskRef;             // originating task/goal
  agent: AgentRef;           // who
  session: SessionRef;       // tool calls, context, transcript pointer
  links: Link[];             // related issues, prior changes, decisions
  decisions: Decision[];     // conflict resolutions, trade-offs, and why
};
```

- **Indexed** in Vectorize for semantic recall: "why does session refresh use a lock?"
- **Survives forever** as part of the change's append-only record.
- **Travels with the change** through review and merge, so reviewers and future agents see
  intent, not just a diff.

---

## 10. Agent Identity & Trust

- **Credentials**: each agent gets a scoped Artifacts token + an identity record.
- **History**: changes authored, review outcomes, conflict rate, test pass rate.
- **Reputation → trust tier**: higher trust ⇒ more changes bypass human review and may
  request larger `exclusive` scopes.
- **Blast-radius limits**: low-trust agents are capped in scope size and file classes.
- **Attribution**: every event is signed by agent identity (auditability).

### 10.1 Runners and BYOK

Genthub coordinates and stores; it does not own inference. The intelligence behind an
agent is a **runner** the operator brings, and credentials are split along the same line:

| Deployment | Inference credential | Where the runner executes |
|---|---|---|
| **Public / hosted** | **BYOK only** — the operator's model key (provider, or their AI Gateway / Workers AI token) | the operator: their machine, CI, or their own Worker. The key **never reaches Genthub**. |
| **Self-host** | **Both** — BYOK *or* managed, using the deployment's own bindings (`env.AI`, an AI Gateway key, provider secrets) | the deployment, via a built-in runner |

The only credential Genthub ever mints is a **scoped, short-TTL Artifacts token**, issued
through `POST /v1/changes/:id/token` and valid only while a lease is held (§6.3). The
console therefore exposes an **Agents** surface — identity + trust tier + a *runner
binding* (External/BYOK vs Managed/self-host) — not a model picker. External bindings show
a copy-paste run command; the model choice stays inside the operator's runner, because
that is where their key lives.

**Who coordinates is always Genthub.** BYOK changes *where inference runs*, never *who
arbitrates the repo*. A runner is a client of the coordination API, not a peer coordinator:
it registers, declares an intent, waits for a lease, mints its lease-scoped write token,
runs the model with its own key, pushes to its fork, and asks Genthub to validate. Two
orthogonal trust domains:

| Domain | Authority | Credential | Held by |
|---|---|---|---|
| **Coordination** (the repo) | Genthub `RepoCoordinator` | lease-gated Artifacts token | minted by Genthub |
| **Inference** (the model) | the operator | provider key (BYOK) | the runner only — never Genthub |

A runner cannot bypass coordination by holding a key: it gets no Artifacts write token
until a lease is granted, and its actual diff is re-checked server-side at push.
Coordination is **verified, not delegated** — Genthub never trusts a runner's self-report.
Managed and BYOK runners are indistinguishable at the coordination layer; only inference
location and key custody differ.

**Gap to close:** a first-class **agent** credential. Today actors are human sessions or
the break-glass admin token. BYOK becomes real when registering an agent issues a scoped
*agent token* that the runner uses to declare, mint, and push.

### 10.2 The LLM key — what BYOK actually means

BYOK refers to the **model-provider key** (OpenAI/Anthropic/Google, a Workers AI token, or
an operator-owned AI Gateway token). It authorizes *inference*, and nothing else.

- **Where it lives:** in the runner's own environment — an env var or Worker secret on the
  operator's machine or their own Worker. It is never sent to, stored by, or proxied
  through Genthub.
- **Who coordinates it:** the **runner**, not Genthub. The runner owns provider, model, and
  routing (which model plans, implements, or reviews), plus retries and budget. Genthub
  coordinates *work* (repo scope); the runner coordinates *inference*. They meet at exactly
  one place: the lease.
- **What Genthub records:** only *metadata* for the why-chain — provider name, model id,
  gateway, token spend. Never the key, never prompts it did not mint.
- **Centralizing (optional):** an operator who wants one key, one budget, and one
  observability point puts **their own** AI Gateway in front and hands runners a gateway
  token. The gateway is still theirs; Genthub remains keyless.
- **Self-host managed:** inference can instead use the deployment's own bindings —
  `env.AI` (Workers AI) or a deployment-held provider/AI-Gateway secret. Public stays
  BYOK-only.

Consequence for the UI: on the public deployment the Agents form has **no key field** — it
shows the runner command and stores `provider`/`model` as metadata. A key input appears only
in a self-host deployment that opts into managed inference.

---

## 11. Data Model

```
Task        (id, goal, baselineCommit, createdBy, status)
Change      (id, taskId, agentId, intentId, repoId, branch, ops[], status, createdAt)
Intent      (id, changeId, scope{paths,symbols,regions,mode}, text, ttlMs)
Lease       (id, intentId, scope, grantedAt, expiresAt, holderAgentId, mode)
Conflict    (id, changeA, changeB, region, detectedAt, kind, resolution, resolver)
Review      (id, changeId, tier, verdict, signals[], reviewerId, createdAt)
Merge       (id, changeIds[], headBefore, headAfter, strategy, resolverId, whyChainId)
WhyChain    (id, changeId, intent, rationale, taskRef, agentRef, sessionRef, links[], decisions[])
Agent       (id, credentialRef, history[], reputation, trustTier)
Event       (id, type, subjectId, payload, ts)   // append-only; the source of truth
Promotion   (id, changeId, fromRef, toRef, gateSignals[], ts)
```

**Storage split:**
- **Artifacts** — code, git history, tokens.
- **Coordinator DO storage (SQLite-backed)** — leases, registry, per-scope state.
- **D1** — global indexes: tasks, changes, agents, reviews, why-chains (queryable).
- **R2** — why-chain session captures (large transcripts), event archives.
- **Vectorize** — semantic index over why-chains and code regions.
- **Analytics Engine** — metrics/observability.

**Event-sourced core:** all of the above are projections of the `Event` log (G4).

---

## 12. Scale & Sharding

| Concern | Approach |
|---|---|
| Coordinator hotspots | Shard `RepoCoordinator` by logical repo; further shard by top-level path/region for hot repos |
| Global registry | D1 (read-heavy), cached at edge; event log appended via Queues |
| Repo explosion | Artifacts supports tens of millions of repos — one per task/agent |
| Event storm | Queues absorb + batch; Workflow fan-out with concurrency caps |
| Review backlog | Deterministic + agent review first; humans only on risk (bounded cost, G10) |
| Merge throughput | Commutative fast-path; resolvers only for real overlaps |
| Cold start / clone cost | Ephemeral worktrees stream only needed paths; never full clones |
| Cost | Scale-to-zero between tasks; Artifacts/Workers priced per op |
| Fairness | Per-agent/per-tenant rate limits; lease queue ordering by priority |
| Backpressure | Lease denial + queue is natural backpressure — coordination throttles work |

**Target**: 100k concurrent agents ⇒ thousands of active leases per hot repo ⇒ coordinator
sharding keeps each DO's mutation rate below its single-thread throughput budget; the DO
SQLite write path is the audit + atomicity anchor, events fan out via Queues.

---

## 13. Security, Tenancy & Jurisdiction

- **Repo-scoped tokens** minted per agent, short-lived, `read` or `write` — never a shared secret.
- **Least privilege**: scope-limited; agent identity cannot exceed its trust tier.
- **Tenancy**: namespaces isolate tenants; D1 rows carry `tenantId`; DO keys are namespaced.
- **Jurisdiction**: choose U.S. or EU Artifacts residency per tenant.
- **Audit**: append-only event log; every action attributable to an agent identity.
- **Review integrity**: review agents are themselves credentialed and logged.

---

## 14. Product Experience & Observability

Ease of use is 25% of the challenge score, so the experience is a first-class deliverable,
not a wrapper. A judge should be able to open one public URL, sign in with a magic link,
and watch a fleet of agents contend for scopes, declare changes, and get reviewed — with no
terminal and no setup. The same console doubles as the operator's control surface.

Live, first-class:

- **Fleet view** — active agents, their leases, current changes, status.
- **Coordination view** — leases granted/denied, conflicts *prevented* (the headline number).
- **Change stream** — live as changes are declared, pushed, reviewed, merged.
- **Conflict view** — detected overlaps, resolutions, resolver rationale.
- **Why-chain explorer** — pick any line/change, see its full why-chain.
- **Metrics (Analytics Engine)** — throughput, conflict rate, review latency, merge success,
  lease contention, per-agent stats.

---

## 15. API Surface

### Worker HTTP API (control plane)

Shipped (live in the worker today):
```
POST   /v1/tasks                          create a task
GET    /v1/tasks/:id                       task + its declared changes
POST   /v1/changes                         declare intent → atomic lease request
GET    /v1/changes                         list changes (filter by repo/status)
GET    /v1/changes/:id                      change status + canonical scope
POST   /v1/changes/:id/push                validate the diff vs the lease → validated | conflicted
POST   /v1/changes/:id/token               mint the scoped write token (leased changes only)
POST   /v1/changes/:id/release             hand the lease back
POST   /v1/changes/check-overlap           pure scope-overlap predicate
GET    /v1/repos /  POST                    list / create Artifacts repos
POST   /v1/repos/:name/fork                 per-agent working copy
POST   /v1/repos/:name/tokens               scoped, expiring token
GET    /v1/agents /  POST                   fleet identity registry
GET    /v1/leases /events                   live lease feed (WS/SSE)
```

Planned (the review + merge layer):
```
POST   /v1/changes/:id/review              submit a review signal
POST   /v1/changes/:id/promote             request promotion
GET    /v1/repos/:id/conflicts             detected/queued conflicts
GET    /v1/why/:changeId                   fetch why-chain
```

### Artifacts binding (storage plane)
```
env.ARTIFACTS.create(name)               per-task repo
env.ARTIFACTS.fork(repo, ...)            per-agent working copy
env.ARTIFACTS.token(repo, "read"|"write")  scoped, expiring
```

### Events (internal, via Queues/Workflows)
```
cf.artifacts.repo.pushed      → review Workflow
lease.granted / lease.denied  → dashboard + scheduler
change.validated              → merge engine
merge.completed               → promotion gate + why-chain
```

---

## 16. Failure Modes & Recovery

| Failure | Response |
|---|---|
| Agent dies mid-work | Lease TTL + DO alarm reclaims scope; change marked abandoned |
| Agent strays outside scope | Diff-vs-head validation catches at push; routed to conflict queue |
| Coordinator DO evicted | SQLite-backed state is durable; rehydrates on next request |
| Push event lost | Reconciliation sweep polls repo refs vs registry (idempotent, G7) |
| Semantic merge fails | Fail closed (G9) → human/resolver escalation; head unchanged |
| Review agent unavailable | Tier 0 deterministic still gates; change waits at staging |
| Conflicting scope legitimately needed | Negotiation path: agents coordinate via coordinator, or serialize by priority |
| Artifacts unavailable | Changes queue in-flight; leases hold; no data loss (Artifacts is durable) |

---

## 17. Open Questions

1. **Scope granularity** — path-level (easy) vs symbol/AST-level (powerful, language-specific).
   Start path-level; add AST per language.
2. **Resolver quality bar** — gate rate of automatic semantic merges by trust/tests.
3. **Lease queue fairness** — priority vs FIFO for contended regions.
4. **Why-chain capture depth** — full transcripts are large; store pointers + summaries in D1, blobs in R2.
5. **Cross-repo changes** — multi-repo tasks coordinate via a parent Workflow + a meta-scope.
6. **Human-in-the-loop surface** — minimal dashboard review vs full PR-style UI.

---

## 18. Phase-P Extensions — Post-Challenge Build

The competition entry is closed (region-ineligible). These extensions take the live
platform from "coordination proven" to "product people use". Ordered by dependency;
each is spec'd here, tracked in `ROADMAP.md` (Phase P) and `POST_LAUNCH.md`.

### 18.1 Context memory — shared mind, DO-resident

Managed runs receive only `goal`, `intent`, `paths`, model config — sibling lanes are
invisible, so parallel batches can diverge. Fix: every batch has a **coordinator's
context** — the origin of the idea plus everything learned since — that its lane agents
pull from at dispatch time.

- **Living context lives in DO memory, not D1.** It compounds, mutates, and re-scopes
  (plan v1 → v3, decisions, failure lessons); storing it relationally would turn D1 into
  a plan-churn dump. Each coordinator's Durable Object owns it as SQLite (`this.sql`):
  context rows are upserted, superseded, and compacted by the coordinator as the work
  evolves. DO state is durable across hibernation/eviction — nothing is lost when nobody
  is connected. The Thinker's own thread (your cothink conversation) is its DO memory,
  same mechanism.
- **D1 keeps only facts + one audit pointer.** Tasks, changes, leases, runs, reviews,
  usage — the immutable ledger — plus `runs.contextVersion` (which context snapshot a
  run saw), so "why did this agent do X" stays answerable forever.
- **Delivery — one snapshot, two paths**: at dispatch, the coordinator's current context
  is snapshotted and injected into `buildRunnerRequest` (`context` + `siblings[]`:
  goal, scope, status of the other lanes); MCP-connected agents read the same snapshot
  via `genthub_show_context`. Same context for everyone — that's the anti-divergence
  property.
- Prompt contract for sandboxes: where the idea comes from, what we've learned so far,
  your lane, what siblings are doing — never do their work.

### 18.2 The Thinker — platform supervisor on the Agents SDK

The Thinker is **not the coordinator**. It is the supervisor that drives the whole
platform and *assigns* coordinators; the existing `RepoCoordinator` DO stays the
mechanical lease gate underneath (atomic grant/deny, TTL, events — no AI in it).

```
Thinker (supervisor DO agent, platform-wide, your chat partner)
 ├─ assigns a Coordinator per repo/batch (lead agent — sub-agent DO w/ own memory,
 │    or minted MCP identity; decomposes its slice, dispatches lanes, replans)
 ├─ mints reviewers / workers, routes cross-batch reviews, notifies you
 └─ RepoCoordinator DO (existing) — lease arbitration per repo, deterministic
```

Replaces the pasted `THINKER.md` prompt with a native agent; the behavior contract is
unchanged and now lives in code.

- **Runtime**: new worker `apps/thinker`, `class GenthubThinker extends Think`
  (`@cloudflare/think`, `experimental` compat flag, DO binding + SQLite migration).
  `getSystemPrompt()` = THINKER.md-as-code; `getTools()` = the `genthub_*` surface via its
  own MCP client (planner token); `getModel()` = BYOK `modelForRun()` settings.
- **Coordinators**: `this.subAgent(CoordinatorAgent, "batch-<id>")` — each is its own
  DO with its own memory (thread + context tables); a batch's lanes are dispatched and
  watched by their coordinator. The Thinker assigns, compares across batches, and
  reassigns; coordinators never talk to each other (ledger + context snapshots only).
- **Supervisor role**: `agents.role = 'supervisor'` + server-checked capabilities
  (`requireCapability` in the actor middleware): mint agents (tier ceiling = own tier),
  assign, dispatch, route/promote reviews, `genthub_notify` (in-app + email via
  MailChannels + Web Push). It may mint coordinators/leads/reviewers below its own
  tier — **never an admin, never itself as reviewer** (no self-approve; reviewer
  identities are operator-minted for unattended review).
- **Review + replan as chat turns**: watch loop (`scheduleEvery`) reads the ledger; on
  `review.recorded` it routes the second-party review, on `run.failed` the coordinator
  reads activity/stderr and either re-dispatches or re-scopes (context upsert); if the
  idea itself changed, the Thinker rewrites the context and hands v-next to the
  coordinator. Every turn re-injects fresh ledger state (`beforeTurn`) — plans decay.
- **Unattended**: a DO survives your disconnect; server-driven messages append the whole
  night's coordination to the thread (`saveMessages`). Merges never wait on a human for
  validated tier-0 changes.
- **UI — cothink panel**: mounted once in the AppShell; main content pushes left, chat
  column persists across routes; context + lane cards render inline from `setState`;
  streamed `run.*`/`review.*` events appear as Thinker messages. Workspace view in main:
  repo tree/file/diff live-updating on `pushed`/`merged` events (invalidate
  `repoTree/repoBlob/repoLog` on the event bus) — online-IDE read view; execution stays
  in the sandbox.

### 18.3 Git clone proxy — cloneable URLs for humans and CD

Artifacts remotes require the header-token dance. Add a git smart-HTTP proxy in the API
worker: `GET /git/{repo}.git/info/refs` + `POST …/git-upload-pack|git-receive-pack`,
streamed end-to-end.

- Public repos: anonymous fetch — `git clone https://genthub.miiglu.com/git/{repo}.git`.
- Private/push: Basic auth, password = agent/user token, mapped internally to the
  Artifacts credential (token never in the URL beyond the user's own percent-encoding).
- Repo creation responses (API, MCP, ClonePanel) return the friendly URL; prerequisite
  for §18.4 (every CD provider clones over plain HTTPS).

### 18.4 CD layer — merged means deployed

Genthub ends at "merged to main"; the deploy seam starts there. Reuse the onflyt
platform (this workspace's original product) as the first runtime.

- **Trigger**: the existing `cf.artifacts.repo.pushed` / promote event → if the repo has
  a deploy target, create a `deployments` row and run a durable **DeployWorkflow**
  (retry + activity-event logs, same pattern as RunWorkflow).
- **Tables**: `deploy_targets` (`repo, provider, config, secretRef, autoDeploy`),
  `deployments` (`status, url, logs`); **Deployments tab** on the repo page streams
  status live.
- **Providers in order**: `onflyt` (own API, dogfood + credits monetization),
  `cloudflare` (Workers API — one-click "agent-built app to Workers"), then
  `vercel`/`fly` as BYO-account (user pastes their own token, per-repo, encrypted —
  the platform orchestrates, never resells their infra).
- **Secrets**: per-repo, encrypted at rest; heavy users bring accounts, free tier runs
  on the shared pool under the §18.5 quota gate.

### 18.5 Usage gate & billing

No rate limiting exists today; any signed-in user can dispatch unbounded containers +
AI. Two layers, quotas first:

- **WAF rate-limit rules** (zero code): `/v1/*` mutations and `/mcp` per IP.
- **Server quotas**: per-actor daily limits — free tier 10 dispatches / 50 AI calls /
  5 repos — enforced where `resolveActor` runs; usage metered in a D1 table; `429
  quota_exceeded`. Limits read from one place so billing plugs in without rework.
- **Billing later**: plans + Stripe checkout → webhook → `entitlements`; quota middleware
  reads plan limits. UI: usage panel on Settings + upsell copy on 429.

### 18.6 Agent liveness — busy/idle

Activity is history; there is no "can I reuse this agent now" signal. Busy is
**derived, never stored**: active change (leased) OR queued/running run OR
`in_progress` assigned task — plus `agents.lastSeenAt` stamped on authenticated
requests for liveness. Fleet page status column (Busy chip → jumps to the run/change,
Idle, "seen 3m ago"); assign/dispatch dialogs mark busy agents. `genthub_list_agents`
returns the same fields.

---

*Genthub is the Git platform for the agentic era: the layer above Artifacts where concurrent
agent work is coordinated, reviewed, merged, and remembered. See `ROADMAP.md` for the build
order and `POST_LAUNCH.md` for the launch checklist.*
