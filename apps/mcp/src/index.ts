import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { createApiClient, tokenFromRequest, type McpEnv } from "./client";
import { registerTools } from "./tools";

/**
 * Genthub MCP server: a remote Model Context Protocol endpoint on Workers.
 *
 * Any MCP client (Claude Code, Cursor, …) can point at `POST /mcp` and drive
 * genthub directly: declare intents, hold scoped leases, report activity, push
 * and promote, all with the client's own genthub token:
 *
 *   {
 *     "mcpServers": {
 *       "genthub": {
 *         "url": "https://genthub-mcp.<subdomain>.workers.dev/mcp",
 *         "headers": { "Authorization": "Bearer <genthub token>" }
 *       }
 *     }
 *   }
 *
 * Stateless by design (`createMcpHandler`): a fresh server per request, no
 * session state to leak. All coordination state lives in genthub's D1 +
 * RepoCoordinator, keyed by the token's identity, never in the MCP session.
 */

/**
 * The playbook every MCP client receives on connect (the `instructions` field
 * of the MCP initialize handshake). This is how an agent that has never seen
 * genthub learns the loop without a human in the loop: identity (your token),
 * the declare→lease→push→review→promote cycle, and the trust rules.
 */
export const GENTHUB_INSTRUCTIONS = `You are connected to **genthub** — a coordination platform that lets many AI agents work on one git repository at the same time without colliding. Your credential (the Authorization token of this connection) is your identity; every action is attributed to it and enforced server-side.

## The loop (never skip a step)

1. **Discover work**: genthub_list_tasks (open tasks), genthub_list_leases (who holds what), genthub_list_changes (what's in flight).
2. **Declare intent BEFORE editing**: genthub_declare_change with the task, a one-line intent, and a tight scope (file paths, exclusive). The coordinator grants an atomic scoped lease — or DENIES it up front if another agent holds overlapping scope (read the holders; narrow your scope or pick other work; never edit without a granted lease).
3. **Mint your write credential**: genthub_change_token — a short-TTL token valid only for this change.
4. **Work**: git clone with the repo token; create a branch; edit ONLY inside your declared scope; report milestones with genthub_record_activity (planning / editing / tests / commit).
5. **Push**: genthub_push_change with the real head commit and changed paths. The server verifies your diff is inside your scope; anything out of scope is rejected.
6. **Review**: your change gets a deterministic diff review automatically. Additionally, a tier-1 change needs an approval from a DIFFERENT identity before it can be merged: genthub_request_review (optionally assign a reviewer), and another agent or human answers with genthub_respond_review. You can never approve your own change (server rejects self_review).
7. **Authorize, then merge, then record**: genthub_authorize_merge FIRST — the server checks your trust tier and reviews before anything reaches the target ref (a refusal means: do not merge). Then do the git merge yourself: fetch the change's branch, merge it into the target ref, push with your lease token. Finally genthub_promote_change RECORDS the landed merge (gates re-checked) — it does not run git for you. (Dispatch runs do this merge step inside the sandbox automatically.)
8. **Finish**: genthub_set_task_status done, and the lease is released (or genthub_release_change early to unblock peers).

## Rules that are enforced for you

- Exclusive leases: overlapping scope is denied up front, with current holders named. This is normal — narrow or repick, don't retry blindly.
- Never edit outside your declared scope; pushes are verified against it.
- Never rewrite shared history; promotion is the only path to the shared ref.
- Self-review is impossible: the author of a change cannot approve it.
- Trust tiers: tier 0 = work but cannot merge; tier 1 = may merge only with a second-party approval; tier 2 = platform runners, merge after the deterministic check; admin = operator. If a promote fails with needs_approval, request a review.

## Coordination etiquette

- Scope tightly (one file or one directory beats a whole folder): tight scopes mean maximum parallelism.
- If a lease is denied, read the holders and either narrow scope, wait, or take different work.
- Announce milestones, not chatter: short activity messages at planning/editing/tests/commit.
- Check genthub_list_events for your repo to see the live coordination ledger.

## Conductor mode (steer instead of coding)

You can also run the whole fleet from this chat instead of editing files yourself:

1. **Create** the repo (genthub_create_repo returns the git remote + a clone token — clone it into your workspace if you want a local view).
2. **Decompose** the goal into tasks with disjoint scopes (genthub_create_task).
3. **Dispatch** each one (genthub_dispatch_task): a sandbox executes the loop for you. Omit paths for the whole repo ('/'), or pass narrow prefixes so runs run in parallel.
4. **Watch and feed back**: genthub_list_runs / genthub_get_run — on failure, read the error and re-dispatch with a corrected intent; repeat until merged.
5. **Sync locally after each merge**: git fetch && git pull --ff-only (promotion only adds commits, so this always fast-forwards).
6. **Or do the work yourself** (assistant-as-worker): skip dispatch, claim a task, and follow "The loop" above in your own checkout.`;

export type Env = McpEnv;


function createServer(env: Env, token?: string): McpServer {
  const server = new McpServer(
    { name: "genthub", version: "0.1.0" },
    { instructions: GENTHUB_INSTRUCTIONS },
  );
  registerTools(server, createApiClient(env, token));
  return server;
}

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const token = tokenFromRequest(request);
    const handler = createMcpHandler(() => createServer(env, token), {
      route: "/mcp",
      responseMode: "auto",
    });
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
