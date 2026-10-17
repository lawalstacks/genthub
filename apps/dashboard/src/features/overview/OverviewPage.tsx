import { useMemo } from "react";
import { Grid, Table, Text } from "@cloudflare/kumo";
import {
  GitPullRequestIcon,
  PulseIcon,
  ShieldCheckIcon,
  UsersThreeIcon,
} from "@phosphor-icons/react";
import type { EChartsCoreOption } from "echarts/core";
import { useRepo } from "../../lib/repo-context";
import { useAgents, useActivity, useChanges, useEvents, useLeases, useTasks } from "../../lib/api/queries";
import { relativeTime, scopeLabel, shortId, toMs } from "../../lib/format";
import { useTheme } from "../../lib/theme";
import type { CoordinatorEvent } from "../../lib/api/types";
import { PageHeader } from "../../components/ui/PageHeader";
import { StatCard } from "../../components/ui/StatCard";
import { SectionCard } from "../../components/ui/SectionCard";
import { ViewAllLink } from "../../components/ui/ViewAllLink";
import { SkeletonBlock, SkeletonStatCard, SkeletonTable } from "../../components/ui/Skeleton";
import { routes } from "../../components/layout/nav";
import { AsyncBoundary } from "../../components/ui/AsyncBoundary";
import { EventBadge, ActivityBadge, StatusBadge } from "../../components/ui/StatusBadge";
import { EChart } from "../../components/charts/EChart";
import { QuickActions } from "./QuickActions";

const GRANTED = "#22c55e";
const DENIED = "#ff5e1f";

/** Bucket recent events into fixed windows so the bar chart reads as a pulse. */
function activitySeries(events: CoordinatorEvent[], buckets = 12, spanMs = 60_000) {
  const now = Date.now();
  const start = now - spanMs;
  const width = spanMs / buckets;
  const counts = new Array<number>(buckets).fill(0);
  for (const e of events) {
    if (e.createdAt < start) continue;
    const i = Math.min(buckets - 1, Math.floor((e.createdAt - start) / width));
    counts[i] += 1;
  }
  const labels = counts.map((_, i) => {
    const t = new Date(start + i * width);
    return `${String(t.getMinutes()).padStart(2, "0")}:${String(t.getSeconds()).padStart(2, "0")}`;
  });
  return { labels, counts };
}

export function OverviewPage() {
  const { repo, repos } = useRepo();
  const leases = useLeases(repo);
  const events = useEvents(repo, 100);
  const activity = useActivity(repo, 40);
  const tasks = useTasks();
  const changes = useChanges(repo);
  const agents = useAgents();
  const { resolved } = useTheme();

  const activeLeases = leases.data?.leases ?? [];
  const stats = leases.data?.stats ?? { active: 0, granted: 0, denied: 0, expired: 0 };
  const eventList = events.data?.events ?? [];
  const activityList = activity.data ?? [];
  const dark = resolved === "dark";
  // First paint renders skeletons shaped like the real layout (stat grid + panels).
  const loading = leases.isLoading && leases.data === undefined;

  const ink = {
    axis: dark ? "#2b2b2b" : "#e6e6e6",
    label: dark ? "#a3a3a3" : "#737373",
    surface: dark ? "#1c1c1c" : "#ffffff",
    muted: dark ? "#3a3a3a" : "#e5e5e5",
  };

  const decisionOption = useMemo<EChartsCoreOption>(() => {
    const total = stats.granted + stats.denied + stats.expired;
    const data =
      total > 0
        ? [
            { name: "Granted", value: stats.granted, itemStyle: { color: GRANTED } },
            { name: "Denied", value: stats.denied, itemStyle: { color: DENIED } },
            { name: "Expired", value: stats.expired, itemStyle: { color: ink.muted } },
          ]
        : [{ name: "No decisions yet", value: 1, itemStyle: { color: ink.muted } }];
    return {
      tooltip: { trigger: "item", show: total > 0 },
      legend: {
        show: total > 0,
        bottom: 0,
        icon: "circle",
        itemWidth: 8,
        itemHeight: 8,
        textStyle: { color: ink.label },
      },
      series: [
        {
          type: "pie",
          radius: ["58%", "82%"],
          center: ["50%", "44%"],
          avoidLabelOverlap: true,
          label: { show: false },
          labelLine: { show: false },
          itemStyle: { borderColor: ink.surface, borderWidth: 2 },
          data,
        },
      ],
    };
  }, [stats.granted, stats.denied, stats.expired, ink.label, ink.muted, ink.surface]);

  const activityOption = useMemo<EChartsCoreOption>(() => {
    const { labels, counts } = activitySeries(eventList);
    return {
      tooltip: { trigger: "axis" },
      grid: { left: 6, right: 10, top: 14, bottom: 2, containLabel: true },
      xAxis: {
        type: "category",
        data: labels,
        axisLine: { lineStyle: { color: ink.axis } },
        axisTick: { show: false },
        axisLabel: { color: ink.label, fontSize: 10, interval: 3 },
      },
      yAxis: {
        type: "value",
        minInterval: 1,
        splitLine: { lineStyle: { color: ink.axis } },
        axisLabel: { color: ink.label, fontSize: 10 },
      },
      series: [
        {
          type: "bar",
          data: counts,
          barMaxWidth: 16,
          itemStyle: { color: DENIED, borderRadius: [3, 3, 0, 0] },
        },
      ],
    };
  }, [eventList, ink.axis, ink.label]);

  return (
    <>
      <PageHeader
        title="Overview"
        description={
          repo
            ? `Live coordination state for ${repo}.`
            : "Live coordination state across the fleet."
        }
      />

      <QuickActions />

      {loading ? (
        <Grid variant="4up" gap="base">
          <SkeletonStatCard />
          <SkeletonStatCard />
          <SkeletonStatCard />
          <SkeletonStatCard />
        </Grid>
      ) : repo ? (
        <Grid variant="4up" gap="base">
          <StatCard
            label="Active leases"
            value={leases.data?.activeCount ?? "—"}
            hint="Exclusive scope holds"
            icon={<PulseIcon size={18} />}
          />
          <StatCard
            label="Conflicts prevented"
            value={leases.data?.conflicted ?? "—"}
            hint="Overlapping work denied"
            icon={<ShieldCheckIcon size={18} />}
          />
          <StatCard
            label="Agents"
            value={agents.data?.length ?? "—"}
            hint="Registered actors"
            icon={<UsersThreeIcon size={18} />}
          />
          <StatCard
            label="Open changes"
            value={changes.data?.length ?? "—"}
            hint={`${tasks.data?.length ?? 0} task(s) tracked`}
            icon={<GitPullRequestIcon size={18} />}
          />
        </Grid>
      ) : (
        // "All repositories": fleet-wide numbers that need no single repo.
        <Grid variant="4up" gap="base">
          <StatCard
            label="Repositories"
            value={repos.length}
            hint="All repositories"
            icon={<GitPullRequestIcon size={18} />}
          />
          <StatCard
            label="Agents"
            value={agents.data?.length ?? "—"}
            hint="Registered actors"
            icon={<UsersThreeIcon size={18} />}
          />
          <StatCard
            label="Tasks"
            value={tasks.data?.length ?? "—"}
            hint="Across all repos"
            icon={<PulseIcon size={18} />}
          />
          <StatCard
            label="Open changes"
            value={changes.data?.length ?? "—"}
            hint="Across all repos"
            icon={<ShieldCheckIcon size={18} />}
          />
        </Grid>
      )}

      {repo ? (
        <>
          <div className="mt-6 grid gap-6 lg:grid-cols-2">
            <SectionCard
              title="Coordination decisions"
              description="Every lease outcome the coordinator has rendered."
            >
          {loading ? (
            <SkeletonBlock className="h-56 w-full" />
          ) : (
            <EChart option={decisionOption} height={240} ariaLabel="Lease decision outcomes" />
          )}
        </SectionCard>

        <SectionCard
          title="Event activity"
          description="Coordinator events per 5 seconds over the last minute."
        >
          {loading ? (
            <SkeletonBlock className="h-56 w-full" />
          ) : (
            <EChart option={activityOption} height={240} ariaLabel="Events over the last minute" />
          )}
        </SectionCard>
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <SectionCard
          title="Recent coordination events"
          description="What the coordinator just decided."
          contentClassName="p-0"
          actions={<ViewAllLink to={routes.coordination} label="View all" />}
        >
          <AsyncBoundary
            isLoading={events.isLoading}
            isError={events.isError}
            error={events.error}
            isEmpty={!!events.data && eventList.length === 0}
            emptyTitle="No events yet"
            emptyDescription="Lease activity for this repository will appear here."
            onRetry={() => events.refetch()}
            skeleton={<SkeletonTable rows={6} cols={3} />}
          >
            <div className="overflow-x-auto">
              <Table>
              <Table.Header>
                <Table.Row>
                  <Table.Head>Event</Table.Head>
                  <Table.Head>Agent</Table.Head>
                  <Table.Head>When</Table.Head>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {eventList.slice(0, 8).map((e) => (
                  <Table.Row key={e.seq}>
                    <Table.Cell>
                      <EventBadge type={e.type} />
                    </Table.Cell>
                    <Table.Cell>
                      <span className="font-mono text-xs text-kumo-subtle">
                        {e.agentId ? shortId(e.agentId) : "—"}
                      </span>
                    </Table.Cell>
                    <Table.Cell>
                      <span className="text-sm text-kumo-subtle">{relativeTime(e.createdAt)}</span>
                    </Table.Cell>
                  </Table.Row>
                ))}
              </Table.Body>

              </Table>
            </div>
          </AsyncBoundary>
        </SectionCard>

        <SectionCard
          title="Active leases"
          description="Scopes currently held exclusively."
          contentClassName="p-0"
          actions={<ViewAllLink to={routes.coordination} label="View all" />}
        >
          <AsyncBoundary
            isLoading={leases.isLoading}
            isError={leases.isError}
            error={leases.error}
            isEmpty={activeLeases.length === 0}
            emptyTitle="No active leases"
            emptyDescription="Agents will appear here as they claim scopes."
            onRetry={() => leases.refetch()}
            skeleton={<SkeletonTable rows={6} cols={3} />}
          >
            <div className="overflow-x-auto">
              <Table>
              <Table.Header>
                <Table.Row>
                  <Table.Head>Agent</Table.Head>
                  <Table.Head>Scope</Table.Head>
                  <Table.Head>Expires</Table.Head>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {activeLeases.map((l) => (
                  <Table.Row key={l.id}>
                    <Table.Cell>
                      <span className="font-mono text-xs">{shortId(l.agentId)}</span>
                    </Table.Cell>
                    <Table.Cell>
                      <Text variant="secondary" size="sm">
                        {scopeLabel(l.scope)}
                      </Text>
                    </Table.Cell>
                    <Table.Cell>
                      <span className="text-sm text-kumo-subtle">
                        {relativeTime(l.expiresAt)}
                      </span>
                    </Table.Cell>
                  </Table.Row>
                ))}
              </Table.Body>

              </Table>
            </div>
          </AsyncBoundary>
        </SectionCard>
      </div>

      <div className="mt-6">
        <SectionCard
          title="Work activity"
          description="What agents are doing right now — the steps under coordination."
          contentClassName="p-0"
        >
          <AsyncBoundary
            isLoading={activity.isLoading}
            isError={activity.isError}
            error={activity.error}
            isEmpty={!!activity.data && activityList.length === 0}
            emptyTitle="No work reported yet"
            emptyDescription="Activity appears here as agents report their progress."
            onRetry={() => activity.refetch()}
            skeleton={<SkeletonTable rows={6} cols={4} />}
          >
            <div className="overflow-x-auto">
              <Table>
              <Table.Header>
                <Table.Row>
                  <Table.Head>Agent</Table.Head>
                  <Table.Head>Step</Table.Head>
                  <Table.Head>Activity</Table.Head>
                  <Table.Head>When</Table.Head>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {activityList.slice(0, 12).map((a) => (
                  <Table.Row key={a.id}>
                    <Table.Cell>
                      <span className="font-mono text-xs text-kumo-subtle">
                        {a.agentId ? shortId(a.agentId) : "—"}
                      </span>
                    </Table.Cell>
                    <Table.Cell>
                      <ActivityBadge type={a.type} />
                    </Table.Cell>
                    <Table.Cell>
                      {/* Clamp long coordination notes to one line with the
                          full text on hover; capped width so the message can
                          never stretch the whole table. */}
                      <div className="w-96 max-w-full">
                        <Text size="sm" truncate title={a.message ?? a.changeId ?? undefined}>
                          {a.message ?? a.changeId ?? "—"}
                        </Text>
                      </div>
                    </Table.Cell>
                    <Table.Cell>
                      <span className="text-sm text-kumo-subtle">{relativeTime(a.createdAt)}</span>
                    </Table.Cell>
                  </Table.Row>
                ))}
              </Table.Body>

              </Table>
            </div>
          </AsyncBoundary>
        </SectionCard>
          </div>
        </>
      ) : (
        // "All repositories": the coordination panels are per-repo by design
        // (leases, decisions, and activity live on a per-repo coordinator), so
        // show the fleet-wide picture that needs no single repo.
        <div className="mt-6 grid gap-6 lg:grid-cols-2">
          <SectionCard
            title="Recent changes"
            description="Latest proposed edits across every repository."
            contentClassName="p-0"
            actions={<ViewAllLink to={routes.changes} label="View all" />}
          >
            {(changes.data ?? []).length === 0 ? (
              <div className="p-6">
                <Text variant="secondary" size="sm">
                  No changes yet. Declare one from the Changes page or via MCP.
                </Text>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <Table>
                <Table.Header>
                  <Table.Row>
                    <Table.Head>Intent</Table.Head>
                    <Table.Head>Repo</Table.Head>
                    <Table.Head>Status</Table.Head>
                    <Table.Head>When</Table.Head>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {(changes.data ?? []).slice(0, 8).map((c) => (
                    <Table.Row key={c.id}>
                      <Table.Cell>
                        <div className="w-[16rem]">
                          <Text size="sm" truncate title={c.intent}>
                            {c.intent}
                          </Text>
                        </div>
                      </Table.Cell>
                      <Table.Cell>
                        <Text variant="secondary" size="sm">
                          {c.repoName}
                        </Text>
                      </Table.Cell>
                      <Table.Cell>
                        <StatusBadge status={c.status} />
                      </Table.Cell>
                      <Table.Cell>
                        <span className="text-sm text-kumo-subtle">
                          {relativeTime(toMs(c.createdAt))}
                        </span>
                      </Table.Cell>
                    </Table.Row>
                  ))}
                </Table.Body>

                </Table>
              </div>
            )}
          </SectionCard>

          <SectionCard
            title="Live coordination is per repository"
            description="Leases, coordinator decisions, and work activity are scoped to one repo at a time."
          >
            <Text variant="secondary" size="sm">
              Pick a repository in the top bar to watch its active leases, conflicts, event stream,
              and live agent steps. Tasks, agents, changes, and runs stay fleet-wide on their own
              pages.
            </Text>
          </SectionCard>
        </div>
      )}
    </>
  );
}
