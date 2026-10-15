import { useEffect, useState } from "react";
import { Banner, Button, Dialog, Field, Select, Text, Textarea } from "@cloudflare/kumo";
import { DialogHeader } from "../../components/ui/DialogHeader";
import { ClipboardTextIcon } from "@phosphor-icons/react";
import { useCreateTask } from "../../lib/api/mutations";
import { useRepos } from "../../lib/api/queries";
import { useRepo } from "../../lib/repo-context";
import { useSession } from "../../lib/session";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Declare a task — the goal the fleet coordinates around. */
export function CreateTaskDialog({ open, onOpenChange }: Props) {
  const { user } = useSession();
  const { repo: contextRepo } = useRepo();
  const repos = useRepos();
  const create = useCreateTask();

  const [goal, setGoal] = useState("");
  const [baselineRepo, setBaselineRepo] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  // Reset per-open, not per-mount: prefill from whatever repo is selected in
  // the picker right now, so a task declared while scoped to a repo lands in it.
  function reset() {
    setGoal("");
    setBaselineRepo(contextRepo ?? "");
    setError(null);
    setDone(false);
    create.reset();
  }

  useEffect(() => {
    if (open) reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const repoOptions = [
    { label: "No baseline repo", value: "" },
    ...(repos.data ?? []).map((r) => ({ label: r.name, value: r.name })),
  ];

  async function submit() {
    setError(null);
    try {
      await create.mutateAsync({
        goal: goal.trim(),
        baselineRepo: baselineRepo || undefined,
      });
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create task");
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
          title="New task"
          description="A goal the fleet can declare changes against."
        />

        {!user ? (
          <div className="mt-4">
            <Banner
              variant="secondary"
              title="Sign in required"
              description="Sign in from the top bar to declare tasks."
            />
          </div>
        ) : done ? (
          <div className="mt-4">
            <Text size="sm">Task created. Declare a change against it to begin.</Text>
          </div>
        ) : (
          <form
            className="mt-4 flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <Field label="Goal" required>
              <Textarea
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
                placeholder="Add a /health endpoint and wire it into the router"
                rows={3}
                required
              />
            </Field>
            <Field label="Baseline repo" description="What the fleet works against, if any.">
              <Select
                hideLabel
                className="w-full min-w-0"
                items={repoOptions}
                value={baselineRepo}
                onValueChange={(v) => setBaselineRepo(String(v ?? ""))}
              />
            </Field>
            <Button
              type="submit"
              loading={create.isPending}
              disabled={!user || !goal.trim()}
              icon={ClipboardTextIcon}
              className="w-full justify-center"
            >
              Create task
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
