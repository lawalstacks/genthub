import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { GenthubApiError, type ApiClient } from "./client";

/**
 * The genthub coordination surface, expressed as MCP tools.
 *
 * Grouped as an agent actually works:
 *   discover → claim a task → declare intent (scoped lease) → work (activity)
 *   → mint the lease token → push (verified) → promote.
 *
 * Read tools are public; write tools require the caller's token and fail with a
 * structured `lease_denied` (including the current holders) when another agent
 * holds overlapping scope, which is the whole point.
 */

type ToolResult = { content: Array<{ type: "text"; text: string }>; isError?: boolean };

function json(value: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

async function guard(fn: () => Promise<unknown>): Promise<ToolResult> {
  try {
    return json(await fn());
  } catch (e) {
    if (e instanceof GenthubApiError) {
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              { error: e.message, code: e.code, status: e.status, details: e.body },
              null,
              2,
            ),
          },
        ],
        isError: true,
      };
    }
    return {
      content: [{ type: "text", text: `Unexpected error: ${e instanceof Error ? e.message : String(e)}` }],
      isError: true,
    };
  }
}

function requireToken(api: ApiClient): ToolResult | null {
  if (api.hasToken) return null;
  return {
    content: [
      {
        type: "text",
        text: "This tool needs a genthub token. Send it as `Authorization: Bearer <token>` (or `?token=`). Use either an admin token or an agent token (`agt_…`).",
      },
    ],
    isError: true,
  };
}

const id = (s: string) => encodeURIComponent(s);
const qs = (params: Record<string, string | number | undefined>) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : "";
};

export function registerTools(server: McpServer, api: ApiClient): void {
  // ── Discover ──────────────────────────────────────────────────────────────
  server.registerTool(
    "genthub_health",
    {
      description: "Check that the genthub API is reachable.",
      inputSchema: {},
    },
    () => guard(() => api.request("GET", "/v1/health")),
  );

  server.registerTool(
    "genthub_list_repos",
    { description: "List repositories in the shared workspace.", inputSchema: {} },
    () => guard(() => api.request("GET", "/v1/repos")),
  );

  server.registerTool(
    "genthub_create_repo",
    {
      description: "Create (or return an existing) repository.",
      inputSchema: { name: z.string(), description: z.string().optional() },
    },
    ({ name, description }) => {
      const miss = requireToken(api);
      if (miss) return miss;
      return guard(() => api.request("POST", "/v1/repos", { name, description }));
    },
  );

  server.registerTool(
    "genthub_list_agents",
    {
      description:
        "List registered agents: identity, trust tier, lane, and live busyness (activeLeases, activeRuns) so you can see who is free before handing out work.",
      inputSchema: { limit: z.number().optional() },
    },
    ({ limit }) => guard(() => api.request("GET", `/v1/agents${qs({ limit })}`)),
  );

  server.registerTool(
    "genthub_register_agent",
    {
      description:
        "Register an agent identity. The first registration returns a one-time token; re-registering does not rotate it (use genthub_agent_token to rotate). allowedScopes fences the agent with path prefixes — bare (any repo) or \"repo:prefix\" for one repo only; omit for the whole repo. trustTier is capped to your own tier, so you can never mint an agent above yourself.",
      inputSchema: {
        id: z.string().optional(),
        name: z.string(),
        trustTier: z.number().min(0).max(3).optional(),
        allowedScopes: z
          .array(z.string())
          .optional()
          .describe(
            "Repo-relative path prefixes (no leading slash, no globs) this agent may declare work in; prefix with \"repo:\" to fence it to one repo (e.g. \"demo-repo:docs\"); omit for the whole repo. A declare outside this lane is refused with scope_not_permitted.",
          ),
      },
    },
    ({ id: agentId, name, trustTier, allowedScopes }) => {
      const miss = requireToken(api);
      if (miss) return miss;
      return guard(() =>
        api.request("POST", "/v1/agents", {
          ...(agentId ? { id: agentId } : {}),
          name,
          trustTier,
          allowedScopes,
        }),
      );
    },
  );

  server.registerTool(
    "genthub_agent_token",
    {
      description:
        "Mint (rotate) an agent's token (`agt_…`). Returns the secret once; store it as the agent's credential.",
      inputSchema: { agentId: z.string() },
    },
    ({ agentId }) => {
      const miss = requireToken(api);
      if (miss) return miss;
      return guard(() => api.request("POST", `/v1/agents/${id(agentId)}/token`));
    },
  );

  // ── Tasks ─────────────────────────────────────────────────────────────────
  server.registerTool(
    "genthub_list_tasks",
    { description: "List tasks.", inputSchema: {} },
    () => guard(() => api.request("GET", "/v1/tasks")),
  );

  server.registerTool(
    "genthub_create_task",
    {
      description: "Create a task (a unit of intended work) that agents can claim.",
      inputSchema: { goal: z.string(), baselineRepo: z.string().optional() },
    },
    ({ goal, baselineRepo }) => {
      const miss = requireToken(api);
      if (miss) return miss;
      return guard(() => api.request("POST", "/v1/tasks", { goal, baselineRepo }));
    },
  );

  server.registerTool(
    "genthub_assign_task",
    {
      description: "Assign a task to an agent.",
      inputSchema: { taskId: z.string(), agentId: z.string() },
    },
    ({ taskId, agentId }) => {
      const miss = requireToken(api);
      if (miss) return miss;
      return guard(() => api.request("POST", `/v1/tasks/${id(taskId)}/assign`, { agentId }));
    },
  );

  server.registerTool(
    "genthub_set_task_status",
    {
      description:
        "Move a task through its lifecycle. Allowed: pending→in_progress|blocked|cancelled; in_progress→done|blocked|failed|cancelled; blocked→in_progress|done|failed|cancelled; failed→in_progress|cancelled.",
      inputSchema: {
        taskId: z.string(),
        status: z.enum(["pending", "in_progress", "blocked", "done", "failed", "cancelled"]),
      },
    },
    ({ taskId, status }) => {
      const miss = requireToken(api);
      if (miss) return miss;
      return guard(() => api.request("POST", `/v1/tasks/${id(taskId)}/status`, { status }));
    },
  );

  // ── Managed runs (conductor mode: steer sandboxes instead of coding) ─────
  server.registerTool(
    "genthub_dispatch_task",
    {
      description:
        "Dispatch a task to the managed runner: a sandbox spins up and executes the whole loop on its own (declare → lease → edit → push → review → promote). Omit paths for the whole-repo claim '/'; pass narrow, disjoint prefixes so multiple runs can run in parallel. Returns the created run — poll genthub_get_run for status.",
      inputSchema: {
        taskId: z.string(),
        paths: z
          .array(z.string())
          .optional()
          .describe(
            "Repo-relative path prefixes, no leading slash, no globs (e.g. \"src/api\", \"docs\"). Wildcards like \"*\" are rejected by the server — pass [\"/\"] or omit for the whole repo. Disjoint prefixes run in parallel; overlapping ones queue behind each other.",
          ),
        intent: z.string().optional(),
        repo: z.string().optional(),
        agentId: z.string().optional(),
      },
    },
    ({ taskId, paths, intent, repo, agentId }) => {
      const miss = requireToken(api);
      if (miss) return miss;
      return guard(() =>
        api.request("POST", `/v1/tasks/${id(taskId)}/dispatch`, {
          paths: paths?.length ? paths : ["/"],
          intent,
          repo,
          agentId,
        }),
      );
    },
  );

  server.registerTool(
    "genthub_list_runs",
    {
      description:
        "List managed runs, optionally by task. Use this to watch everything you dispatched.",
      inputSchema: { taskId: z.string().optional(), limit: z.number().optional() },
    },
    ({ taskId, limit }) => guard(() => api.request("GET", `/v1/runs${qs({ taskId, limit })}`)),
  );

  server.registerTool(
    "genthub_get_run",
    {
      description:
        "One managed run in detail: status, error, result (changeId, merge), fork. Poll after dispatch; on failure, read the error and re-dispatch with a corrected intent (feedback loop).",
      inputSchema: { runId: z.string() },
    },
    ({ runId }) => guard(() => api.request("GET", `/v1/runs/${id(runId)}`)),
  );

  // ── Changes (the coordination loop) ───────────────────────────────────────
  server.registerTool(
    "genthub_list_changes",
    {
      description: "List changes, optionally filtered by repo and/or status.",
      inputSchema: { repo: z.string().optional(), status: z.string().optional(), limit: z.number().optional() },
    },
    ({ repo, status, limit }) =>
      guard(() => api.request("GET", `/v1/changes${qs({ repo, status, limit })}`)),
  );

  server.registerTool(
    "genthub_show_change",
    {
      description: "Show one change: status, scope, lease holder, review signals.",
      inputSchema: { changeId: z.string() },
    },
    ({ changeId }) => guard(() => api.request("GET", `/v1/changes/${id(changeId)}`)),
  );

  server.registerTool(
    "genthub_declare_change",
    {
      description:
        "Declare an intent and attempt an ATOMIC scoped lease. The lease is DENIED when another agent holds overlapping scope (the current holders are returned), or when a path falls outside this agent's lane (registered allowedScopes): scope_not_permitted, naming the offending paths. Do not retry blindly; narrow your scope or wait.",
      inputSchema: {
        taskId: z.string(),
        agentId: z.string(),
        repoName: z.string(),
        intent: z.string(),
        scopePaths: z
          .array(z.string())
          .min(1)
          .describe(
            "Repo-relative path prefixes, no leading slash and no globs (e.g. \"src/api/videos.ts\", \"docs\", \"src/api\"). A directory prefix covers everything inside it; \"*\" is a literal character, not a wildcard. \"/\" claims the whole repo. The claim must sit inside the agent's lane.",
          ),
        scopeSymbols: z
          .array(z.string())
          .optional()
          .describe("Optional finer claims: \"path/to/file.ts#symbolName\"."),
        mode: z.enum(["exclusive", "shared"]).optional(),
        branch: z.string().optional(),
        ttlMs: z.number().optional(),
      },
    },
    ({ taskId, agentId, repoName, intent, scopePaths, scopeSymbols, mode, branch, ttlMs }) => {
      const miss = requireToken(api);
      if (miss) return miss;
      return guard(() =>
        api.request("POST", "/v1/changes", {
          taskId,
          agentId,
          repoName,
          intent,
          branch,
          ttlMs,
          scope: {
            paths: scopePaths,
            ...(scopeSymbols ? { symbols: scopeSymbols } : {}),
            mode: mode ?? "exclusive",
          },
        }),
      );
    },
  );

  server.registerTool(
    "genthub_change_token",
    {
      description:
        "Mint the short-TTL, lease-scoped write token for a change. Only valid while your lease is held; use it as the git credential for your push.",
      inputSchema: { changeId: z.string() },
    },
    ({ changeId }) => {
      const miss = requireToken(api);
      if (miss) return miss;
      return guard(() => api.request("POST", `/v1/changes/${id(changeId)}/token`));
    },
  );

  server.registerTool(
    "genthub_record_activity",
    {
      description:
        "Report a coarse work step (planning, editing, tests, commit, note, blocked, …). Visible live on the console.",
      inputSchema: {
        changeId: z.string(),
        type: z.string(),
        message: z.string().optional(),
        detail: z.unknown().optional(),
      },
    },
    ({ changeId, type, message, detail }) => {
      const miss = requireToken(api);
      if (miss) return miss;
      return guard(() =>
        api.request("POST", `/v1/changes/${id(changeId)}/activity`, { type, message, detail }),
      );
    },
  );

  server.registerTool(
    "genthub_push_change",
    {
      description:
        "Report the resulting commit for a declared change. The server verifies the touched paths against your declared scope.",
      inputSchema: {
        changeId: z.string(),
        headCommit: z.string(),
        changedPaths: z.array(z.string()).optional(),
      },
    },
    ({ changeId, headCommit, changedPaths }) => {
      const miss = requireToken(api);
      if (miss) return miss;
      return guard(() =>
        api.request("POST", `/v1/changes/${id(changeId)}/push`, { headCommit, changedPaths }),
      );
    },
  );

  server.registerTool(
    "genthub_authorize_merge",
    {
      description:
        "Ask the server BEFORE merging: evaluates your trust tier and review state for a change. Only merge to the target ref on success — a refusal (insufficient_trust | needs_approval | …) means do not merge. Record the landed merge afterwards with genthub_promote_change.",
      inputSchema: { changeId: z.string() },
    },
    ({ changeId }) => {
      const miss = requireToken(api);
      if (miss) return miss;
      return guard(() => api.request("POST", `/v1/changes/${id(changeId)}/authorize-merge`));
    },
  );

  server.registerTool(
    "genthub_promote_change",
    {
      description:
        "Record a merge that already landed on a ref (default main): the caller does the actual git merge (fetch the change branch, merge into the ref, push with the lease token), then calls this so the ledger reflects it. Only a change that passed review may be recorded.",
      inputSchema: { changeId: z.string(), mergeCommit: z.string(), ref: z.string().optional() },
    },
    ({ changeId, mergeCommit, ref }) => {
      const miss = requireToken(api);
      if (miss) return miss;
      return guard(() =>
        api.request("POST", `/v1/changes/${id(changeId)}/promote`, { mergeCommit, ref }),
      );
    },
  );

  server.registerTool(
    "genthub_release_change",
    {
      description: "Give your lease back early, freeing the scope for other agents.",
      inputSchema: { changeId: z.string() },
    },
    ({ changeId }) => {
      const miss = requireToken(api);
      if (miss) return miss;
      return guard(() => api.request("POST", `/v1/changes/${id(changeId)}/release`));
    },
  );

  // ── Review (Phase 3 — second-party approval) ─────────────────────────────
  server.registerTool(
    "genthub_request_review",
    {
      description:
        "Request a second-party review of your change. A tier-1 change needs an approval from a DIFFERENT identity before it can be promoted; self-review is rejected server-side.",
      inputSchema: {
        changeId: z.string(),
        requestedFrom: z
          .string()
          .optional()
          .describe("Reviewer identity to assign; omit to open the request to any reviewer"),
      },
    },
    ({ changeId, requestedFrom }) => {
      const miss = requireToken(api);
      if (miss) return miss;
      return guard(() =>
        api.request("POST", `/v1/reviews/${id(changeId)}/request`, { requestedFrom }),
      );
    },
  );

  server.registerTool(
    "genthub_respond_review",
    {
      description:
        "Approve or reject a pending review request. The change's author can never respond to their own change (self_review → 403); a rejection blocks promote.",
      inputSchema: {
        requestId: z.string(),
        verdict: z.enum(["approved", "rejected"]),
        reason: z.string().optional(),
      },
    },
    ({ requestId, verdict, reason }) => {
      const miss = requireToken(api);
      if (miss) return miss;
      return guard(() =>
        api.request("POST", `/v1/reviews/${id(requestId)}/respond`, { verdict, reason }),
      );
    },
  );

  server.registerTool(
    "genthub_list_reviews",
    {
      description: "List a change's second-party review requests and their verdicts.",
      inputSchema: { changeId: z.string() },
    },
    ({ changeId }) => guard(() => api.request("GET", `/v1/reviews/change/${id(changeId)}`)),
  );

  // ── Observe ───────────────────────────────────────────────────────────────
  server.registerTool(
    "genthub_list_leases",
    {
      description: "Active scoped leases for a repo (who holds what right now).",
      inputSchema: { repo: z.string() },
    },
    ({ repo }) => guard(() => api.request("GET", `/v1/leases${qs({ repo })}`)),
  );

  server.registerTool(
    "genthub_show_context",
    {
      description:
        "Read the coordinator's context snapshot for a repo: living-context rows (origin/plan/lessons), the rendered block runs see at dispatch, ledger siblings (the other lanes: goal/scope/status), and the content-addressed version id. Same context for everyone — the anti-divergence read (SPEC §18.1).",
      inputSchema: { repo: z.string() },
    },
    ({ repo }) => guard(() => api.request("GET", `/v1/repos/${id(repo)}/context`)),
  );

  server.registerTool(
    "genthub_notify",
    {
      description:
        "Post a supervisor verdict/note/warning into a repo's ledger (the platform supervisor's voice). Lands as supervisor.* activity: the operator's Cothink panel and genthub_list_activity show it instantly. Requires the supervisor (LEDGER_TOKEN) or admin credential — agents record their own milestones with genthub_record_activity.",
      inputSchema: {
        repo: z.string(),
        kind: z.enum(["note", "verdict", "warning"]).optional(),
        message: z.string(),
        taskId: z.string().optional(),
        runId: z.string().optional(),
        changeId: z.string().optional(),
        agentId: z.string().optional(),
      },
    },
    (args) => guard(() => api.request("POST", "/v1/notify", args)),
  );

  server.registerTool(
    "genthub_list_events",
    {
      description: "The coordinator's decision log for a repo (lease.granted / lease.denied / …).",
      inputSchema: { repo: z.string(), limit: z.number().optional() },
    },
    ({ repo, limit }) => guard(() => api.request("GET", `/v1/leases/events${qs({ repo, limit })}`)),
  );

  server.registerTool(
    "genthub_list_activity",
    {
      description: "Recent agent work activity for a repo or a single change (the high-frequency layer).",
      inputSchema: { repo: z.string().optional(), change: z.string().optional(), limit: z.number().optional() },
    },
    ({ repo, change, limit }) => guard(() => api.request("GET", `/v1/activity${qs({ repo, change, limit })}`)),
  );

  server.registerTool(
    "genthub_ask",
    {
      description:
        "Ask a question the agent cannot answer alone and block the lane until the operator answers. Posts the question to the repo's feed and parks the task `blocked`. The operator's answer wakes the supervisor to resume.",
      inputSchema: {
        repo: z.string(),
        question: z.string().min(1).max(2000),
        options: z.array(z.string().min(1).max(200)).optional().describe("Suggested answers the operator can pick from"),
        taskId: z.string().optional(),
        changeId: z.string().optional(),
        runId: z.string().optional(),
        agentId: z.string().optional(),
      },
    },
    (args) => guard(() => api.request("POST", "/v1/questions", args)),
  );

  server.registerTool(
    "genthub_answer_question",
    {
      description:
        "Answer an open question and unblock the lane. Posts the answer to the repo's feed and wakes the supervisor to resume the lane. Requires the supervisor (LEDGER_TOKEN) or admin credential.",
      inputSchema: {
        questionId: z.string(),
        answer: z.string().min(1).max(2000),
      },
    },
    (args) => guard(() => api.request("POST", `/v1/questions/${args.questionId}/answer`, { answer: args.answer })),
  );
}
