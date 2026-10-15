import { useEffect, useState } from "react";
import { Banner, Button, Dialog, Field, Select, Text } from "@cloudflare/kumo";
import { DialogHeader } from "../../components/ui/DialogHeader";
import { UserIcon } from "@phosphor-icons/react";
import { useAssignTask } from "../../lib/api/mutations";
import { useAgents, useTasks } from "../../lib/api/queries";
import { useSession } from "../../lib/session";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Preselect a task (used from the task list). */
  taskId?: string;
}

/**
 * Manually assign a task to an agent from the console. The assignee is the
 * identity a managed run executes as: its credential declares the change, holds
 * the lease, and authors the commits.
 */
export function AssignTaskDialog({ open, onOpenChange, taskId }: Props) {
  const { user } = useSession();
  const tasks = useTasks();
  const agents = useAgents();
  const assign = useAssignTask();

  const [task, setTask] = useState(taskId ?? "");
  const [agent, setAgent] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  // The dialog stays mounted between opens, so the preselect must refresh
  // every time it opens — not just on the first mount.
  useEffect(() => {
    if (open) setTask(taskId ?? "");
  }, [open, taskId]);

  const taskOptions = (tasks.data ?? []).map((t) => ({
    label: `${t.goal.slice(0, 72)}${t.goal.length > 72 ? "…" : ""} (${t.status})`,
    value: t.id,
  }));
  const agentOptions = (agents.data ?? []).map((a) => ({
    label: `${a.name} — tier ${a.trustTier}`,
    value: a.id,
  }));

  function reset() {
    setTask(taskId ?? "");
    setAgent("");
    setError(null);
    setDone(false);
    assign.reset();
  }

  async function submit() {
    setError(null);
    try {
      await assign.mutateAsync({ taskId: task, agentId: agent });
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not assign task");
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
          title="Assign task"
          description="Pick the agent identity that will execute this task and hold its lease."
        />

        {!user ? (
          <div className="mt-4">
            <Banner
              variant="secondary"
              title="Sign in required"
              description="Sign in from the top bar to assign tasks."
            />
          </div>
        ) : done ? (
          <div className="mt-4">
            <Text size="sm">Assigned. Dispatch the task when you want it to run.</Text>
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
                value={task}
                onValueChange={(v) => setTask(String(v ?? ""))}
              />
            </Field>
            <Field label="Agent" required>
              <Select
                hideLabel
                className="w-full min-w-0"
                items={agentOptions}
                value={agent}
                onValueChange={(v) => setAgent(String(v ?? ""))}
              />
            </Field>
            <Button
              type="submit"
              loading={assign.isPending}
              disabled={!user || !task || !agent}
              icon={UserIcon}
              className="w-full justify-center"
            >
              Assign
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
