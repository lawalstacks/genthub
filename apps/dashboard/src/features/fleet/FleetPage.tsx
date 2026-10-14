import { useState } from "react";
import { Button, Grid, Table, Text } from "@cloudflare/kumo";
import { PlusIcon, RocketLaunchIcon, UserIcon } from "@phosphor-icons/react";
import { useAgents, useTasks } from "../../lib/api/queries";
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

export function FleetPage() {
  const agents = useAgents();
  const tasks = useTasks();
  const [agentOpen, setAgentOpen] = useState(false);
  const [taskOpen, setTaskOpen] = useState(false);
  const [assignTask, setAssignTask] = useState<string | null>(null);
  const [dispatchTask, setDispatchTask] = useState<string | null>(null);

  const agentList = agents.data ?? [];
  const taskList = tasks.data ?? [];
  const loading = agents.isLoading && agents.data === undefined;

  const agentPages = usePaged(agentList);
  const taskPages = usePaged(taskList);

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
                      <span className="font-mono text-xs text-kumo-subtle">
                        {a.allowedScopes?.length ? a.allowedScopes.join(", ") : "whole repo"}
                      </span>
                    </Table.Cell>
                  </Table.Row>
                ))}
              </Table.Body>
            </Table>
            <TablePagination {...agentPages} />
          </AsyncBoundary>
        </SectionCard>

        <SectionCard
          title="Tasks"
          description="Goals handed to the fleet."
          contentClassName="p-0"
          actions={
            <Button
              size="sm"
              variant="secondary"
              icon={PlusIcon}
              onClick={() => setTaskOpen(true)}
            >
              New task
            </Button>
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
            <Table>
              <Table.Header>
                <Table.Row>
                  <Table.Head>Goal</Table.Head>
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
                    <Table.Cell className="max-w-[26rem]">
                      <Text size="sm" truncate title={t.goal} className="block max-w-[26rem]">
                        {t.goal}
                      </Text>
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
    </>
  );
}
