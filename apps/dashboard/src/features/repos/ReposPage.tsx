import { useState } from "react";
import { Badge, Banner, Button, Table, Text } from "@cloudflare/kumo";
import { DownloadSimpleIcon, PlusIcon, StackIcon } from "@phosphor-icons/react";
import { Link } from "react-router-dom";
import { useRepos } from "../../lib/api/queries";
import { useSession } from "../../lib/session";
import { relativeTime, toMs } from "../../lib/format";
import { repoDetailPath } from "../../components/layout/nav";
import { usePaged } from "../../lib/usePaged";
import { PageHeader } from "../../components/ui/PageHeader";
import { SectionCard } from "../../components/ui/SectionCard";
import { AsyncBoundary } from "../../components/ui/AsyncBoundary";
import { TablePagination } from "../../components/ui/TablePagination";
import { SkeletonTable } from "../../components/ui/Skeleton";
import { CreateRepoDialog } from "./CreateRepoDialog";
import { ImportRepoDialog } from "./ImportRepoDialog";

export function ReposPage() {
  const repos = useRepos();
  const { user } = useSession();
  const [createOpen, setCreateOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const list = repos.data ?? [];
  const pages = usePaged(list);

  return (
    <>
      <PageHeader
        title="Repositories"
        description="Every repo the fleet coordinates around."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              icon={DownloadSimpleIcon}
              onClick={() => setImportOpen(true)}
            >
              Import
            </Button>
            <Button size="sm" icon={PlusIcon} onClick={() => setCreateOpen(true)}>
              New repository
            </Button>
          </div>
        }
      />

      {!user ? (
        <div className="mb-6">
          <Banner
            variant="secondary"
            icon={<StackIcon size={20} />}
            title="Read-only preview"
            description="You are browsing anonymously. Sign in with a magic link or GitHub to declare tasks and changes, claim leases, and push."
          />
        </div>
      ) : null}

      <SectionCard
        title="Repositories"
        description={`${list.length} repo(s)`}
        contentClassName="p-0"
      >
        <AsyncBoundary
          isLoading={repos.isLoading}
          isError={repos.isError}
          error={repos.error}
          isEmpty={list.length === 0}
          emptyTitle="No repositories"
          emptyDescription="Create a repository to start coordinating agents."
          onRetry={() => repos.refetch()}
          skeleton={<SkeletonTable rows={6} cols={5} />}
        >
          <div className="overflow-x-auto">
            <Table>
            <Table.Header>
              <Table.Row>
                <Table.Head>Name</Table.Head>
                <Table.Head>Default branch</Table.Head>
                <Table.Head>Last push</Table.Head>
                <Table.Head>Access</Table.Head>
                <Table.Head> </Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {pages.slice.map((r) => (
                <Table.Row key={r.name}>
                  <Table.Cell>
                    <Link to={repoDetailPath(r.name)} className="block min-w-0 hover:underline">
                      <Text size="sm" bold>
                        {r.name}
                      </Text>
                      {r.description ? (
                        <Text variant="secondary" size="xs" truncate>
                          {r.description}
                        </Text>
                      ) : null}
                    </Link>
                  </Table.Cell>
                  <Table.Cell>
                    <span className="font-mono text-xs">{r.defaultBranch ?? "main"}</span>
                  </Table.Cell>
                  <Table.Cell>
                    <span className="text-sm text-kumo-subtle">
                      {r.lastPushAt ? relativeTime(toMs(r.lastPushAt)) : "—"}
                    </span>
                  </Table.Cell>
                  <Table.Cell>
                    <Badge variant={r.readOnly ? "secondary" : "success"}>
                      {r.readOnly ? "read-only" : "writable"}
                    </Badge>
                  </Table.Cell>
                  <Table.Cell>
                    <Link
                      to={repoDetailPath(r.name)}
                      className="inline-flex items-center rounded-md border border-kumo-hairline px-2.5 py-1 text-xs text-kumo-strong hover:bg-kumo-tint"
                    >
                      Browse
                    </Link>
                  </Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>

            </Table>
          </div>
          <TablePagination {...pages} />
        </AsyncBoundary>
      </SectionCard>

      <CreateRepoDialog open={createOpen} onOpenChange={setCreateOpen} />
      <ImportRepoDialog open={importOpen} onOpenChange={setImportOpen} />
    </>
  );
}
