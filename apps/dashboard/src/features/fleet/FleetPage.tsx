import { useState } from "react";
import { Button, Grid, Table, Text } from "@cloudflare/kumo";
import { PlusIcon, RocketLaunchIcon, UserIcon } from "@phosphor-icons/react";
import { useAgents, useTasks } from "../../lib/api/queries";
import { useRepo } from "../../lib/repo-context";
import { relativeTime, shortId, toMs } from "../../lib/format";
import { usePaged } from "../../lib/usePaged";
import { PageHeader } from "../../components/ui/PageHeader";
import { StatCard } from "../../components/ui/StatCard";
import { SectionCard } from "../../components/ui/SectionCard";
import { AsyncBoundary } from "../../components/ui/AsyncBoundary";
import { TablePagination } from "../../components/ui/TablePagination";
import { StatusBadge } from "../../components/ui/StatusBadge";
import { SkeletonStatCard, SkeletonTable } from "../../components/ui/Skeleton";
import { RegisterAgentDialog } from "./RegisterAgentDialog";
import { CreateTaskDialog } from "./CreateTaskDialog";
import { AssignTaskDialog } from "./AssignTaskDialog";
import { DispatchRunDialog } from "../runs/DispatchRunDialog";
import { BatchDispatchDialog } from "./BatchDispatchDialog";

export function FleetPage() {
  const { repo } = useRepo();
  const agents = useAgents();
  const tasks = useTasks();
  const [agentOpen, setAgentOpen] = useState(false);
  const [taskOpen, setTaskOpen] = useState(false);
  const [assignTask, setAssignTask] = useState<string | null>(null);
  const [dispatchTask, setDispatchTask] = useState<string | null>(null);
  const [checkedIds, setCheckedIds] = useState<ReadonlySet<string>>(new Set());
  const [batchOpen, setBatchOpen] = useState(false);

  // Agents are fleet-wide identities (not repo-scoped), so they are never
  // filtered. Tasks are scoped to their baseline repo: with a repo selected
  // only that repo's tasks show; "" (All repositories) shows everything.
  const agentList = agents.data ?? [];
  const taskList = (tasks.data ?? []).filter((t) => !repo || t.baselineRepo === repo);
  const loading = agents.isLoading && agents.data === undefined;

  const agentPages = usePaged(agentList);
  const taskPages = usePaged(taskList);

  // Selection is pruned against the live task list so a stale id (deleted or
  // finished elsewhere) can never be dispatched.
  const selectedIds = taskList.filter((t) => checkedIds.has(t.id)).map((t) => t.id);
  const allVisibleSelected =
    taskPages.slice.length > 0 && taskPages.slice.every((t) => checkedIds.has(t.id));

  function setRowChecked(id: string, on: boolean) {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function setAllVisible(on: boolean) {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      for (const t of taskPages.slice) {
        if (on) next.add(t.id);
        else next.delete(t.id);
      }
      return next;
    });
  }

  return (
    <>
      <PageHeader
        title="Fleet"
        description="The actors doing the work and the tasks they are serving."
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
          <StatCard label="Registered agents" value={agentList.length} hint="All trust tiers" />
          <StatCard
            label="Trusted agents"
            value={agentList.filter((a) => a.trustTier > 0).length}
            hint="Tier > 0"
          />
          <StatCard label="Tasks" value={taskList.length} hint="Across all repos" />
          <StatCard
            label="Open tasks"
            value={taskList.filter((t) => t.status !== "done" && t.status !== "completed").length}
            hint="Not yet complete"
          />
        </Grid>
      )}

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <SectionCard
          title="Agents"
          description="Everything that can hold a lease."
          contentClassName="p-0"
          actions={
            <Button
              size="sm"
              variant="secondary"
              icon={PlusIcon}
              onClick={() => setAgentOpen(true)}
            >
              Register
            </Button>
          }
        >
          <AsyncBoundary
            isLoading={agents.isLoading}
            isError={agents.isError}
            error={agents.error}
            isEmpty={agentList.length === 0}
            emptyTitle="No agents registered"
            emptyDescription="Agents register when they first authenticate."
            onRetry={() => agents.refetch()}
            skeleton={<SkeletonTable rows={6} cols={4} />}
          >
            <div className="overflow-x-auto">
              <Table>
              <Table.Header>
                <Table.Row>
                  <Table.Head>Name</Table.Head>
                  <Table.Head>ID</Table.Head>
                  <Table.Head>Token</Table.Head>
                  <Table.Head>Trust</Table.Head>
                  <Table.Head>Lane</Table.Head>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {agentPages.slice.map((a) => (
                  <Table.Row key={a.id}>
                    <Table.Cell>
                      <Text size="sm">{a.name}</Text>
                    </Table.Cell>
                    <Table.Cell>
                      <span className="font-mono text-xs text-kumo-subtle">{shortId(a.id)}</span>
                    </Table.Cell>
                    <Table.Cell>
                      <span className="font-mono text-xs text-kumo-subtle">
                        {a.tokenPrefix ? `${a.tokenPrefix}…` : "—"}
                      </span>
                    </Table.Cell>
                    <Table.Cell>
                      <Text variant="secondary" size="sm">
                        tier {a.trustTier}
                      </Text>
                    </Table.Cell>
                    <Table.Cell>
                      <span
                        className="block max-w-[16rem] truncate font-mono text-xs text-kumo-subtle"
                        title={
                          !a.allowedScopes?.length || a.allowedScopes.includes("/")
                            ? "whole repo"
                            : a.allowedScopes.join(", ")
                        }
                      >
                        {!a.allowedScopes?.length || a.allowedScopes.includes("/")
                          ? "whole repo"
                          : a.allowedScopes.join(", ")}
                      </span>
                    </Table.Cell>
                  </Table.Row>
                ))}
              </Table.Body>

              </Table>
            </div>
            <TablePagination {...agentPages} />
          </AsyncBoundary>
        </SectionCard>

        <SectionCard
          title="Tasks"
          description="Goals handed to the fleet."
          contentClassName="p-0"
          actions={
            <div className="flex items-center gap-2">
              {selectedIds.length > 0 ? (
                <Button
                  size="sm"
                  icon={RocketLaunchIcon}
                  onClick={() => setBatchOpen(true)}
                >
                  Dispatch selected ({selectedIds.length})
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="secondary"
                icon={PlusIcon}
                onClick={() => setTaskOpen(true)}
              >
                New task
              </Button>
            </div>
          }
        >
          <AsyncBoundary
            isLoading={tasks.isLoading}
            isError={tasks.isError}
            error={tasks.error}
            isEmpty={taskList.length === 0}
            emptyTitle="No tasks yet"
            emptyDescription="Declare a task to give the fleet something to coordinate around."
            onRetry={() => tasks.refetch()}
            skeleton={<SkeletonTable rows={5} cols={4} />}
          >
            <div className="overflow-x-auto">
              <Table>
              <Table.Header>
                <Table.Row>
                  <Table.CheckHead
                    checked={allVisibleSelected}
                    onCheckedChange={(checked) => setAllVisible(Boolean(checked))}
                    label="Select all tasks on this page"
                  />
                  <Table.Head>Goal</Table.Head>
                  <Table.Head>Repo</Table.Head>
                  <Table.Head>Status</Table.Head>
                  <Table.Head>Assignee</Table.Head>
                  <Table.Head>Created</Table.Head>
                  <Table.Head> </Table.Head>
                  <Table.Head> </Table.Head>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {taskPages.slice.map((t) => (
                  <Table.Row key={t.id}>
                    <Table.CheckCell
                      checked={checkedIds.has(t.id)}
                      onCheckedChange={(checked) => setRowChecked(t.id, Boolean(checked))}
                      label={`Select task ${t.goal.slice(0, 48)}`}
                    />
                    <Table.Cell>
                      <div className="w-[16rem]">
                        <Text size="sm" truncate title={t.goal}>
                          {t.goal}
                        </Text>
                      </div>
                    </Table.Cell>
                    <Table.Cell>
                      {t.baselineRepo ? (
                        <Text variant="secondary" size="sm">
                          {t.baselineRepo}
                        </Text>
                      ) : (
                        <span className="text-sm text-kumo-subtle">—</span>
                      )}
                    </Table.Cell>
                    <Table.Cell>
                      <StatusBadge status={t.status} />
                    </Table.Cell>
                    <Table.Cell>
                      <span className="font-mono text-xs text-kumo-subtle">
                        {t.assigneeAgentId ? shortId(t.assigneeAgentId) : "—"}
                      </span>
                    </Table.Cell>
                    <Table.Cell>
                      <span className="text-sm text-kumo-subtle">
                        {relativeTime(toMs(t.createdAt))}
                      </span>
                    </Table.Cell>
                    <Table.Cell>
                      <Button
                        variant="ghost"
                        size="sm"
                        icon={UserIcon}
                        onClick={() => setAssignTask(t.id)}
                      >
                        Assign
                      </Button>
                    </Table.Cell>
                    <Table.Cell>
                      <Button
                        variant="ghost"
                        size="sm"
                        icon={RocketLaunchIcon}
                        onClick={() => setDispatchTask(t.id)}
                      >
                        Dispatch
                      </Button>
                    </Table.Cell>
                  </Table.Row>
                ))}
              </Table.Body>

              </Table>
            </div>
            <TablePagination {...taskPages} />
          </AsyncBoundary>
        </SectionCard>
      </div>

      <RegisterAgentDialog open={agentOpen} onOpenChange={setAgentOpen} />
      <CreateTaskDialog open={taskOpen} onOpenChange={setTaskOpen} />
      <AssignTaskDialog
        open={assignTask !== null}
        taskId={assignTask ?? undefined}
        onOpenChange={(open) => {
          if (!open) setAssignTask(null);
        }}
      />
      <DispatchRunDialog
        open={dispatchTask !== null}
        taskId={dispatchTask ?? undefined}
        onOpenChange={(open) => {
          if (!open) setDispatchTask(null);
        }}
      />
      <BatchDispatchDialog
        open={batchOpen}
        taskIds={selectedIds}
        onOpenChange={(open) => {
          setBatchOpen(open);
          if (!open) setCheckedIds(new Set());
        }}
      />
    </>
  );
}
