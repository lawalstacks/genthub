import { useState } from "react";
import {
  Button,
  Code,
  CodeBlock,
  Collapsible,
  Dialog,
  Grid,
  Table,
  Text,
} from "@cloudflare/kumo";
import { RocketLaunchIcon } from "@phosphor-icons/react";
import { Link } from "react-router-dom";
import { useRuns } from "../../lib/api/queries";
import { useRepo } from "../../lib/repo-context";
import { relativeTime, shortId, toMs } from "../../lib/format";
import { usePaged } from "../../lib/usePaged";
import type { Run } from "../../lib/api/types";
import { repoDetailPath } from "../../components/layout/nav";
import { PageHeader } from "../../components/ui/PageHeader";
import { StatCard } from "../../components/ui/StatCard";
import { SectionCard } from "../../components/ui/SectionCard";
import { AsyncBoundary } from "../../components/ui/AsyncBoundary";
import { TablePagination } from "../../components/ui/TablePagination";
import { StatusBadge } from "../../components/ui/StatusBadge";
import { SkeletonStatCard, SkeletonTable } from "../../components/ui/Skeleton";
import { DispatchRunDialog } from "./DispatchRunDialog";

/** The runner's per-step report (subset of the runner response we render). */
interface RunnerReport {
  result?: {
    status?: string;
    changeId?: string;
    head?: string;
    merge?: string;
    steps?: { step: string; message?: string }[];
    error?: string;
  } | null;
}

/** Best-effort parse of the stored result JSON. */
function parseReport(raw: string | null | undefined): RunnerReport | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as RunnerReport;
  } catch {
    return null;
  }
}

export function RunsPage() {
  const { repo } = useRepo();
  const runs = useRuns();
  const [dispatchOpen, setDispatchOpen] = useState(false);
  const [selected, setSelected] = useState<Run | null>(null);

  // Scope runs to the selected repository; "" (All repositories) shows all.
  const list = (runs.data ?? []).filter((r) => !repo || r.repoName === repo);
  const pages = usePaged(list);
  const loading = runs.isLoading && runs.data === undefined;

  const active = list.filter((r) => r.status === "running" || r.status === "queued").length;
  const done = list.filter((r) => r.status === "done").length;
  const failed = list.filter((r) => r.status === "failed").length;

  return (
    <>
      <PageHeader
        title="Runs"
        description="Tasks executed by the managed runner, from dispatch to merged change."
        actions={
          <Button size="sm" icon={RocketLaunchIcon} onClick={() => setDispatchOpen(true)}>
            Dispatch task
          </Button>
        }
      />

      {loading ? (
        <Grid variant="4up" gap="base">
          <SkeletonStatCard />
          <SkeletonStatCard />
          <SkeletonStatCard />
          <SkeletonStatCard />
        </Grid>
      ) : (
        <Grid variant="4up" gap="base">
          <StatCard label="Runs" value={list.length} hint="All time" />
          <StatCard label="Active" value={active} hint="Queued or running" />
          <StatCard label="Done" value={done} hint="Merged to target" />
          <StatCard label="Failed" value={failed} hint="Errored" />
        </Grid>
      )}

      <div className="mt-6">
        <SectionCard
          title="Managed runs"
          description="Each run is a durable Workflow driving a sandbox."
          contentClassName="p-0"
        >
          <AsyncBoundary
            isLoading={runs.isLoading}
            isError={runs.isError}
            error={runs.error}
            isEmpty={list.length === 0}
            emptyTitle="No runs yet"
            emptyDescription="Dispatch a task to execute it in the managed runner."
            onRetry={() => runs.refetch()}
            skeleton={<SkeletonTable rows={6} cols={7} />}
          >
            <div className="overflow-x-auto">
              <Table>
              <Table.Header>
                <Table.Row>
                  <Table.Head>Goal</Table.Head>
                  <Table.Head>Repo</Table.Head>
                  <Table.Head>Fork</Table.Head>
                  <Table.Head>Status</Table.Head>
                  <Table.Head>Change</Table.Head>
                  <Table.Head>Started</Table.Head>
                  <Table.Head> </Table.Head>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {pages.slice.map((r) => (
                  <Table.Row key={r.id}>
                    <Table.Cell>
                      <div className="w-[16rem]">
                        <Text size="sm" truncate title={r.goal}>
                          {r.goal}
                        </Text>
                      </div>
                    </Table.Cell>
                    <Table.Cell>
                      <Text variant="secondary" size="sm">
                        {r.repoName}
                      </Text>
                    </Table.Cell>
                    <Table.Cell>
                      {r.forkRepo ? (
                        <Link
                          to={repoDetailPath(r.forkRepo)}
                          title={r.forkRepo}
                          className="font-mono text-xs text-kumo-subtle underline-offset-2 hover:underline"
                        >
                          {r.forkRepo.slice(0, 16)}…
                        </Link>
                      ) : (
                        <span className="text-sm text-kumo-subtle">—</span>
                      )}
                    </Table.Cell>
                    <Table.Cell>
                      <StatusBadge status={r.status} />
                    </Table.Cell>
                    <Table.Cell>
                      <span className="font-mono text-xs text-kumo-subtle">
                        {r.changeId ? shortId(r.changeId) : "—"}
                      </span>
                    </Table.Cell>
                    <Table.Cell>
                      <span className="text-sm text-kumo-subtle">
                        {r.startedAt
                          ? relativeTime(toMs(r.startedAt))
                          : relativeTime(toMs(r.createdAt))}
                      </span>
                    </Table.Cell>
                    <Table.Cell>
                      <Button variant="ghost" size="sm" onClick={() => setSelected(r)}>
                        Details
                      </Button>
                    </Table.Cell>
                  </Table.Row>
                ))}
              </Table.Body>

              </Table>
            </div>
            <TablePagination {...pages} />
          </AsyncBoundary>
        </SectionCard>
      </div>

      <Dialog.Root
        open={selected !== null}
        onOpenChange={(open) => {
          if (!open) setSelected(null);
        }}
      >
        <Dialog size="xl" className="p-6 max-h-[85vh] overflow-y-auto">
          {selected ? <RunDetail key={selected.id} run={selected} /> : null}
        </Dialog>
      </Dialog.Root>

      <DispatchRunDialog open={dispatchOpen} onOpenChange={setDispatchOpen} />
    </>
  );
}

/** Run detail: timing, the change it produced, and the runner's step report. */
function RunDetail({ run }: { run: Run }) {
  const report = parseReport(run.result);
  const inner = report?.result ?? null;
  const steps = inner?.steps ?? [];

  return (
    <>
      <div className="flex flex-col gap-1">
        <Text size="lg" bold>
          {run.goal}
        </Text>
        <Text variant="secondary" size="sm">
          Run <Code code={shortId(run.id)} /> · {run.repoName}
          {run.forkRepo ? (
            <>
              {" · fork "}
              <Link
                to={repoDetailPath(run.forkRepo)}
                className="font-mono underline-offset-2 hover:underline"
              >
                <Code code={run.forkRepo} />
              </Link>
            </>
          ) : null}
        </Text>
      </div>

      <div className="mt-4 flex items-center gap-3">
        <StatusBadge status={run.status} />
        <Text variant="secondary" size="sm">
          created {relativeTime(toMs(run.createdAt))}
          {run.finishedAt ? ` · finished ${relativeTime(toMs(run.finishedAt))}` : ""}
        </Text>
      </div>

      {inner ? (
        <div className="mt-4 grid grid-cols-2 gap-3">
          {inner.head ? (
            <div>
              <Text variant="secondary" size="sm">
                Head commit
              </Text>
              <div className="mt-1 font-mono text-xs">{shortId(inner.head, 12)}</div>
            </div>
          ) : null}
          {inner.merge ? (
            <div>
              <Text variant="secondary" size="sm">
                Merge commit
              </Text>
              <div className="mt-1 font-mono text-xs">{shortId(inner.merge, 12)}</div>
            </div>
          ) : null}
        </div>
      ) : null}

      {steps.length > 0 ? (
        <div className="mt-4">
          <Collapsible.Root defaultOpen>
            <Collapsible.DefaultTrigger>Steps</Collapsible.DefaultTrigger>
            <Collapsible.DefaultPanel>
              <ol className="space-y-1">
                {steps.map((s, i) => (
                  <li key={`${s.step}-${i}`} className="flex items-start gap-2 text-sm">
                    <span className="mt-0.5 shrink-0 font-mono text-xs text-kumo-subtle">
                      {i + 1}.
                    </span>
                    <span className="mt-0.5 shrink-0">
                      <Text size="sm">{s.step}</Text>
                    </span>
                    {s.message ? (
                      <div className="min-w-0 flex-1 break-all">
                        <Text variant="secondary" size="sm">
                          {s.message}
                        </Text>
                      </div>
                    ) : null}
                  </li>
                ))}
              </ol>
            </Collapsible.DefaultPanel>
          </Collapsible.Root>
        </div>
      ) : null}

      {run.error ? (
        <div className="mt-4">
          <Text variant="error" size="sm">
            {run.error}
          </Text>
        </div>
      ) : null}

      {run.result ? (
        <div className="mt-4">
          <Collapsible.Root>
            <Collapsible.DefaultTrigger>Raw result</Collapsible.DefaultTrigger>
            <Collapsible.DefaultPanel>
              <CodeBlock code={run.result} lang="jsonc" />
            </Collapsible.DefaultPanel>
          </Collapsible.Root>
        </div>
      ) : null}

      <div className="mt-6 flex justify-end">
        <Dialog.Close render={(p) => <Button {...p}>Close</Button>} />
      </div>
    </>
  );
}
