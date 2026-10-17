import { useState } from "react";
import {
  Button,
  ClipboardText,
  Code,
  CodeBlock,
  Collapsible,
  Dialog,
  Field,
  Input,
  Select,
  Table,
  Text,
} from "@cloudflare/kumo";
import { DialogHeader } from "../../components/ui/DialogHeader";
import { PlusIcon } from "@phosphor-icons/react";
import { Link } from "react-router-dom";
import { useRepo } from "../../lib/repo-context";
import { useChanges, useChangeReviews } from "../../lib/api/queries";
import {
  useMintChangeToken,
  usePromoteChange,
  usePushChange,
  useReleaseChange,
  useRequestReview,
  useRespondReview,
} from "../../lib/api/mutations";
import { relativeTime, scopeLabel, shortId, toMs } from "../../lib/format";
import { usePaged } from "../../lib/usePaged";
import type { Change, PushValidation, ReviewSignals } from "../../lib/api/types";
import { PageHeader } from "../../components/ui/PageHeader";
import { SectionCard } from "../../components/ui/SectionCard";
import { repoDetailPath } from "../../components/layout/nav";
import { AsyncBoundary } from "../../components/ui/AsyncBoundary";
import { TablePagination } from "../../components/ui/TablePagination";
import { StatusBadge } from "../../components/ui/StatusBadge";
import { SkeletonTable } from "../../components/ui/Skeleton";
import { DeclareChangeDialog } from "./DeclareChangeDialog";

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

/** Terminal states can't be pushed, promoted, or released any further. */
const TERMINAL = new Set(["merged", "abandoned"]);

export function ChangesPage() {
  const { repo } = useRepo();
  const [status, setStatus] = useState("all");
  const changes = useChanges(repo, status === "all" ? undefined : status);
  const [selected, setSelected] = useState<Change | null>(null);
  const [declareOpen, setDeclareOpen] = useState(false);

  const list = changes.data ?? [];
  const pages = usePaged(list);

  return (
    <>
      <PageHeader
        title="Changes"
        description="Proposed edits, their declared scope, and their lifecycle state."
        actions={
          <Button size="sm" icon={PlusIcon} onClick={() => setDeclareOpen(true)}>
            Declare change
          </Button>
        }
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
              className="w-full min-w-0"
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
          skeleton={<SkeletonTable rows={6} cols={7} />}
        >
          <div className="overflow-x-auto">
            <Table>
            <Table.Header>
              <Table.Row>
                <Table.Head>Intent</Table.Head>
                <Table.Head>Repo</Table.Head>
                <Table.Head>Agent</Table.Head>
                <Table.Head>Scope</Table.Head>
                <Table.Head>Fork</Table.Head>
                <Table.Head>Status</Table.Head>
                <Table.Head>Created</Table.Head>
                <Table.Head> </Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {pages.slice.map((c) => (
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
                    {c.forkRepo ? (
                      <Link
                        to={repoDetailPath(c.forkRepo)}
                        title={c.forkRepo}
                        className="font-mono text-xs text-kumo-subtle underline-offset-2 hover:underline"
                      >
                        {c.forkRepo.slice(0, 16)}…
                      </Link>
                    ) : (
                      <span className="text-sm text-kumo-subtle">—</span>
                    )}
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
          </div>
          <TablePagination {...pages} />
        </AsyncBoundary>
      </SectionCard>

      <Dialog.Root
        open={selected !== null}
        onOpenChange={(open) => {
          if (!open) setSelected(null);
        }}
      >
        <Dialog size="lg" className="p-6 max-h-[85vh] overflow-y-auto">
          {selected ? <ChangeDetail key={selected.id} change={selected} /> : null}
        </Dialog>
      </Dialog.Root>

      <DeclareChangeDialog open={declareOpen} onOpenChange={setDeclareOpen} />
    </>
  );
}

/**
 * The change lifecycle, drivable from the console: record a pushed head (which
 * runs the tier-0 review), promote to merge, mint the lease-scoped write token,
 * or release the lease. The server enforces every gate — this just surfaces the
 * verdicts and the 409s.
 */
function ChangeDetail({ change }: { change: Change }) {
  const mintToken = useMintChangeToken();
  const release = useReleaseChange();
  const promote = usePromoteChange();
  const push = usePushChange();

  const [head, setHead] = useState("");
  const [token, setToken] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [verdict, setVerdict] = useState<{
    validation: PushValidation;
    signals: ReviewSignals;
  } | null>(null);

  const active = !TERMINAL.has(change.status);

  async function run(fn: () => Promise<string>): Promise<void> {
    setError(null);
    setMessage(null);
    try {
      setMessage(await fn());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Action failed");
    }
  }

  return (
    <>
      <DialogHeader
        title={change.intent}
        description={
          <span className="block">
            Change <Code code={shortId(change.id)} /> · {change.repoName} · branch{" "}
            <Code code={change.branch} />
            {change.forkRepo ? (
              <>
                {" · fork "}
                <Link
                  to={repoDetailPath(change.forkRepo)}
                  className="font-mono underline-offset-2 hover:underline"
                >
                  <Code code={change.forkRepo} />
                </Link>
              </>
            ) : null}
          </span>
        }
      />

      <div className="mt-4 space-y-4">
        <Collapsible.Root defaultOpen>
          <Collapsible.DefaultTrigger>Declared scope</Collapsible.DefaultTrigger>
          <Collapsible.DefaultPanel>
            <CodeBlock code={JSON.stringify(change.scope, null, 2)} lang="jsonc" />
          </Collapsible.DefaultPanel>
        </Collapsible.Root>

        <ReviewPanel change={change} />

        {change.headCommit ? (
          <div>
            <Text variant="secondary" size="sm">
              Head commit
            </Text>
            <div className="mt-1">
              <ClipboardText text={change.headCommit} size="sm" />
            </div>
          </div>
        ) : null}

        <div className="flex items-center gap-3">
          <StatusBadge status={change.status} />
          <Text variant="secondary" size="sm">
            declared {relativeTime(toMs(change.createdAt))}
          </Text>
        </div>

        {active ? (
          <div className="space-y-3 rounded-lg border border-kumo-hairline p-3">
            <Text size="sm" bold>
              Actions
            </Text>

            <form
              className="flex items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void run(async () => {
                  const res = await push.mutateAsync({
                    id: change.id,
                    repo: change.repoName,
                    headCommit: head.trim(),
                  });
                  setVerdict({ validation: res.validation, signals: res.review.signals });
                  return `Head recorded — tier-0 review: ${res.review.verdict}`;
                });
              }}
            >
              <div className="flex-1">
                <Field
                  label="Push head commit"
                  description="Full SHA that already exists in the repo."
                >
                  <Input
                    aria-label="Push head commit"
                    value={head}
                    onChange={(e) => setHead(e.target.value)}
                    placeholder="40-char commit SHA"
                    autoComplete="off"
                  />
                </Field>
              </div>
              <Button
                type="submit"
                size="sm"
                loading={push.isPending}
                disabled={!head.trim()}
              >
                Push
              </Button>
            </form>

            {verdict ? (
              <div className="rounded-md bg-kumo-recessed p-2 text-xs text-kumo-subtle">
                <span className="font-medium text-kumo-strong">
                  Changed {verdict.validation.changedPaths.length} · in scope{" "}
                  {verdict.validation.inScope.length} · out {verdict.validation.outOfScope.length}
                </span>
                {verdict.validation.outOfScope.length > 0 ? (
                  <span className="mt-1 block font-mono">
                    out: {verdict.validation.outOfScope.join(", ")}
                  </span>
                ) : null}
              </div>
            ) : null}

            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="secondary"
                loading={mintToken.isPending}
                onClick={() =>
                  void run(async () => {
                    const res = await mintToken.mutateAsync(change.id);
                    setToken(res.token);
                    return `Lease token minted (expires ${res.expiresAt}).`;
                  })
                }
              >
                Mint lease token
              </Button>
              <Button
                size="sm"
                variant="secondary"
                loading={release.isPending}
                onClick={() =>
                  void run(async () => {
                    await release.mutateAsync({ id: change.id, repo: change.repoName });
                    return "Lease released.";
                  })
                }
              >
                Release lease
              </Button>
              <Button
                size="sm"
                loading={promote.isPending}
                onClick={() =>
                  void run(async () => {
                    const res = await promote.mutateAsync({
                      id: change.id,
                      repo: change.repoName,
                    });
                    return res.mergeCommit
                      ? `Merged as ${res.mergeCommit.slice(0, 12)}.`
                      : "Promoted.";
                  })
                }
              >
                Promote
              </Button>
            </div>

            {token ? (
              <div>
                <Text variant="secondary" size="sm">
                  Lease write token (shown once)
                </Text>
                <div className="mt-1">
                  <ClipboardText text={token} size="sm" />
                </div>
              </div>
            ) : null}

            {message ? (
              <Text variant="secondary" size="sm">
                {message}
              </Text>
            ) : null}
            {error ? (
              <Text variant="error" size="sm">
                {error}
              </Text>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="mt-6 flex justify-end">
        <Dialog.Close render={(p) => <Button {...p}>Close</Button>} />
      </div>
    </>
  );
}

/**
 * Second-party review (Phase 3): the list of review requests on this change,
 * who responded, and with which verdict — plus the actions to request a review
 * and to approve/reject a pending one. Self-review is rejected server-side
 * (the author can never respond to their own change), so an approval here is
 * always another identity's judgement. A tier-1 promote requires one.
 */
function ReviewPanel({ change }: { change: Change }) {
  const reviews = useChangeReviews(change.id);
  const requestReview = useRequestReview();
  const respondReview = useRespondReview();

  const [requestedFrom, setRequestedFrom] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const list = reviews.data ?? [];

  async function run(fn: () => Promise<string>): Promise<void> {
    setError(null);
    setMessage(null);
    try {
      setMessage(await fn());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Action failed");
    }
  }

  return (
    <div className="space-y-3 rounded-lg border border-kumo-hairline p-3">
      <div className="flex items-center justify-between">
        <Text size="sm" bold>
          Second-party review
        </Text>
        <Text variant="secondary" size="sm">
          {list.filter((r) => r.status === "pending").length} pending
        </Text>
      </div>

      <Text variant="secondary" size="sm">
        A tier-1 change needs an approval from a <em>different</em> identity before it can be
        promoted — self-review is rejected.
      </Text>

      {list.length > 0 ? (
        <ul className="space-y-2">
          {list.map((r) => (
            <li
              key={r.id}
              className="flex flex-wrap items-center gap-2 rounded-md bg-kumo-recessed px-2 py-1.5"
            >
              <StatusBadge status={r.status} />
              <Text size="sm">
                by <Code code={shortId(r.requestedBy)} />
                {r.requestedFrom ? (
                  <>
                    {" → "}
                    <Code code={shortId(r.requestedFrom)} />
                  </>
                ) : (
                  " (open)"
                )}
              </Text>
              {r.respondedBy ? (
                <Text variant="secondary" size="sm">
                  reviewed by <Code code={shortId(r.respondedBy)} />
                </Text>
              ) : null}
              {r.reason ? (
                <Text variant="secondary" size="sm">
                  — “{r.reason}”
                </Text>
              ) : null}
              {r.status === "pending" ? (
                <span className="ml-auto flex gap-1.5">
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={respondReview.isPending}
                    onClick={() =>
                      void run(async () => {
                        await respondReview.mutateAsync({
                          requestId: r.id,
                          changeId: change.id,
                          verdict: "approved",
                          reason: reason.trim() || undefined,
                        });
                        return "Approved.";
                      })
                    }
                  >
                    Approve
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={respondReview.isPending}
                    onClick={() =>
                      void run(async () => {
                        await respondReview.mutateAsync({
                          requestId: r.id,
                          changeId: change.id,
                          verdict: "rejected",
                          reason: reason.trim() || undefined,
                        });
                        return "Rejected.";
                      })
                    }
                  >
                    Reject
                  </Button>
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <Text variant="secondary" size="sm">
          No review requests yet.
        </Text>
      )}

      <form
        className="space-y-1"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            await requestReview.mutateAsync({
              changeId: change.id,
              requestedFrom: requestedFrom.trim() || undefined,
            });
            setRequestedFrom("");
            return "Review requested.";
          });
        }}
      >
        <Text size="sm" bold>
          Request review
        </Text>
        <div className="flex items-center gap-2">
          <div className="flex-1">
            <Input
              aria-label="Reviewer agent id"
              value={requestedFrom}
              onChange={(e) => setRequestedFrom(e.target.value)}
              placeholder="Reviewer agent id (optional — empty = open to anyone)"
              autoComplete="off"
            />
          </div>
          <Button type="submit" size="sm" loading={requestReview.isPending}>
            Request
          </Button>
        </div>
      </form>

      <div className="space-y-1">
        <Text size="sm" bold>
          Verdict reason
        </Text>
        <Input
          aria-label="Verdict reason"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="Why? Recorded with the verdict (optional)"
          autoComplete="off"
        />
      </div>

      {message ? (
        <Text variant="secondary" size="sm">
          {message}
        </Text>
      ) : null}
      {error ? (
        <Text variant="error" size="sm">
          {error}
        </Text>
      ) : null}
    </div>
  );
}
