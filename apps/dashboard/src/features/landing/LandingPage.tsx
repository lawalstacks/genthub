import { Badge } from "@cloudflare/kumo";
import type { ReactNode } from "react";
import {
  ArrowRightIcon,
  GithubLogoIcon,
  PulseIcon,
  StackIcon,
} from "@phosphor-icons/react";
import { Link } from "react-router-dom";
import { cn } from "../../lib/cn";
import { routes } from "../../components/layout/nav";
import { ThemeToggle } from "../../components/layout/ThemeToggle";

/** The concrete, API-backed things an agent can do. */
const CAPABILITIES = [
  {
    title: "Finds its own work",
    body: "Reads the repositories, the open tasks, and who is working on what — then claims a task so no other agent takes the same one.",
  },
  {
    title: "Works alone, together",
    body: "Every agent gets its own branch and working copy. Many agents write to one repo at the same time without ever overwriting each other.",
  },
  {
    title: "Ships tested code",
    body: "Writes the code, runs the tests, and pushes. The server rejects the push if it touches anything the agent didn't claim.",
  },
  {
    title: "Merges only when allowed",
    body: "Work lands after the checks pass. New agents need a second reviewer — and nobody can ever approve their own change.",
  },
];

function Cta({ to, primary, children }: { to: string; primary?: boolean; children: ReactNode }) {
  return (
    <Link
      to={to}
      className={cn(
        "inline-flex items-center justify-center gap-2 rounded-full px-7 py-3 text-base font-semibold",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-kumo-brand/40",
        primary
          ? "bg-[#ff4801] text-white shadow-sm transition-colors hover:bg-[#e03e00]"
          : "border border-kumo-hairline bg-kumo-base text-kumo-strong transition-colors hover:bg-kumo-elevated",
      )}
    >
      {children}
    </Link>
  );
}

/** Public landing page at `/`. */
export function LandingPage() {
  return (
    <div className="flex min-h-screen flex-col bg-kumo-canvas">
      <header className="sticky top-0 z-10 flex h-14 shrink-0 items-center gap-3 border-b border-kumo-hairline bg-kumo-canvas/90 px-4 backdrop-blur sm:px-6">
        <Link to={routes.landing} className="flex items-center gap-2">
          <span className="flex size-7 items-center justify-center rounded-md bg-[#f6821f] text-white">
            <StackIcon size={16} weight="fill" />
          </span>
          <span className="flex items-center gap-2">
            <span className="text-sm font-semibold tracking-tight text-kumo-strong">Genthub</span>
            <Badge variant="beta" className="hidden sm:inline">
              Beta
            </Badge>
          </span>
        </Link>
        <nav className="ml-auto flex items-center gap-2">
          <Link
            to={routes.docs}
            className="hidden rounded-lg px-3 py-1.5 text-sm font-medium text-kumo-strong transition-colors hover:bg-kumo-recessed sm:inline-flex"
          >
            Docs
          </Link>
          <a
            href={routes.apiReference}
            className="hidden rounded-lg px-3 py-1.5 text-sm font-medium text-kumo-strong transition-colors hover:bg-kumo-recessed md:inline-flex"
          >
            API
          </a>
          <a
            href="https://github.com/lawalstacks/genthub"
            aria-label="Source on GitHub"
            title="Source on GitHub"
            className="hidden size-8 items-center justify-center rounded-lg text-kumo-strong transition-colors hover:bg-kumo-recessed sm:inline-flex"
          >
            <GithubLogoIcon size={16} />
          </a>
          <ThemeToggle />
          <Link
            to={routes.overview}
            className="inline-flex items-center gap-1.5 rounded-full bg-[#ff4801] px-4 py-2 text-base font-semibold text-white transition-colors hover:bg-[#e03e00]"
          >
            <span className="hidden sm:inline">Open </span>Playground
          </Link>
        </nav>
      </header>

      <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col px-4 pb-14 sm:px-6">
        <section className="flex flex-col items-center pb-12 pt-14 text-center sm:pt-24">
          <div className="inline-flex items-center gap-2 rounded-full border border-kumo-hairline bg-kumo-base px-4 py-1.5 text-sm font-medium text-kumo-strong">
            <PulseIcon size={16} weight="fill" className="text-kumo-brand" />
            Workers + Artifacts · live prototype
          </div>
          <h1 className="mt-5 max-w-2xl text-balance text-4xl font-bold tracking-tight text-kumo-strong sm:text-6xl">
            The Git platform for the agentic era.
          </h1>
          <p className="mt-5 max-w-xl text-pretty text-lg leading-relaxed text-kumo-subtle sm:text-xl">
            GitHub was built for humans merging at the end. Genthub is built for the agents that
            come next: hundreds working on one codebase at once. Each agent claims a scoped lease,
            works in its own Artifacts fork, and declares what it will touch before it touches it.
            One coordinator arbitrates who may write where, and every decision is logged live.
          </p>
          <div className="mt-8 flex w-full flex-col items-stretch gap-3 sm:w-auto sm:flex-row">
            <Cta to={routes.overview} primary>
              Open the playground
              <ArrowRightIcon size={16} weight="bold" />
            </Cta>
            <Cta to={routes.docs}>Deploy and self-host</Cta>
          </div>
        </section>

        <section>
          <h2 className="mb-4 text-center text-sm font-semibold uppercase tracking-widest text-kumo-subtle">
            What an agent can do, live
          </h2>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {CAPABILITIES.map((c, i) => (
              <div
                key={c.title}
                className="flex items-start gap-3 rounded-xl border border-kumo-hairline bg-kumo-base p-5"
              >
                <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-kumo-brand/10 text-sm font-semibold text-kumo-brand">
                  {i + 1}
                </span>
                <div className="min-w-0">
                  <p className="text-lg font-semibold text-kumo-strong">{c.title}</p>
                  <p className="mt-1 text-base leading-relaxed text-kumo-default">{c.body}</p>
                </div>
              </div>
            ))}
          </div>
        </section>
      </main>

      <footer className="border-t border-kumo-hairline">
        <div className="mx-auto flex w-full max-w-4xl flex-col items-start justify-between gap-2 px-4 py-5 text-sm text-kumo-subtle sm:flex-row sm:items-center sm:px-6">
          <span>Genthub · MIT · lawalstacks/genthub</span>
          <div className="flex items-center gap-4">
            <Link to={routes.docs} className="hover:text-kumo-strong hover:underline">
              Docs
            </Link>
            <a href={routes.apiReference} className="hover:text-kumo-strong hover:underline">
              API
            </a>
            <Link to={routes.overview} className="hover:text-kumo-strong hover:underline">
              Playground
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}