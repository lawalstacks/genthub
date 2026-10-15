import { useState } from "react";
import { Banner, Button, Dialog, Field, Input, Select, Text, Textarea } from "@cloudflare/kumo";
import { DialogHeader } from "../../components/ui/DialogHeader";
import { GitPullRequestIcon } from "@phosphor-icons/react";
import { useDeclareChange } from "../../lib/api/mutations";
import { useAgents, useRepos, useTasks } from "../../lib/api/queries";
import { useSession } from "../../lib/session";
import { useRepo } from "../../lib/repo-context";
import type { Scope } from "../../lib/api/types";

const MODES = [
  { label: "Exclusive — must be the only writer", value: "exclusive" },
  { label: "Shared — may overlap safely", value: "shared" },
];

function parsePaths(raw: string): string[] {
  return raw
    .split(/[\s,]+/)
    .map((p) => p.trim())
    .filter(Boolean);
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * Declare a change — the first step of the coordination loop. Declaring claims
 * a scoped lease; a conflicting scope is denied by the coordinator and the
 * reason is surfaced inline.
 */
export function DeclareChangeDialog({ open, onOpenChange }: Props) {
  const { user } = useSession();
  const { repo: contextRepo } = useRepo();
  const declare = useDeclareChange();

  const agents = useAgents();
  const tasks = useTasks();
  const repos = useRepos();

  const [repoName, setRepoName] = useState(contextRepo ?? "");
  const [agentId, setAgentId] = useState("");
  const [taskId, setTaskId] = useState("");
  const [intent, setIntent] = useState("");
  const [paths, setPaths] = useState("");
  const [mode, setMode] = useState<Scope["mode"]>("exclusive");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const repoOptions = [
    { label: "Select a repository…", value: "" },
    ...(repos.data ?? []).map((r) => ({ label: r.name, value: r.name })),
  ];
  const agentOptions = [
    { label: "Select an agent…", value: "" },
    ...(agents.data ?? []).map((a) => ({ label: `${a.name} (tier ${a.trustTier})`, value: a.id })),
  ];
  const taskOptions = [
    { label: "Select a task…", value: "" },
    ...(tasks.data ?? []).map((t) => ({ label: t.goal, value: t.id })),
  ];

  const parsedPaths = parsePaths(paths);
  const ready =
    user && repoName && agentId && taskId && intent.trim() && parsedPaths.length > 0;

  function reset() {
    setAgentId("");
    setTaskId("");
    setIntent("");
    setPaths("");
    setMode("exclusive");
    setError(null);
    setDone(null);
    declare.reset();
  }

  async function submit() {
    setError(null);
    try {
      const result = await declare.mutateAsync({
        repoName,
        agentId,
        taskId,
        intent: intent.trim(),
        scope: { paths: parsedPaths, mode },
      });
      setDone(result.change.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not declare change");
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
      <Dialog size="lg" className="p-6">
        <DialogHeader
          title="Declare change"
          description="Claims a scoped lease on the repo. Overlapping exclusive scopes are denied before any code is written."
        />

        {!user ? (
          <div className="mt-4">
            <Banner
              variant="secondary"
              title="Sign in required"
              description="Sign in from the top bar to declare changes."
            />
          </div>
        ) : done ? (
          <div className="mt-4">
            <Text size="sm">
              Lease granted. Change <span className="font-mono">{done.slice(0, 12)}</span> is now
              coordinating.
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
            <Field label="Repository" required>
              <Select
                hideLabel
                className="w-full min-w-0"
                items={repoOptions}
                value={repoName}
                onValueChange={(v) => setRepoName(String(v ?? ""))}
              />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="min-w-0">
                <Field label="Agent" required>
                  <Select
                    hideLabel
                    className="w-full min-w-0"
                    items={agentOptions}
                    value={agentId}
                    onValueChange={(v) => setAgentId(String(v ?? ""))}
                  />
                </Field>
              </div>
              <div className="min-w-0">
                <Field label="Task" required>
                  <Select
                    hideLabel
                    className="w-full min-w-0"
                    items={taskOptions}
                    value={taskId}
                    onValueChange={(v) => setTaskId(String(v ?? ""))}
                  />
                </Field>
              </div>
            </div>
            <Field label="Intent" required>
              <Textarea
                value={intent}
                onChange={(e) => setIntent(e.target.value)}
                placeholder="Add the health endpoint under src/"
                rows={2}
                required
              />
            </Field>
            <Field
              label="Scope paths"
              description="Space or comma separated. Directories are allowed."
              required
            >
              <Input
                aria-label="Scope paths"
                value={paths}
                onChange={(e) => setPaths(e.target.value)}
                placeholder="src/health.ts src/routes"
                autoComplete="off"
                required
              />
            </Field>
            <Field label="Mode">
              <Select
                hideLabel
                className="w-full min-w-0"
                items={MODES}
                value={mode}
                onValueChange={(v) => setMode((String(v ?? "exclusive") as Scope["mode"]))}
              />
            </Field>
            <Button
              type="submit"
              loading={declare.isPending}
              disabled={!ready}
              icon={GitPullRequestIcon}
              className="w-full justify-center"
            >
              Declare change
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
