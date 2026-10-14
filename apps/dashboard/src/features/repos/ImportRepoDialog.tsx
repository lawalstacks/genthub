import { useState } from "react";
import { Banner, Button, ClipboardText, Dialog, Field, Input, Text, Textarea } from "@cloudflare/kumo";
import { DialogHeader } from "../../components/ui/DialogHeader";
import { GithubLogoIcon } from "@phosphor-icons/react";
import { useImportRepo } from "../../lib/api/mutations";
import { useSession } from "../../lib/session";
import type { MintedRepo } from "../../lib/api/types";

/** Artifacts repo name rules (mirrors the API validator). */
const NAME_RE = /^[a-z0-9][a-z0-9-]{0,127}$/;

/** Derive a valid repo name from a git URL like .../owner/repo.git. */
function nameFromUrl(url: string): string {
  const tail = url
    .trim()
    .replace(/\.git$/, "")
    .replace(/\/+$/, "");
  const last = tail.slice(tail.lastIndexOf("/") + 1);
  return last.toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/^-+|-+$/g, "");
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * Import a public git remote (typically GitHub) as a new Artifacts repo.
 * The Artifacts binding only imports public HTTPS remotes — private repos have
 * no credential path, so the API reports `remote_auth_required` and we say so.
 */
export function ImportRepoDialog({ open, onOpenChange }: Props) {
  const { user } = useSession();
  const importRepo = useImportRepo();

  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [nameTouched, setNameTouched] = useState(false);
  const [branch, setBranch] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<MintedRepo | null>(null);

  const effectiveName = nameTouched ? name : nameFromUrl(url);
  const valid = NAME_RE.test(effectiveName) && url.trim().length > 0;

  function reset() {
    setUrl("");
    setName("");
    setNameTouched(false);
    setBranch("");
    setError(null);
    setCreated(null);
    importRepo.reset();
  }

  async function submit() {
    setError(null);
    try {
      const repo = await importRepo.mutateAsync({
        url: url.trim(),
        name: effectiveName,
        branch: branch.trim() || undefined,
      });
      setCreated(repo);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not import repository");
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
          title="Import from a git remote"
          description="Imports a public HTTPS repository (e.g. GitHub) into the workspace and returns a one-time write token."
        />

        {!user ? (
          <div className="mt-4">
            <Banner
              variant="secondary"
              title="Sign in required"
              description="Sign in from the top bar to import repositories."
            />
          </div>
        ) : created ? (
          <div className="mt-4 space-y-3">
            <Text size="sm">
              Imported <span className="font-mono">{created.name}</span>.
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
              label="Git URL"
              description="A public HTTPS repo, e.g. https://github.com/owner/repo.git"
              required
            >
              <Input
                aria-label="Git URL"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://github.com/cloudflare/workers-sdk.git"
                autoComplete="off"
                required
              />
            </Field>
            <Field
              label="Repository name"
              description="Lowercase letters, numbers and dashes."
              required
            >
              <Input
                aria-label="Repository name"
                value={effectiveName}
                onChange={(e) => {
                  setNameTouched(true);
                  setName(e.target.value);
                }}
                placeholder="repo"
                autoComplete="off"
                required
              />
            </Field>
            <Field label="Branch" description="Optional — default is the remote's default branch.">
              <Textarea
                value={branch}
                onChange={(e) => setBranch(e.target.value)}
                placeholder="main"
                rows={1}
              />
            </Field>
            <Banner
              variant="secondary"
              title="Public repositories only"
              description="Private remotes need credentials the platform does not hold. Mirror those into the remote yourself."
            />
            <Button
              type="submit"
              loading={importRepo.isPending}
              disabled={!user || !valid}
              icon={GithubLogoIcon}
              className="w-full justify-center"
            >
              Import repository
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
