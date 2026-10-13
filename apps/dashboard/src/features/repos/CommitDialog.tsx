import { Badge, Button, Dialog, Text } from "@cloudflare/kumo";
import { DialogHeader } from "../../components/ui/DialogHeader";
import { FileIcon, GitCommitIcon } from "@phosphor-icons/react";
import type { BadgeVariant } from "@cloudflare/kumo";
import { useRepoCommit } from "../../lib/api/queries";
import { relativeTime, shortId } from "../../lib/format";
import type { RepoChangeStatus } from "../../lib/api/types";
import { AsyncBoundary } from "../../components/ui/AsyncBoundary";
import { SkeletonTable } from "../../components/ui/Skeleton";

const STATUS_VARIANT: Record<RepoChangeStatus, BadgeVariant> = {
  added: "success",
  removed: "error",
  modified: "warning",
};

const STATUS_LABEL: Record<RepoChangeStatus, string> = {
  added: "A",
  removed: "D",
  modified: "M",
};

interface Props {
  repo: string;
  hash: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Open a changed file at this commit (the parent sets the ref + file). */
  onSelectFile?: (path: string) => void;
}

/**
 * Commit detail — the metadata for one commit plus the file-level name-status
 * diff against its first parent. This is the "what changed in this commit"
 * view; the diff is computed server-side from the two Git trees.
 */
export function CommitDialog({ repo, hash, open, onOpenChange, onSelectFile }: Props) {
  const commit = useRepoCommit(repo, open ? hash : null);
  const data = commit.data;

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog size="lg" className="p-6">
        <DialogHeader
          title="Commit"
          description={data ? data.commit.message : "The files this commit changed."}
        />

        {data ? (
          <div className="mt-4 space-y-4">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
              <span className="inline-flex items-center gap-1.5">
                <GitCommitIcon size={15} className="text-kumo-subtle" aria-hidden />
                <span className="font-mono text-xs">{shortId(data.commit.hash)}</span>
              </span>
              <Text variant="secondary" size="sm">
                {data.commit.author.name}
              </Text>
              <Text variant="secondary" size="sm">
                {relativeTime(data.commit.committedAt * 1000)}
              </Text>
              {data.parent ? (
                <Text variant="secondary" size="sm">
                  parent <span className="font-mono">{shortId(data.parent)}</span>
                </Text>
              ) : (
                <Badge variant="secondary">root commit</Badge>
              )}
            </div>

            <div className="rounded-lg border border-kumo-hairline">
              <div className="flex items-center justify-between border-b border-kumo-hairline px-3 py-2">
                <Text variant="secondary" size="sm">
                  {data.changes.length} changed file{data.changes.length === 1 ? "" : "s"}
                </Text>
              </div>
              <AsyncBoundary
                isLoading={commit.isLoading}
                isError={commit.isError}
                error={commit.error}
                isEmpty={data.changes.length === 0}
                emptyTitle="No file changes"
                emptyDescription="This commit did not change any files."
                onRetry={() => commit.refetch()}
                skeleton={<SkeletonTable rows={4} cols={2} />}
              >
                <ul className="max-h-[22rem] overflow-auto py-1">
                  {data.changes.map((change) => (
                    <li key={change.path}>
                      <button
                        type="button"
                        onClick={() => onSelectFile?.(change.path)}
                        disabled={!onSelectFile}
                        className="flex w-full min-w-0 items-center gap-2 px-3 py-1.5 text-left enabled:hover:bg-kumo-tint disabled:cursor-default"
                      >
                        <Badge variant={STATUS_VARIANT[change.status]}>
                          {STATUS_LABEL[change.status]}
                        </Badge>
                        <FileIcon size={15} weight="duotone" className="shrink-0 text-kumo-subtle" />
                        <span className="truncate font-mono text-xs">{change.path}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </AsyncBoundary>
            </div>
          </div>
        ) : (
          <div className="mt-4">
            <AsyncBoundary
              isLoading={commit.isLoading}
              isError={commit.isError}
              error={commit.error}
              onRetry={() => commit.refetch()}
              skeleton={<SkeletonTable rows={4} cols={2} />}
            >
              {null}
            </AsyncBoundary>
          </div>
        )}

        <div className="mt-6 flex justify-end">
          <Dialog.Close
            render={(p) => (
              <Button variant="secondary" {...p}>
                Close
              </Button>
            )}
          />
        </div>
      </Dialog>
    </Dialog.Root>
  );
}
