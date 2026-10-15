import { useState } from "react";
import { Banner, Button, Dialog, Field, Input, Text } from "@cloudflare/kumo";
import { DialogHeader } from "../../components/ui/DialogHeader";
import { RocketLaunchIcon } from "@phosphor-icons/react";
import { useBatchDispatchTask } from "../../lib/api/mutations";
import { useTasks } from "../../lib/api/queries";
import { useSession } from "../../lib/session";
import { shortId } from "../../lib/format";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The selected task ids to dispatch together. */
  taskIds: string[];
}

/**
 * Fan-out dispatch: run many selected tasks at once. One shared scope in, N
 * independent runs out — each with its own sandbox, lease, change, and
 * review. Calls settle in parallel; the result panel reports per-task
 * success so a partial failure is visible, not silent.
 */
export function BatchDispatchDialog({ open, onOpenChange, taskIds }: Props) {
  const { user } = useSession();
  const tasks = useTasks();
  const dispatch = useBatchDispatchTask();

  const [paths, setPaths] = useState("");
  const [intent, setIntent] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<{ ok: number; failed: string[] } | null>(null);

  const goalById = new Map((tasks.data ?? []).map((t) => [t.id, t.goal]));

  function reset() {
    setPaths("");
    setIntent("");
    setError(null);
    setResults(null);
    dispatch.reset();
  }

  async function submit() {
    setError(null);
    const scopePaths = paths
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean);
    // Blank = the explicit whole-repo claim ("/"). Note: every run in this
    // batch shares ONE scope, so a whole-repo batch serializes itself (the
    // coordinator grants one and denies the rest until it releases).
    if (!scopePaths.length) scopePaths.push("/");
    try {
      const settled = await dispatch.mutateAsync({
        taskIds,
        paths: scopePaths,
        intent: intent.trim() || undefined,
      });
      const failed = settled.flatMap((r, i) =>
        r.status === "rejected"
          ? [
              `${goalById.get(taskIds[i])?.slice(0, 48) ?? shortId(taskIds[i])}: ${
                r.reason instanceof Error ? r.reason.message : "failed"
              }`,
            ]
          : [],
      );
      setResults({ ok: settled.length - failed.length, failed });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not dispatch tasks");
    }
  }

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) reset();
      }}
    >
      <Dialog className="p-6">
        <DialogHeader
          title={`Dispatch ${taskIds.length} task${taskIds.length === 1 ? "" : "s"}`}
          description="One shared scope, one run per task — each in its own sandbox with its own lease and change."
        />

        {!user ? (
          <div className="mt-4">
            <Banner
              variant="secondary"
              title="Sign in required"
              description="Sign in from the top bar to dispatch tasks."
            />
          </div>
        ) : results ? (
          <div className="mt-4 flex flex-col gap-3">
            <Banner
              variant={results.failed.length ? "alert" : "default"}
              title={`Dispatched ${results.ok} of ${taskIds.length}`}
              description={
                results.failed.length
                  ? "Some tasks failed to dispatch. The runs that did start are live in the runs list."
                  : "Every run is queued and will appear in the runs list as it executes."
              }
            />
            {results.failed.length ? (
              <div className="flex flex-col gap-1">
                {results.failed.map((f) => (
                  <Text key={f} variant="error" size="sm">
                    {f}
                  </Text>
                ))}
              </div>
            ) : null}
          </div>
        ) : (
          <form
            className="mt-4 flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <Field label="Tasks" description={`${taskIds.length} selected from the fleet list.`}>
              <div className="max-h-32 overflow-y-auto rounded border border-kumo-hairline p-2">
                {taskIds.map((id) => (
                  <Text key={id} size="sm" truncate title={goalById.get(id) ?? id}>
                    {goalById.get(id) ?? shortId(id)}
                  </Text>
                ))}
              </div>
            </Field>
            <Field
              label="Scope paths"
              description="Comma-separated prefixes every run may touch. Blank or / = whole repo (runs then serialize — one exclusive lease at a time)."
            >
              <Input
                aria-label="Scope paths"
                value={paths}
                onChange={(e) => setPaths(e.target.value)}
                placeholder="src/api, docs — or blank for whole repo"
                autoComplete="off"
              />
            </Field>
            <Field label="Intent" description="Overrides each goal in the declared scope.">
              <Input
                aria-label="Intent"
                value={intent}
                onChange={(e) => setIntent(e.target.value)}
                placeholder="Add a /health endpoint"
                autoComplete="off"
              />
            </Field>
            <Button
              type="submit"
              loading={dispatch.isPending}
              disabled={!user || taskIds.length === 0}
              icon={RocketLaunchIcon}
              className="w-full justify-center"
            >
              Dispatch {taskIds.length} task{taskIds.length === 1 ? "" : "s"}
            </Button>
          </form>
        )}

        {error ? (
          <div className="mt-3">
            <Text variant="error">{error}</Text>
          </div>
        ) : null}

        <div className="mt-6 flex justify-end">
          <Dialog.Close
            render={(p) => (
              <Button variant="secondary" {...p}>
                {results ? "Done" : "Cancel"}
              </Button>
            )}
          />
        </div>
      </Dialog>
    </Dialog.Root>
  );
}
