import { useState } from "react";
import {
  Button,
  ClipboardText,
  Code,
  CodeBlock,
  Collapsible,
  Dialog,
  Select,
  Table,
  Text,
} from "@cloudflare/kumo";
import { useRepo } from "../../lib/repo-context";
import { useChanges } from "../../lib/api/queries";
import { relativeTime, scopeLabel, shortId, toMs } from "../../lib/format";
import { usePaged } from "../../lib/usePaged";
import type { Change } from "../../lib/api/types";
import { PageHeader } from "../../components/ui/PageHeader";
import { SectionCard } from "../../components/ui/SectionCard";
import { AsyncBoundary } from "../../components/ui/AsyncBoundary";
import { TablePagination } from "../../components/ui/TablePagination";
import { StatusBadge } from "../../components/ui/StatusBadge";
import { SkeletonTable } from "../../components/ui/Skeleton";

const STATUS_OPTIONS = [
  { label: "All statuses", value: "all" },
  { label: "Declared", value: "declared" },
  { label: "Leased", value: "leased" },
  { label: "Pushed", value: "pushed" },
  { label: "Validated", value: "validated" },
  { label: "Conflicted", value: "conflicted" },
  { label: "Merged", value: "merged" },
  { label: "Abandoned", value: "abandoned" },
];

export function ChangesPage() {
  const { repo } = useRepo();
  const [status, setStatus] = useState("all");
  const changes = useChanges(repo, status === "all" ? undefined : status);
  const [selected, setSelected] = useState<Change | null>(null);

  const list = changes.data ?? [];
  const pages = usePaged(list);

  return (
    <>
      <PageHeader
        title="Changes"
        description="Proposed edits, their declared scope, and their lifecycle state."
      />

      <SectionCard
        title="Change proposals"
        description={repo ? `Scoped to ${repo}` : "Across every repository"}
        contentClassName="p-0"
        actions={
          <div className="w-48">
            <Select
              label="Status"
              hideLabel
              size="sm"
              items={STATUS_OPTIONS}
              value={status}
              onValueChange={(v) => setStatus(String(v ?? "all"))}
            />
          </div>
        }
      >
        <AsyncBoundary
          isLoading={changes.isLoading}
          isError={changes.isError}
          error={changes.error}
          isEmpty={list.length === 0}
          emptyTitle="No changes"
          emptyDescription="When agents declare changes against this repository they will show up here."
          onRetry={() => changes.refetch()}
          skeleton={<SkeletonTable rows={6} cols={6} />}
        >
          <Table>
            <Table.Header>
              <Table.Row>
                <Table.Head>Intent</Table.Head>
                <Table.Head>Agent</Table.Head>
                <Table.Head>Scope</Table.Head>
                <Table.Head>Status</Table.Head>
                <Table.Head>Created</Table.Head>
                <Table.Head> </Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {pages.slice.map((c) => (
                <Table.Row key={c.id}>
                  <Table.Cell>
                    <Text size="sm" truncate>
                      {c.intent}
                    </Text>
                  </Table.Cell>
                  <Table.Cell>
                    <span className="font-mono text-xs text-kumo-subtle">
                      {shortId(c.agentId)}
                    </span>
                  </Table.Cell>
                  <Table.Cell>
                    <Text variant="secondary" size="sm">
                      {scopeLabel(c.scope)}
                    </Text>
                  </Table.Cell>
                  <Table.Cell>
                    <StatusBadge status={c.status} />
                  </Table.Cell>
                  <Table.Cell>
                    <span className="text-sm text-kumo-subtle">{relativeTime(c.createdAt)}</span>
                  </Table.Cell>
                  <Table.Cell>
                    <Button variant="ghost" size="sm" onClick={() => setSelected(c)}>
                      Details
                    </Button>
                  </Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table>
          <TablePagination {...pages} />
        </AsyncBoundary>
      </SectionCard>

      <Dialog.Root
        open={selected !== null}
        onOpenChange={(open) => {
          if (!open) setSelected(null);
        }}
      >
        <Dialog size="lg" className="p-6">
          {selected ? (
            <>
              <Dialog.Title>{selected.intent}</Dialog.Title>
              <Dialog.Description>
                <span className="block">
                  Change <Code code={shortId(selected.id)} /> · {selected.repoName} · branch{" "}
                  <Code code={selected.branch} />
                </span>
              </Dialog.Description>

              <div className="mt-4 space-y-4">
                <Collapsible.Root defaultOpen>
                  <Collapsible.DefaultTrigger>Declared scope</Collapsible.DefaultTrigger>
                  <Collapsible.DefaultPanel>
                    <CodeBlock code={JSON.stringify(selected.scope, null, 2)} lang="jsonc" />
                  </Collapsible.DefaultPanel>
                </Collapsible.Root>

                {selected.headCommit ? (
                  <div>
                    <Text variant="secondary" size="sm">
                      Head commit
                    </Text>
                    <div className="mt-1">
                      <ClipboardText text={selected.headCommit} size="sm" />
                    </div>
                  </div>
                ) : null}

                <div className="flex items-center gap-3">
                  <StatusBadge status={selected.status} />
                  <Text variant="secondary" size="sm">
                    declared {relativeTime(toMs(selected.createdAt))}
                  </Text>
                </div>
              </div>

              <div className="mt-6 flex justify-end">
                <Dialog.Close render={(p) => <Button {...p}>Close</Button>} />
              </div>
            </>
          ) : null}
        </Dialog>
      </Dialog.Root>
    </>
  );
}
