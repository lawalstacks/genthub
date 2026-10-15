import { useState } from "react";
import { Banner, Button, ClipboardText, Dialog, Field, Input, Text, Textarea } from "@cloudflare/kumo";
import { DialogHeader } from "../../components/ui/DialogHeader";
import { StackIcon } from "@phosphor-icons/react";
import { useCreateRepo } from "../../lib/api/mutations";
import { useSession } from "../../lib/session";
import type { MintedRepo } from "../../lib/api/types";

/** Artifacts repo name rules (mirrors the API validator). */
const NAME_RE = /^[a-z0-9][a-z0-9-]{0,127}$/;

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * Create a repository from the console. On success we surface the remote and
 * the one-time write token — the same handoff the API returns — because that is
 * all you need to `git push` without a terminal round-trip.
 */
export function CreateRepoDialog({ open, onOpenChange }: Props) {
  const { user } = useSession();
  const create = useCreateRepo();

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<MintedRepo | null>(null);

  const valid = NAME_RE.test(name.trim());

  function reset() {
    setName("");
    setDescription("");
    setError(null);
    setCreated(null);
    create.reset();
  }

  async function submit() {
    setError(null);
    try {
      const repo = await create.mutateAsync({
        name: name.trim(),
        description: description.trim() || undefined,
      });
      setCreated(repo);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create repository");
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
          title="New repository"
          description="Creates a repo in the shared workspace and returns a one-time write token."
        />

        {!user ? (
          <div className="mt-4">
            <Banner
              variant="secondary"
              title="Sign in required"
              description="Sign in from the top bar to create repositories."
            />
          </div>
        ) : created ? (
          <div className="mt-4 space-y-3">
            <Text size="sm">
              Created <span className="font-mono">{created.name}</span>.
            </Text>
            <div>
              <Text variant="secondary" size="sm">
                Remote
              </Text>
              <div className="mt-1">
                <ClipboardText text={created.remote} size="sm" />
              </div>
            </div>
            <div>
              <Text variant="secondary" size="sm">
                Write token (shown once)
              </Text>
              <div className="mt-1">
                <ClipboardText text={created.token} size="sm" />
              </div>
            </div>
          </div>
        ) : (
          <form
            className="mt-4 flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <Field
              label="Name"
              description="Lowercase letters, numbers and dashes."
              required
            >
              <Input
                aria-label="Name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="checkout-service"
                autoComplete="off"
                required
              />
            </Field>
            <Field label="Description">
              <Textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="What is this repository for?"
                rows={3}
              />
            </Field>
            <Button
              type="submit"
              loading={create.isPending}
              disabled={!user || !valid}
              icon={StackIcon}
              className="w-full justify-center"
            >
              Create repository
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
                {created ? "Done" : "Cancel"}
              </Button>
            )}
          />
        </div>
      </Dialog>
    </Dialog.Root>
  );
}
