import { useMemo, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { Badge, Banner, Button, Select, Table, Text } from "@cloudflare/kumo";
import { CodeHighlighted } from "@cloudflare/kumo/code";
import {
  ArrowLeftIcon,
  FileIcon,
  FolderIcon,
  GitBranchIcon,
  GitCommitIcon,
  GitForkIcon,
  MagnifyingGlassIcon,
} from "@phosphor-icons/react";
import { routes } from "../../components/layout/nav";
import {
  useRepo,
  useRepoBlob,
  useRepoBranches,
  useRepoEntries,
  useRepoLog,
  useRepoTree,
} from "../../lib/api/queries";
import { relativeTime, shortId } from "../../lib/format";
import { languageForPath } from "../../lib/lang";
import type { RepoBlob, RepoEntry, TreeEntry } from "../../lib/api/types";
import { PageHeader } from "../../components/ui/PageHeader";
import { SectionCard } from "../../components/ui/SectionCard";
import { AsyncBoundary } from "../../components/ui/AsyncBoundary";
import { SkeletonLine, SkeletonTable } from "../../components/ui/Skeleton";
import { CommitDialog } from "./CommitDialog";
import { ClonePanel } from "./ClonePanel";

/** Human-readable byte size for the blob header. */
function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function entryKind(entry: TreeEntry): string {
  return entry.type === "tree" ? "directory" : "file";
}

/**
 * Repo code view — a read-only browser over the Artifacts read surface
 * (tree / blob / history). Navigation lives in the URL (`?path=` for the
 * directory, `?file=` for the open file) so links are shareable and the
 * back button works.
 */
export function RepoDetailPage() {
  const params = useParams();
  const name = params.name ?? "";
  const [search, setSearch] = useSearchParams();

  const path = search.get("path") ?? "";
  const file = search.get("file");
  const ref = search.get("ref") ?? undefined;

  const repo = useRepo(name);
  const tree = useRepoTree(name, path, ref);
  const blob = useRepoBlob(name, file, ref);
  const log = useRepoLog(name);
  const branches = useRepoBranches(name);

  // Branch view state. `ref` is either a branch name or a pinned commit; when
  // it is a commit not reachable as a branch, the picker shows it as a
  // detached "commit" entry, the way `git` reports a detached HEAD.
  const defaultBranch = branches.data?.defaultBranch ?? repo.data?.defaultBranch ?? "main";
  const branchNames = branches.data?.branches.map((b) => b.name) ?? [];
  const pinnedCommit = Boolean(ref && ref !== defaultBranch && !branchNames.includes(ref));
  const currentRef = ref ?? defaultBranch;
  const branchItems = [
    ...(pinnedCommit && ref ? [{ label: `${shortId(ref)} (commit)`, value: ref }] : []),
    ...(branchNames.length ? branchNames : [defaultBranch]).map((b) => ({ label: b, value: b })),
  ];

  // Which commit's diff dialog is open (null = closed).
  const [commitHash, setCommitHash] = useState<string | null>(null);

  // Clone/push hand-off dialog.
  const [cloneOpen, setCloneOpen] = useState(false);

  // Repo-wide file finder. The recursive listing is only fetched once the user
  // starts typing, so browsing a directory never pays for the whole tree.
  const [q, setQ] = useState("");
  const query = q.trim();
  const finder = useRepoEntries(name, query.length > 0);

  const matches = useMemo(() => {
    if (!query) return [] as RepoEntry[];
    const needle = query.toLowerCase();
    return (finder.data?.entries ?? [])
      .filter((e) => e.path.toLowerCase().includes(needle))
      .sort((a, b) => a.path.localeCompare(b.path))
      .slice(0, 100);
  }, [query, finder.data]);

  const entries = tree.data?.entries ?? [];

  // Directories first, then files, each alphabetical.
  const sorted = [...entries].sort((a, b) => {
    const rank = (e: TreeEntry) => (e.type === "tree" ? 0 : 1);
    return rank(a) - rank(b) || a.name.localeCompare(b.name);
  });

  const openDir = (nextPath: string) => {
    const next = new URLSearchParams();
    if (ref) next.set("ref", ref);
    if (nextPath) next.set("path", nextPath);
    setSearch(next);
  };

  const openFile = (nextFile: string) => {
    const next = new URLSearchParams();
    if (ref) next.set("ref", ref);
    if (path) next.set("path", path);
    next.set("file", nextFile);
    setSearch(next);
  };

  const closeFile = () => {
    const next = new URLSearchParams();
    if (ref) next.set("ref", ref);
    if (path) next.set("path", path);
    setSearch(next);
  };

  // Drop the commit pin and browse the default branch again.
  const clearRef = () => {
    const next = new URLSearchParams();
    if (path) next.set("path", path);
    if (file) next.set("file", file);
    setSearch(next);
  };

  // Switch branches from the root of the new branch (path/file may not exist
  // there). The default branch is the unpinned state, so its ref is dropped.
  const selectBranch = (next: string) => {
    const params = new URLSearchParams();
    if (next !== defaultBranch) params.set("ref", next);
    setSearch(params);
  };

  // Jump to a finder result: directories navigate there, files open with the
  // surrounding directory selected so the breadcrumb stays truthful.
  const openResult = (entry: RepoEntry) => {
    setQ("");
    if (entry.type === "tree") {
      openDir(entry.path);
      return;
    }
    const dir = entry.path.includes("/") ? entry.path.slice(0, entry.path.lastIndexOf("/")) : "";
    const next = new URLSearchParams();
    if (ref) next.set("ref", ref);
    if (dir) next.set("path", dir);
    next.set("file", entry.path);
    setSearch(next);
  };

  // Open a file that a commit changed: pin the ref to that commit so the blob
  // reads the historical version, and select its containing directory.
  const openChangedFile = (changedPath: string) => {
    if (!commitHash) return;
    const commit = commitHash;
    setCommitHash(null);
    const dir = changedPath.includes("/")
      ? changedPath.slice(0, changedPath.lastIndexOf("/"))
      : "";
    const next = new URLSearchParams();
    next.set("ref", commit);
    if (dir) next.set("path", dir);
    next.set("file", changedPath);
    setSearch(next);
  };

  const crumbs = path ? path.split("/") : [];

  return (
    <>
      <div className="mb-4">
        <Link
          to={routes.repos}
          className="inline-flex items-center gap-1.5 text-sm text-kumo-subtle hover:text-kumo-strong"
        >
          <ArrowLeftIcon size={14} />
          All repositories
        </Link>
      </div>

      <PageHeader
        title={name}
        description={
          repo.data?.description ?? "Browse the repository at a ref. No clone required."
        }
        actions={
          repo.data ? (
            <div className="flex flex-wrap items-center gap-2">
              <Select
                aria-label="Branch"
                className="w-44 min-w-0"
                items={branchItems}
                value={currentRef}
                onValueChange={(v) => v && selectBranch(String(v))}
                placeholder="Select a branch"
              />
              <Button variant="secondary" icon={GitForkIcon} onClick={() => setCloneOpen(true)}>
                Clone
              </Button>
              {ref ? (
                <>
                  {pinnedCommit ? <Badge variant="warning">at {shortId(ref)}</Badge> : null}
                  <Button variant="secondary" onClick={clearRef}>
                    Back to {defaultBranch}
                  </Button>
                </>
              ) : null}
              <Badge variant={repo.data.readOnly ? "secondary" : "success"}>
                {repo.data.readOnly ? "read-only" : "writable"}
              </Badge>
            </div>
          ) : null
        }
      />

      <div className="grid gap-6 lg:grid-cols-5">
        <div className="space-y-6 lg:col-span-2">
          <SectionCard
            title="Files"
            description={tree.data ? `at ${tree.data.ref}` : undefined}
            contentClassName="p-0"
          >
            <div className="flex items-center gap-2 border-b border-kumo-hairline px-4 py-2">
              <MagnifyingGlassIcon size={15} className="shrink-0 text-kumo-subtle" aria-hidden />
              <input
                type="search"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Find a file across the repo…"
                aria-label="Find a file across the repository"
                className="w-full bg-transparent text-sm text-kumo-strong outline-none placeholder:text-kumo-subtle"
              />
              {query ? (
                <span className="shrink-0 text-xs text-kumo-subtle">
                  {matches.length}
                  {finder.data?.truncated ? "+" : ""}
                </span>
              ) : null}
            </div>

            {query ? (
              <AsyncBoundary
                isLoading={finder.isLoading}
                isError={finder.isError}
                error={finder.error}
                isEmpty={matches.length === 0}
                emptyTitle="No matching paths"
                emptyDescription={`Nothing matched “${query}”.`}
                onRetry={() => finder.refetch()}
                skeleton={<SkeletonTable rows={6} cols={2} />}
              >
                <ul className="max-h-[24rem] overflow-auto py-1">
                  {matches.map((entry) => {
                    const isDir = entry.type === "tree";
                    return (
                      <li key={entry.path}>
                        <button
                          type="button"
                          onClick={() => openResult(entry)}
                          className="flex w-full min-w-0 items-center gap-2 px-4 py-1.5 text-left hover:bg-kumo-tint"
                        >
                          {isDir ? (
                            <FolderIcon size={15} weight="duotone" className="shrink-0" />
                          ) : (
                            <FileIcon size={15} weight="duotone" className="shrink-0" />
                          )}
                          <span className="truncate font-mono text-xs">{entry.path}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </AsyncBoundary>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-1 border-b border-kumo-hairline px-4 py-2">
                  <button
                    type="button"
                    onClick={() => openDir("")}
                    className="rounded px-1.5 py-0.5 font-mono text-xs text-kumo-strong hover:underline"
                  >
                    {name || "root"}
                  </button>
                  {crumbs.map((seg, i) => {
                    const nextPath = crumbs.slice(0, i + 1).join("/");
                    return (
                      <span key={nextPath} className="flex items-center gap-1">
                        <span className="text-kumo-subtle">/</span>
                        <button
                          type="button"
                          onClick={() => openDir(nextPath)}
                          className="rounded px-1.5 py-0.5 font-mono text-xs text-kumo-strong hover:underline"
                        >
                          {seg}
                        </button>
                      </span>
                    );
                  })}
                </div>

                <AsyncBoundary
                  isLoading={tree.isLoading}
                  isError={tree.isError}
                  error={tree.error}
                  isEmpty={sorted.length === 0}
                  emptyTitle="Empty directory"
                  emptyDescription="This directory has no entries at this ref."
                  onRetry={() => tree.refetch()}
                  skeleton={<SkeletonTable rows={6} cols={2} />}
                >
                  <div className="overflow-x-auto">
                    <Table>
                    <Table.Header>
                      <Table.Row>
                        <Table.Head>Name</Table.Head>
                        <Table.Head>Type</Table.Head>
                      </Table.Row>
                    </Table.Header>
                    <Table.Body>
                      {sorted.map((entry) => {
                        const isDir = entry.type === "tree";
                        const selected = entry.path === file;
                        return (
                          <Table.Row
                            key={entry.path}
                            className={selected ? "bg-kumo-tint" : undefined}
                          >
                            <Table.Cell>
                              <button
                                type="button"
                                onClick={() =>
                                  isDir ? openDir(entry.path) : openFile(entry.path)
                                }
                                className="flex min-w-0 items-center gap-2 text-left hover:underline"
                              >
                                {isDir ? (
                                  <FolderIcon size={16} weight="duotone" className="shrink-0" />
                                ) : (
                                  <FileIcon size={16} weight="duotone" className="shrink-0" />
                                )}
                                <span className="truncate font-mono text-xs">{entry.name}</span>
                              </button>
                            </Table.Cell>
                            <Table.Cell>
                              <Text variant="secondary" size="xs">
                                {entryKind(entry)}
                              </Text>
                            </Table.Cell>
                          </Table.Row>
                        );
                      })}
                    </Table.Body>

                    </Table>
                  </div>
                </AsyncBoundary>
              </>
            )}
          </SectionCard>

          <SectionCard
            title="Branches"
            description={
              branches.data
                ? `${branches.data.branches.length} branch(es) — from the git ref advertisement`
                : undefined
            }
            contentClassName="p-0"
          >
            <AsyncBoundary
              isLoading={branches.isLoading}
              isError={branches.isError}
              error={branches.error}
              isEmpty={(branches.data?.branches.length ?? 0) === 0}
              emptyTitle="No branches"
              emptyDescription="This repository has no branches yet."
              onRetry={() => branches.refetch()}
              skeleton={<SkeletonTable rows={3} cols={2} />}
            >
              <ul className="py-1">
                {branches.data?.branches.map((b) => {
                  const active = b.name === currentRef;
                  return (
                    <li key={b.name}>
                      <button
                        type="button"
                        onClick={() => selectBranch(b.name)}
                        title={`Switch to ${b.name}`}
                        className={`flex w-full min-w-0 items-center gap-2 px-4 py-1.5 text-left hover:bg-kumo-tint ${
                          active ? "bg-kumo-tint" : ""
                        }`}
                      >
                        <GitBranchIcon
                          size={15}
                          className="shrink-0 text-kumo-subtle"
                          aria-hidden
                        />
                        <span className="truncate font-mono text-xs">{b.name}</span>
                        {b.name === defaultBranch ? (
                          <Badge variant="secondary">default</Badge>
                        ) : null}
                        <span className="ml-auto shrink-0 font-mono text-xs text-kumo-subtle">
                          {shortId(b.hash)}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </AsyncBoundary>
          </SectionCard>
        </div>

        <div className="space-y-6 lg:col-span-3">
          <SectionCard
            title="File"
            description={file ?? "Select a file to read it here"}
            contentClassName="p-0"
          >
            {!file ? (
              <div className="px-4 py-10 text-center">
                <Text variant="secondary" size="sm">
                  Choose a file from the tree to read its contents.
                </Text>
              </div>
            ) : (
              <AsyncBoundary
                isLoading={blob.isLoading}
                isError={blob.isError}
                error={blob.error}
                onRetry={() => blob.refetch()}
                skeleton={
                  <div className="space-y-3 p-4">
                    <SkeletonLine width={40} height={11} />
                    <SkeletonLine width={100} height={11} />
                    <SkeletonLine width={90} height={11} />
                    <SkeletonLine width={95} height={11} />
                  </div>
                }
              >
                {blob.data ? <BlobView blob={blob.data} /> : null}
              </AsyncBoundary>
            )}
          </SectionCard>

          <SectionCard
            title="History"
            description={
              log.data
                ? `${log.data.commits.length} commit(s) at ${log.data.ref} — select one to see its changes`
                : undefined
            }
            contentClassName="p-0"
          >
            <AsyncBoundary
              isLoading={log.isLoading}
              isError={log.isError}
              error={log.error}
              isEmpty={(log.data?.commits.length ?? 0) === 0}
              emptyTitle="No commits"
              emptyDescription="This repository has no commit history yet."
              onRetry={() => log.refetch()}
              skeleton={<SkeletonTable rows={4} cols={3} />}
            >
              <div className="overflow-x-auto">
                <Table>
                <Table.Header>
                  <Table.Row>
                    <Table.Head>Commit</Table.Head>
                    <Table.Head>Author</Table.Head>
                    <Table.Head>When</Table.Head>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {log.data?.commits.map((c) => (
                    <Table.Row key={c.hash}>
                      <Table.Cell>
                        <button
                          type="button"
                          onClick={() => setCommitHash(c.hash)}
                          title="View this commit's changes"
                          className="flex min-w-0 items-center gap-2 text-left hover:underline"
                        >
                          <GitCommitIcon
                            size={16}
                            className="shrink-0 text-kumo-subtle"
                            aria-hidden
                          />
                          <span className="truncate text-sm">{c.message}</span>
                          <span className="shrink-0 font-mono text-xs text-kumo-subtle">
                            {c.hash.slice(0, 7)}
                          </span>
                        </button>
                      </Table.Cell>
                      <Table.Cell>
                        <Text variant="secondary" size="sm">
                          {c.author.name}
                        </Text>
                      </Table.Cell>
                      <Table.Cell>
                        <span className="text-sm text-kumo-subtle">
                          {relativeTime(c.committedAt * 1000)}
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
      </div>

      <CommitDialog
        repo={name}
        hash={commitHash}
        open={Boolean(commitHash)}
        onOpenChange={(next) => {
          if (!next) setCommitHash(null);
        }}
        onSelectFile={openChangedFile}
      />

      <ClonePanel
        open={cloneOpen}
        onOpenChange={setCloneOpen}
        repo={
          repo.data
            ? {
                name: repo.data.name,
                remote: repo.data.remote,
                defaultBranch,
              }
            : null
        }
      />
    </>
  );
}

/** Blob body — a syntax-highlighted code view, or a notice for binary / oversized files. */
function BlobView({ blob }: { blob: RepoBlob }) {
  const lang = languageForPath(blob.path, blob.mime);
  const lineCount = blob.content ? blob.content.split("\n").length : 0;

  return (
    <div>
      <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 border-b border-kumo-hairline bg-kumo-base px-4 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate font-mono text-xs text-kumo-strong">{blob.path}</span>
          <Badge variant="secondary">{formatBytes(blob.size)}</Badge>
          {!blob.binary && lineCount > 0 ? (
            <Badge variant="secondary">
              {lineCount} {lineCount === 1 ? "line" : "lines"}
            </Badge>
          ) : null}
        </div>
        <span className="font-mono text-xs text-kumo-subtle">{lang ?? blob.mime}</span>
      </div>

      {blob.binary ? (
        <div className="p-4">
          <Banner
            variant="secondary"
            title="Binary file"
            description={`${blob.mime} · ${formatBytes(blob.size)}. Not rendered in the browser.`}
          />
        </div>
      ) : blob.content === null ? (
        <div className="p-4">
          <Banner
            variant="secondary"
            title="File too large to preview"
            description={`${formatBytes(blob.size)} exceeds the inline preview limit.`}
          />
        </div>
      ) : (
        <div className="max-h-[36rem] overflow-auto px-4 py-3">
          <CodeHighlighted
            code={blob.content}
            lang={lang ?? "text"}
            variant="plain"
            showLineNumbers
            showCopyButton
          />
        </div>
      )}
    </div>
  );
}
