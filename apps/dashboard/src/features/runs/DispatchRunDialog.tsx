import { useEffect, useState } from "react";
import { Banner, Button, Dialog, Field, Input, Select, Text } from "@cloudflare/kumo";
import { DialogHeader } from "../../components/ui/DialogHeader";
import { RocketLaunchIcon } from "@phosphor-icons/react";
import { useDispatchTask } from "../../lib/api/mutations";
import { useTasks } from "../../lib/api/queries";
import { useSession } from "../../lib/session";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Preselect a task (used from the task list). */
  taskId?: string;
}

/**
 * Dispatch a task to the managed runner. This is the action that turns an
 * assigned task into an executing run: a Queue admission, a durable Workflow,
 * and a sandbox that declares a lease, edits, pushes, validates, and merges.
 */
export function DispatchRunDialog({ open, onOpenChange, taskId }: Props) {
  const { user } = useSession();
  const tasks = useTasks();
  const dispatch = useDispatchTask();

  const [selected, setSelected] = useState(taskId ?? "");
  const [paths, setPaths] = useState("");
  const [intent, setIntent] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  // The dialog stays mounted between opens, so the preselect must refresh
  // every time it opens — not just on the first mount.
  useEffect(() => {
    if (open) setSelected(taskId ?? "");
  }, [open, taskId]);

  const taskOptions = (tasks.data ?? []).map((t) => ({
    label: `${t.goal.slice(0, 72)}${t.goal.length > 72 ? "…" : ""} (${t.status})`,
    value: t.id,
  }));

  function reset() {
    setSelected(taskId ?? "");
    setPaths("");
    setIntent("");
    setError(null);
    setDone(false);
    dispatch.reset();
  }

  async function submit() {
    setError(null);
    const scopePaths = paths
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean);
    // Blank = the explicit whole-repo claim ("/"): an exclusive lease on
    // everything, which is what a scaffold run needs. Narrow prefixes still
    // coordinate best — two runs can only run side by side on disjoint paths.
    if (!scopePaths.length) scopePaths.push("/");
    try {
      await dispatch.mutateAsync({
        taskId: selected,
        paths: scopePaths,
        intent: intent.trim() || undefined,
      });
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not dispatch task");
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
          title="Dispatch task"
          description="Run a task in a sandbox: declare a scoped lease, edit, push, validate, and merge."
        />

        {!user ? (
          <div className="mt-4">
            <Banner
              variant="secondary"
              title="Sign in required"
              description="Sign in from the top bar to dispatch tasks."
            />
          </div>
        ) : done ? (
          <div className="mt-4">
            <Text size="sm">
              Dispatched. The run is queued and will appear in the runs list as it executes.
            </Text>
          </div>
        ) : (
          <form
            className="mt-4 flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <Field label="Task" required>
              <Select
                hideLabel
                className="w-full min-w-0"
                items={taskOptions}
                value={selected}
                onValueChange={(v) => setSelected(String(v ?? ""))}
              />
            </Field>
            <Field
              label="Scope paths"
              description="Comma-separated prefixes the run may touch (e.g. src/api, docs). Blank or / = whole repo — an exclusive lease on everything, for scaffolds."
            >
              <Input
                aria-label="Scope paths"
                value={paths}
                onChange={(e) => setPaths(e.target.value)}
                placeholder="src/api, docs — or blank for whole repo"
                autoComplete="off"
              />
            </Field>
            <Field label="Intent" description="Overrides the goal in the declared scope.">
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
              disabled={!user || !selected}
              icon={RocketLaunchIcon}
              className="w-full justify-center"
            >
              Dispatch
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
                {done ? "Done" : "Cancel"}
              </Button>
            )}
          />
        </div>
      </Dialog>
    </Dialog.Root>
  );
}
