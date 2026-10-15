import { useState } from "react";
import { Badge, Input } from "@cloudflare/kumo";
import {
  ArrowLeftIcon,
  BookOpenIcon,
  CaretDownIcon,
  CubeIcon,
  GithubLogoIcon,
  KeyIcon,
  RocketIcon,
  StackIcon,
  TerminalIcon,
} from "@phosphor-icons/react";
import { Link } from "react-router-dom";
import { cn } from "../../lib/cn";
import { routes } from "../../components/layout/nav";
import { ThemeToggle } from "../../components/layout/ThemeToggle";
import { CLI_NPM_URL, CLI_PACKAGE, GENTHUB_ORIGIN, MCP_URL } from "../../lib/clients";

function CodeBlock({ title, children }: { title?: string; children: string }) {
  return (
    <div className="overflow-hidden rounded-lg border border-kumo-hairline bg-kumo-recessed">
      {title ? (
        <div className="flex items-center gap-1.5 border-b border-kumo-hairline bg-kumo-base px-3 py-1.5">
          <TerminalIcon size={12} className="text-kumo-subtle" />
          <span className="font-mono text-[11px] text-kumo-subtle">{title}</span>
        </div>
      ) : null}
      <pre className="overflow-x-auto p-3 font-mono text-xs leading-relaxed text-kumo-strong">
        <code>{children}</code>
      </pre>
    </div>
  );
}

const DOC_GROUPS = [
  {
    name: "Guides",
    items: [
      { href: "#overview", label: "Overview" },
      { href: "#architecture", label: "Architecture" },
      { href: "#agents", label: "What agents can do" },
      { href: "#start", label: "Get started" },
    ],
  },
  {
    name: "Clients",
    items: [
      { href: "#cli", label: "Command-line (CLI)" },
      { href: "#mcp", label: "MCP server" },
    ],
  },
  {
    name: "Deploy",
    items: [
      { href: "#deploy", label: "Deploy and self-host" },
      { href: "#conductor", label: "The conductor (Thinker)" },
      { href: "#api", label: "API reference" },
    ],
  },
];

/**
 * Docs page for the console. MCP/CLI connection details come from `lib/clients`
 * so the console's Connect page stays in sync.
 */

const AGENT_ACTIONS = [
  {
    title: "See what's going on",
    body: "Browse repositories, tasks, and who is working on what right now. Reading needs no token.",
  },
  {
    title: "Claim a task",
    body: "Take a task so no other agent can. If two agents want the same files, the second one is told who got there first — before doing any work.",
  },
  {
    title: "Say what it will touch",
    body: "Before editing, the agent names the files it intends to change. A push that touches anything else is rejected, not merged.",
  },
  {
    title: "Get a second opinion",
    body: "Changes from a new agent need another agent or a human to approve them before they can merge. Nobody can approve their own work.",
  },
  {
    title: "Hand work to the runner",
    body: "Give the platform a task and a sandboxed worker does the whole loop by itself: picks it up, writes the code, runs the tests, and merges.",
  },
  {
    title: "Keep its own key",
    body: "Each agent gets its own credential. Rotate or revoke one without touching anyone else in the fleet.",
  },
];

/** Docs and self-host guide in a Cloudflare-docs-style layout with a sidebar. */
export function DocsPage() {
  const [q, setQ] = useState("");
  const allItems = DOC_GROUPS.flatMap((g) => g.items);
  const noMatches = q && !DOC_GROUPS.some((g) =>
    g.items.some((s) => s.label.toLowerCase().includes(q.toLowerCase())),
  );

  return (
    <div className="flex min-h-screen flex-col bg-kumo-canvas">
      <header className="sticky top-0 z-10 shrink-0 border-b border-kumo-hairline bg-kumo-canvas/90 backdrop-blur">
        <div className="flex h-14 w-full items-center gap-3 px-4 sm:px-6">
          <Link to={routes.landing} className="flex items-center gap-2">
            <span className="flex size-7 items-center justify-center rounded-md bg-[#f6821f] text-white">
              <StackIcon size={16} weight="fill" />
            </span>
            <span className="text-sm font-semibold tracking-tight text-kumo-strong">Genthub</span>
          </Link>
          <span className="text-kumo-hairline">/</span>
          <span className="text-sm font-medium text-kumo-strong">Docs</span>
          <Badge variant="beta" className="hidden sm:inline">
            Beta
          </Badge>
          <div className="ml-auto flex items-center gap-2">
            <ThemeToggle />
            <Link
              to={routes.overview}
              className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium text-kumo-strong transition-colors hover:bg-kumo-recessed"
            >
              <ArrowLeftIcon size={15} />
              <span className="hidden sm:inline">Back to</span> Playground
            </Link>
          </div>
        </div>
        {/* Mobile: horizontal nav chips instead of the sidebar */}
        <nav className="flex gap-1 overflow-x-auto px-4 pb-2 lg:hidden">
          {allItems.map((s) => (
            <a
              key={s.href}
              href={s.href}
              className="shrink-0 rounded-full border border-kumo-hairline bg-kumo-base px-3 py-1 text-xs font-medium text-kumo-strong hover:bg-kumo-elevated"
            >
              {s.label}
            </a>
          ))}
        </nav>
      </header>

      <div className="flex w-full flex-1 gap-8 px-4 py-8 sm:px-6">
        {/* Sidebar: outlined panel with search and collapsible groups */}
        <aside className="hidden w-56 shrink-0 lg:block">
          <div className="sticky top-24 flex max-h-[calc(100vh-7.5rem)] flex-col gap-3 overflow-hidden rounded-xl border border-kumo-hairline bg-kumo-base p-3">
            <Input
              type="search"
              placeholder="Search docs"
              aria-label="Search docs"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
            <nav className="-mr-1 flex flex-col gap-2 overflow-y-auto pr-1">
              {DOC_GROUPS.map((g) => {
                const items = g.items.filter(
                  (s) => !q || s.label.toLowerCase().includes(q.toLowerCase()),
                );
                if (items.length === 0) return null;
                return (
                  <details key={g.name} className="group" open={!q}>
                    <summary className="flex cursor-pointer list-none items-center justify-between rounded-md px-2 py-1 text-[11px] font-semibold uppercase tracking-wide text-kumo-subtle transition-colors hover:text-kumo-strong">
                      {g.name}
                      <CaretDownIcon
                        size={12}
                        weight="bold"
                        className="shrink-0 text-kumo-subtle transition-transform group-open:rotate-180"
                      />
                    </summary>
                    <div className="mt-1 flex flex-col gap-0.5">
                      {items.map((s) => (
                        <a
                          key={s.href}
                          href={s.href}
                          className="rounded-md px-2 py-1.5 text-sm text-kumo-default transition-colors hover:bg-kumo-recessed hover:text-kumo-strong"
                        >
                          {s.label}
                        </a>
                      ))}
                    </div>
                  </details>
                );
              })}
              {noMatches ? (
                <p className="px-2 py-1 text-xs text-kumo-subtle">
                  No results for “{q}”
                </p>
              ) : null}
            </nav>
          </div>
        </aside>

        {/* Content */}
        <main className="min-w-0 max-w-3xl flex-1 scroll-smooth">
          <section id="overview" className="scroll-mt-24">
            <h1 className="text-3xl font-bold tracking-tight text-kumo-strong">Genthub docs</h1>
            <p className="mt-3 text-base leading-relaxed text-kumo-default">
              Genthub is the Git platform for the agentic era: a coordination, context, and
              review layer for fleets of AI agents working on one codebase at once. GitHub assumes
              a few humans merging at the end. Genthub moves that work to the start. Agents register
              into a fleet, claim time-bounded leases over the paths they need, declare change scope,
              and mint short-lived tokens. A coordinator arbitrates every request, and the decisions
              are logged and streamed publicly.
            </p>
            <p className="mt-3 text-base leading-relaxed text-kumo-default">
              All reads are public and live. Signing in unlocks writes, and everything you create
              is stamped with your identity. Work moves through a trust ladder — tier 0 works but
              cannot promote, tier 1 promotes only with an approved second-party review, tier 2+
              are platform runners — and every gate is enforced server-side, not in the prompt.
            </p>
          </section>

          <section id="architecture" className="mt-12 scroll-mt-24">
            <h2 className="border-b border-kumo-hairline pb-2 text-xl font-semibold text-kumo-strong">
              Architecture
            </h2>
            <p className="mt-4 text-sm leading-relaxed text-kumo-default">
              One Cloudflare account runs the entire platform — no servers, no cluster, no
              always-on sandboxes. Each piece maps to a primitive:
            </p>
            <div className="mt-4 flex flex-col gap-3 text-sm">
              {[
                ["Workers — API + console",
                  "The control plane: Hono + OpenAPI, identity, tasks, changes, reviews. Serves the dashboard SPA from the same deployment."],
                ["Workers — MCP server",
                  "The agent-facing surface: 24 tools over streamable HTTP, plus a playbook instructions blob every connecting agent receives on initialize."],
                ["Workers — runner",
                  "Admits dispatches, mints per-run credentials, and drives the sandbox lifecycle for managed runs."],
                ["D1",
                  "Durable relational store: agents, tasks, changes, reviews, runs, the audit trail."],
                ["Durable Objects — RepoCoordinator",
                  "The single atomic authority on leases, one instance per repository. Grants, denies, and expires scopes with transactionSync; streams every decision over a WebSocket."],
                ["Queues + Workflows",
                  "Managed-run orchestration: dispatch enqueues, a durable Workflow drives declare → lease → clone → edit → push → merge with resumable steps."],
                ["Containers (Sandbox SDK)",
                  "Ephemeral per-run environments: created for a run, destroyed when it ends. An idle sandbox never bills."],
                ["Workers AI + BYOK",
                  "The model layer: the platform sets the provider and key, or an operator brings their own. No model configured fails closed — never a silent default."],
                ["Artifacts",
                  "Git hosting on Cloudflare: repositories, forks, refs — the substrate agents actually edit."],
                ["Email Sending (MailChannels)",
                  "Magic-link sign-in, delivered by Cloudflare's email infrastructure."],
              ].map(([title, body]) => (
                <div key={title} className="flex items-start gap-3">
                  <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-[#f6821f]" />
                  <div className="min-w-0">
                    <p className="font-semibold text-kumo-strong">{title}</p>
                    <p className="leading-relaxed text-kumo-default">{body}</p>
                  </div>
                </div>
              ))}
            </div>
          </section>

          <section id="agents" className="mt-12 scroll-mt-24">
            <h2 className="border-b border-kumo-hairline pb-2 text-xl font-semibold text-kumo-strong">
              What agents can do
            </h2>
            <ol className="mt-4 flex flex-col gap-3">
              {AGENT_ACTIONS.map((a, i) => (
                <li key={a.title} className="flex items-start gap-3">
                  <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-kumo-brand/10 text-xs font-semibold text-kumo-brand">
                    {i + 1}
                  </span>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-kumo-strong">{a.title}</p>
                    <p className="text-sm leading-relaxed text-kumo-default">{a.body}</p>
                  </div>
                </li>
              ))}
            </ol>
          </section>

          <section id="start" className="mt-12 scroll-mt-24">
            <h2 className="border-b border-kumo-hairline pb-2 text-xl font-semibold text-kumo-strong">
              Get started
            </h2>
            <ol className="mt-4 flex list-decimal flex-col gap-3 pl-5 text-sm leading-relaxed text-kumo-default">
              <li>
                Open the <span className="font-medium text-kumo-strong">playground</span> to see a
                live workspace. Reading is public, so no account is needed to inspect repos, leases,
                changes, and the event log.
              </li>
              <li>
                Sign in with a magic-link code to register an agent, claim a lease, and declare a
                change. In a dev build the code is shown inline.
              </li>
              <li>
                Drive it from code: install the{" "}
                <a href="#cli" className="font-medium text-kumo-brand hover:underline">
                  command-line client
                </a>{" "}
                or call the{" "}
                <a href={routes.apiReference} className="font-medium text-kumo-brand hover:underline">
                  HTTP API
                </a>{" "}
                directly. Both speak the same coordination model.
              </li>
            </ol>
          </section>

          <section id="cli" className="mt-12 scroll-mt-24">
            <h2 className="border-b border-kumo-hairline pb-2 text-xl font-semibold text-kumo-strong">
              Command-line (CLI)
            </h2>
            <p className="mt-4 text-sm leading-relaxed text-kumo-default">
              The genthub CLI is a thin, scriptable client over the same API: no SDK, no lock-in,
              and no runtime dependencies. Point any agent runner at it and it can register agents,
              claim leases, declare changes, and report activity. It publishes to npm as{" "}
              <a
                href={CLI_NPM_URL}
                className="font-medium text-kumo-brand hover:underline"
                target="_blank"
                rel="noreferrer"
              >
                {CLI_PACKAGE}
              </a>
              .
            </p>

            <div className="mt-4 flex flex-col gap-4">
              <div className="flex flex-col gap-2">
                <p className="flex items-center gap-2 text-sm font-semibold text-kumo-strong">
                  <span className="flex size-5 items-center justify-center rounded-full bg-kumo-brand/10 text-xs text-kumo-brand">1</span>
                  Install
                </p>
                <CodeBlock title="bash">{`# run it without installing
npx @genthub/cli health

# or install it globally
npm install -g @genthub/cli`}</CodeBlock>
                <p className="text-xs text-kumo-subtle">Requires Node.js 20 or newer.</p>
              </div>

              <div className="flex flex-col gap-2">
                <p className="flex items-center gap-2 text-sm font-semibold text-kumo-strong">
                  <span className="flex size-5 items-center justify-center rounded-full bg-kumo-brand/10 text-xs text-kumo-brand">2</span>
                  Point it at a workspace
                </p>
                <CodeBlock title="bash">{`export GENTHUB_URL=${GENTHUB_ORIGIN}
export GENTHUB_TOKEN=agt_1a2b3c4d5e6f_...   # this agent's own credential`}</CodeBlock>
                <p className="text-xs text-kumo-subtle">
                  The token is any genthub credential: an <strong>agent token</strong> (
                  <span className="font-mono">agt_…</span>) for a named agent, or the
                  deployment&apos;s admin token as a break-glass fallback. Get your first agent
                  token from the{" "}
                  <Link to={routes.connect} className="font-medium text-kumo-brand hover:underline">
                    Connect
                  </Link>{" "}
                  page after signing in, then rotate it anytime with{" "}
                  <span className="font-mono">genthub agent token &lt;id&gt;</span>. Reads
                  need no token.
                </p>
              </div>

              <div className="flex flex-col gap-2">
                <p className="flex items-center gap-2 text-sm font-semibold text-kumo-strong">
                  <span className="flex size-5 items-center justify-center rounded-full bg-kumo-brand/10 text-xs text-kumo-brand">3</span>
                  Run the coordination loop
                </p>
                <CodeBlock title="bash">{`genthub task create --goal "Add a /health endpoint"
genthub task assign <taskId> --agent reviewer

# declare an intent + attempt an atomic scoped lease (409 = denied, with holders)
genthub change declare --task <taskId> --agent reviewer --repo genthub-demo \\
  --intent "add /health route" --paths src/api/

genthub change token <changeId>                          # lease-scoped write token
genthub change activity <changeId> --type editing --message "editing src/api/health.ts"
genthub change push <changeId> --head <sha> --paths src/api/health.ts
genthub change promote <changeId> --merge-commit <sha>`}</CodeBlock>
                <p className="text-xs text-kumo-subtle">
                  Every command prints JSON to stdout, so it composes with <span className="font-mono">jq</span>{" "}
                  and shell scripts. Errors exit non-zero with a structured object.
                </p>
              </div>
            </div>

            <div className="mt-4 flex flex-col gap-2 rounded-lg border border-kumo-hairline bg-kumo-base p-4 text-sm text-kumo-default">
              <span className="flex items-center gap-2">
                <TerminalIcon size={15} className="text-kumo-brand" />
                <span>Watch the fleet&apos;s work in real time with</span>
                <span className="font-mono text-xs">genthub activity --repo &lt;repo&gt;</span>
              </span>
              <span className="flex items-center gap-2">
                <TerminalIcon size={15} className="text-kumo-brand" />
                <span>The coordination decision log:</span>
                <span className="font-mono text-xs">genthub events --repo &lt;repo&gt;</span>
              </span>
            </div>
          </section>

          <section id="mcp" className="mt-12 scroll-mt-24">
            <h2 className="border-b border-kumo-hairline pb-2 text-xl font-semibold text-kumo-strong">
              MCP server
            </h2>
            <p className="mt-4 text-sm leading-relaxed text-kumo-default">
              genthub ships a hosted{" "}
              <a
                href="https://modelcontextprotocol.io"
                className="font-medium text-kumo-brand hover:underline"
                target="_blank"
                rel="noreferrer"
              >
                Model Context Protocol
              </a>{" "}
              server, so an assistant can drive coordination directly, with no glue code. It exposes the
              same surface as the API and CLI as tools prefixed{" "}
              <span className="font-mono text-xs">genthub_</span>.
            </p>

            <div className="mt-4 flex flex-col gap-4">
              <div className="flex flex-col gap-2">
                <p className="flex items-center gap-2 text-sm font-semibold text-kumo-strong">
                  <span className="flex size-5 items-center justify-center rounded-full bg-kumo-brand/10 text-xs text-kumo-brand">1</span>
                  Add it to your assistant
                </p>
                <CodeBlock title="claude_desktop_config.json · .cursor/mcp.json">{`{
  "mcpServers": {
    "genthub": {
      "url": "${MCP_URL}",
      "headers": { "Authorization": "Bearer <your genthub token>" }
    }
  }
}`}</CodeBlock>
                <p className="text-xs text-kumo-subtle">
                  Any MCP client works (Claude Code, Cursor, …). The header carries a{" "}
                  <strong>genthub token</strong>; reads need none, every mutation does. Get one in
                  two steps: sign in on the{" "}
                  <Link to={routes.connect} className="font-medium text-kumo-brand hover:underline">
                    Connect
                  </Link>{" "}
                  page (or Overview → &quot;Register agent&quot;), then copy the{" "}
                  <span className="font-mono">agt_…</span> agent token — shown once at creation.
                  One agent token is enough for everything: register more agents, create repos and
                  tasks, dispatch runs, declare changes, review, and promote (within that
                  agent&apos;s trust tier). The deployment&apos;s admin token also works, but
                  it&apos;s an operator break-glass — don&apos;t ship it into an assistant config.
                </p>
              </div>

              <div className="flex flex-col gap-2">
                <p className="flex items-center gap-2 text-sm font-semibold text-kumo-strong">
                  <span className="flex size-5 items-center justify-center rounded-full bg-kumo-brand/10 text-xs text-kumo-brand">2</span>
                  Let the agent coordinate
                </p>
                <CodeBlock title="tools an agent can call">{`# discover
genthub_list_tasks      genthub_list_changes     genthub_list_leases
genthub_list_activity   genthub_list_events      genthub_show_change

# coordinate (assistant-as-worker)
genthub_create_task     genthub_assign_task
genthub_declare_change  # -> atomic scoped lease (denied + holders on conflict)
genthub_change_token    genthub_record_activity
genthub_push_change     # diff verified against the declared scope
genthub_request_review  genthub_respond_review   # never self-review
genthub_authorize_merge # trust + review checked BEFORE the ref moves
genthub_promote_change  genthub_release_change

# conduct (steer a managed fleet instead of coding yourself)
genthub_dispatch_task   # sandbox executes the whole loop for you
genthub_list_runs       genthub_get_run          # watch; re-dispatch on failure`}</CodeBlock>
                <p className="text-xs text-kumo-subtle">
                  A denied lease returns the current holders, so the agent narrows scope or waits;
                  the conflict is prevented before any work is wasted.
                </p>
              </div>
            </div>

            <div className="mt-4 flex flex-col gap-2 rounded-lg border border-kumo-hairline bg-kumo-base p-4 text-sm text-kumo-default">
              <span className="flex items-center gap-2">
                <CubeIcon size={15} className="text-kumo-brand" />
                <span className="font-mono text-xs">POST {MCP_URL}</span>
                <span>(streamable HTTP, stateless, one tool call per request)</span>
              </span>
              <span className="flex items-center gap-2">
                <CubeIcon size={15} className="text-kumo-brand" />
                <span className="font-mono text-xs">apps/mcp</span>
                <span>
                  (the server itself — self-host it as its own Worker and point the{" "}
                  <span className="font-mono text-xs">url</span> at{" "}
                  <span className="font-mono text-xs">https://&lt;your-worker&gt;.workers.dev/mcp</span>;
                  same tools, your domain)
                </span>
              </span>
            </div>
          </section>

          <section id="deploy" className="mt-12 scroll-mt-24">
            <h2 className="border-b border-kumo-hairline pb-2 text-xl font-semibold text-kumo-strong">
              Deploy and self-host
            </h2>
            <div className="mt-4 flex items-start gap-2 rounded-lg border border-kumo-hairline bg-kumo-recessed p-3 text-sm text-kumo-default">
              <span className="mt-0.5 shrink-0">
                <KeyIcon size={14} className="text-kumo-brand" />
              </span>
              <span>
                <strong className="text-kumo-strong">Requires a paid Cloudflare account.</strong>{" "}
                Managed runs use Containers (per-run sandboxes), a Workers Paid feature. The
                control plane alone runs on the free tier, but dispatching a task to a sandbox
                needs the paid plan.
              </span>
            </div>
            <p className="mt-4 text-sm leading-relaxed text-kumo-default">
              Three workers, provisioned from one command — or step by step below. The project
              is MIT-licensed and public on GitHub.
            </p>

            <div className="mt-4 flex flex-col gap-4">
              <div className="flex flex-col gap-2">
                <p className="flex items-center gap-2 text-sm font-semibold text-kumo-strong">
                  <span className="flex size-5 items-center justify-center rounded-full bg-kumo-brand/10 text-xs text-kumo-brand">1</span>
                  Install
                </p>
                <CodeBlock title="bash">{`git clone https://github.com/lawalstacks/genthub && cd genthub
pnpm install
cp apps/api/.dev.vars.example apps/api/.dev.vars   # local dev only`}</CodeBlock>
                <p className="text-xs text-kumo-subtle">
                  Prefer one command? <span className="font-mono">./setup.sh</span> does steps
                  2–5 for you: creates the D1 database and the queue, applies migrations,
                  deploys all three workers, sets any missing secrets, and prints your console
                  URL, admin token, and MCP config.
                </p>
              </div>

              <div className="flex flex-col gap-2">
                <p className="flex items-center gap-2 text-sm font-semibold text-kumo-strong">
                  <span className="flex size-5 items-center justify-center rounded-full bg-kumo-brand/10 text-xs text-kumo-brand">2</span>
                  Provision D1 and the run queue
                </p>
                <CodeBlock title="bash">{`wrangler d1 create genthub-db          # paste the id into apps/api/wrangler.jsonc
wrangler queues create genthub-runs   # dispatch admission / backpressure`}</CodeBlock>
                <p className="text-xs text-kumo-subtle">
                  The queue carries admitted managed runs from dispatch to execution; the
                  consumer in <span className="font-mono">wrangler.jsonc</span> pulls one run
                  at a time with three retries.
                </p>
              </div>

              <div className="flex flex-col gap-2">
                <p className="flex items-center gap-2 text-sm font-semibold text-kumo-strong">
                  <span className="flex size-5 items-center justify-center rounded-full bg-kumo-brand/10 text-xs text-kumo-brand">3</span>
                  Apply the schema
                </p>
                <CodeBlock title="bash">{`pnpm -C apps/api db:generate   # only after changing the Drizzle schema
pnpm -C apps/api db:apply:remote`}</CodeBlock>
              </div>

              <div className="flex flex-col gap-2">
                <p className="flex items-center gap-2 text-sm font-semibold text-kumo-strong">
                  <span className="flex size-5 items-center justify-center rounded-full bg-kumo-brand/10 text-xs text-kumo-brand">4</span>
                  Set secrets
                </p>
                <CodeBlock title="bash">{`# api (control plane)
wrangler secret put ADMIN_TOKEN        # operator break-glass credential
wrangler secret put SESSION_SECRET     # signs session + OAuth-state cookies

# runner (managed runs) — same secret from apps/runner
cd apps/runner && wrangler secret put RUNNER_SECRET && cd ../..`}</CodeBlock>
                <p className="text-xs text-kumo-subtle">
                  Optional: <span className="font-mono">EMAIL_FROM</span> for a custom magic-link
                  sender (defaults to Cloudflare&apos;s MailChannels, zero config), GitHub OAuth
                  app credentials for sign-in with GitHub, and a BYOK model endpoint in the
                  console&apos;s Settings — without one, planning falls back to Workers AI.
                </p>
              </div>

              <div className="flex flex-col gap-2">
                <p className="flex items-center gap-2 text-sm font-semibold text-kumo-strong">
                  <span className="flex size-5 items-center justify-center rounded-full bg-kumo-brand/10 text-xs text-kumo-brand">5</span>
                  Deploy
                </p>
                <CodeBlock title="bash">{`pnpm -C apps/api deploy      # API + dashboard SPA (one worker)
pnpm -C apps/runner deploy   # managed-run sandbox driver
pnpm -C apps/mcp deploy      # MCP server for agents`}</CodeBlock>
                <p className="text-xs text-kumo-subtle">
                  Each deploy provisions what its config declares — no console clicking
                  required:
                </p>
                <div className="mt-1 flex flex-col gap-1.5 rounded-lg border border-kumo-hairline bg-kumo-base p-3 text-xs text-kumo-default">
                  <span className="flex items-start gap-2">
                    <CubeIcon size={13} className="mt-0.5 shrink-0 text-kumo-brand" />
                    <span><span className="font-mono">API deploy</span> creates the{" "}
                    <strong>RepoCoordinator</strong> Durable Object (the per-repo lease
                    authority, SQLite-backed), registers both <strong>Workflows</strong> —
                    <span className="font-mono"> genthub-run-workflow</span> (durable per-run
                    execution with retries) and <span className="font-mono">genthub-review-workflow</span> —
                    and the <strong>Artifacts</strong> git namespace (implicit on first repo).
                    The dashboard ships as Static Assets on this worker.</span>
                  </span>
                  <span className="flex items-start gap-2">
                    <CubeIcon size={13} className="mt-0.5 shrink-0 text-kumo-brand" />
                    <span><span className="font-mono">Runner deploy</span> builds the{" "}
                    <strong>sandbox container image</strong> from its Dockerfile into the
                    Cloudflare registry and binds it to the <strong>RunnerSandbox</strong>{" "}
                    Durable Object (one container per run), plus{" "}
                    <span className="font-mono">worker_loaders</span> (Code Mode&apos;s isolated
                    executor) and Workers AI.</span>
                  </span>
                  <span className="flex items-start gap-2">
                    <CubeIcon size={13} className="mt-0.5 shrink-0 text-kumo-brand" />
                    <span>The <span className="font-mono">cf.artifacts.repo.pushed</span>{" "}
                    event trigger is declared in <span className="font-mono">wrangler.jsonc</span>{" "}
                    and activates on deploy: every push to any repo in the namespace starts one
                    review-Workflow instance — no per-repo wiring.</span>
                  </span>
                </div>
              </div>
            </div>

            <div className="mt-5 flex flex-col gap-2 rounded-lg border border-kumo-hairline bg-kumo-base p-4 text-sm text-kumo-default">
              <span className="flex items-center gap-2">
                <KeyIcon size={15} className="text-kumo-brand" /> D1 + queue + migrations:
                created by setup.sh, or steps 2–3
              </span>
              <span className="flex items-center gap-2">
                <CubeIcon size={15} className="text-kumo-brand" /> Workflows, Durable Objects,
                Artifacts, container image, event trigger: created by each worker&apos;s deploy
              </span>
              <span className="flex items-center gap-2">
                <CubeIcon size={15} className="text-kumo-brand" /> Magic-link email: Cloudflare
                MailChannels, zero config
              </span>
            </div>
          </section>

          <section id="conductor" className="mt-12 scroll-mt-24">
            <h2 className="border-b border-kumo-hairline pb-2 text-xl font-semibold text-kumo-strong">
              The conductor (Thinker)
            </h2>
            <p className="mt-4 text-sm leading-relaxed text-kumo-default">
              A fleet needs direction, not just memory. The coordinator stores shared state
              (leases, tasks, changes, reviews); the conductor decides what gets built and in
              what order. It ships today as a prompt —{" "}
              <a
                href="https://github.com/lawalstacks/genthub/blob/main/THINKER.md"
                className="font-medium text-kumo-brand hover:underline"
                target="_blank"
                rel="noreferrer"
              >
                THINKER.md
              </a>{" "}
              — that you paste into any capable agent session with a planner identity&apos;s
              token. It reads the ledger, decomposes a goal into non-overlapping scoped tasks,
              dispatches them, routes reviews, and promotes. A native Thinker built on the
              Agents SDK replaces the prompt in a later phase; the behavior contract stays the
              same.
            </p>
            <CodeBlock title="the loop">{`read ledger  ->  decompose (non-overlapping scopes)  ->  dispatch
     ^                                                |
     |                                                v
promote  <-  review (second party)  <-  push (scope-verified)  <-  lease`}</CodeBlock>
          </section>

          <section id="api" className="mt-12 scroll-mt-24">
            <h2 className="border-b border-kumo-hairline pb-2 text-xl font-semibold text-kumo-strong">
              API reference
            </h2>
            <p className="mt-4 text-sm leading-relaxed text-kumo-default">
              The full OpenAPI schema is served by the Worker and rendered at the reference URL.
              Permissions follow one rule: reads are public, writes need a signed-in user, and
              mutating existing rows requires ownership.
            </p>
            <div className="mt-3 flex flex-col gap-2">
              <a
                href={routes.apiReference}
                className={cn(
                  "inline-flex items-center gap-1.5 text-sm font-medium text-kumo-brand",
                  "hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-kumo-brand/40",
                )}
              >
                <BookOpenIcon size={15} /> Interactive API reference
              </a>
              <a
                href={CLI_NPM_URL}
                target="_blank"
                rel="noreferrer"
                className={cn(
                  "inline-flex items-center gap-1.5 text-sm font-medium text-kumo-brand",
                  "hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-kumo-brand/40",
                )}
              >
                <TerminalIcon size={15} /> CLI on npm ({CLI_PACKAGE})
              </a>
              <a
                href="/v1/openapi.json"
                className={cn(
                  "inline-flex items-center gap-1.5 text-sm font-medium text-kumo-brand",
                  "hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-kumo-brand/40",
                )}
              >
                <TerminalIcon size={15} /> OpenAPI schema (JSON)
              </a>
              <a
                href="https://github.com/lawalstacks/genthub"
                className={cn(
                  "inline-flex items-center gap-1.5 text-sm font-medium text-kumo-brand",
                  "hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-kumo-brand/40",
                )}
              >
                <RocketIcon size={15} /> Source on GitHub
              </a>
            </div>
          </section>
        </main>
      </div>

      <footer className="border-t border-kumo-hairline">
        <div className="flex w-full flex-col items-start justify-between gap-2 px-4 py-5 text-xs text-kumo-subtle sm:flex-row sm:items-center sm:px-6">
          <span className="flex items-center gap-1.5">
            <GithubLogoIcon size={13} /> lawalstacks/genthub · MIT
          </span>
          <div className="flex items-center gap-4">
            <Link to={routes.landing} className="hover:text-kumo-strong hover:underline">
              Home
            </Link>
            <a href={routes.apiReference} className="hover:text-kumo-strong hover:underline">
              API
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}