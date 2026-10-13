import { useState } from "react";
import { Meter, Table, Tabs, Text } from "@cloudflare/kumo";
import { useRepo } from "../../lib/repo-context";
import { useEvents, useLeases } from "../../lib/api/queries";
import { countdown, relativeTime, scopeLabel, shortId } from "../../lib/format";
import { usePaged } from "../../lib/usePaged";
import { PageHeader } from "../../components/ui/PageHeader";
import { SectionCard } from "../../components/ui/SectionCard";
import { AsyncBoundary } from "../../components/ui/AsyncBoundary";
import { TablePagination } from "../../components/ui/TablePagination";
import { EventBadge } from "../../components/ui/StatusBadge";

export function CoordinationPage() {
  const { repo } = useRepo();
  const [tab, setTab] = useState("leases");
  const leases = useLeases(repo);
  const events = useEvents(repo, 50);

  const activeLeases = leases.data?.leases ?? [];
  const allEvents = events.data?.events ?? [];

  const leasePages = usePaged(activeLeases);
  const eventPages = usePaged(allEvents);

  return (
    <>
      <PageHeader
        title="Coordination"
        description={
          repo
            ? `Lease traffic and the event log for ${repo}.`
            : "Select a repository to inspect coordination."
        }
      />

      <SectionCard
        title="Coordinator activity"
        description="Exclusive scopes currently held, and every decision the coordinator made."
        contentClassName="p-0"
        actions={
          <Tabs
            variant="segmented"
            size="sm"
            value={tab}
            onValueChange={setTab}
            tabs={[
              { value: "leases", label: "Active leases" },
              { value: "events", label: "Event stream" },
            ]}
          />
        }
      >
        {tab === "leases" ? (
          <AsyncBoundary
            isLoading={leases.isLoading}
            isError={leases.isError}
            error={leases.error}
            isEmpty={activeLeases.length === 0}
            emptyTitle="No active leases"
            emptyDescription="Nothing is holding an exclusive scope right now."
            onRetry={() => leases.refetch()}
          >
            <Table>
              <Table.Header>
                <Table.Row>
                  <Table.Head>Agent</Table.Head>
                  <Table.Head>Scope</Table.Head>
                  <Table.Head>Change</Table.Head>
                  <Table.Head>TTL</Table.Head>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {leasePages.slice.map((l) => {
                  const duration = Math.max(1, l.expiresAt - l.grantedAt);
                  const remaining = Math.max(0, l.expiresAt - Date.now());
                  return (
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
                        <span className="font-mono text-xs text-kumo-subtle">
                          {shortId(l.changeId)}
                        </span>
                      </Table.Cell>
                      <Table.Cell>
                        <div className="w-40">
                          <Meter
                            min={0}
                            max={duration}
                            value={remaining}
                            label={countdown(l.expiresAt)}
                            showValue
                          />
                        </div>
                      </Table.Cell>
                    </Table.Row>
                  );
                })}
              </Table.Body>
            </Table>
            <TablePagination {...leasePages} />
          </AsyncBoundary>
        ) : (
          <AsyncBoundary
            isLoading={events.isLoading}
            isError={events.isError}
            error={events.error}
            isEmpty={allEvents.length === 0}
            emptyTitle="No events yet"
            emptyDescription="The coordinator has not made any decisions for this repository."
            onRetry={() => events.refetch()}
          >
            <Table>
              <Table.Header>
                <Table.Row>
                  <Table.Head>Seq</Table.Head>
                  <Table.Head>Event</Table.Head>
                  <Table.Head>Agent</Table.Head>
                  <Table.Head>Change</Table.Head>
                  <Table.Head>When</Table.Head>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {eventPages.slice.map((e) => (
                  <Table.Row key={e.seq}>
                    <Table.Cell>
                      <span className="font-mono text-xs text-kumo-subtle">#{e.seq}</span>
                    </Table.Cell>
                    <Table.Cell>
                      <EventBadge type={e.type} />
                    </Table.Cell>
                    <Table.Cell>
                      <span className="font-mono text-xs">
                        {e.agentId ? shortId(e.agentId) : "—"}
                      </span>
                    </Table.Cell>
                    <Table.Cell>
                      <span className="font-mono text-xs text-kumo-subtle">
                        {e.changeId ? shortId(e.changeId) : "—"}
                      </span>
                    </Table.Cell>
                    <Table.Cell>
                      <span className="text-sm text-kumo-subtle">{relativeTime(e.createdAt)}</span>
                    </Table.Cell>
                  </Table.Row>
                ))}
              </Table.Body>
            </Table>
            <TablePagination {...eventPages} />
          </AsyncBoundary>
        )}
      </SectionCard>
    </>
  );
}
