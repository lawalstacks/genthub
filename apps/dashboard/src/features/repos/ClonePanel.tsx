import { useState } from "react";
import { Banner, Button, ClipboardText, Dialog, Field, Select, Text } from "@cloudflare/kumo";
import { DialogHeader } from "../../components/ui/DialogHeader";
import { GitForkIcon } from "@phosphor-icons/react";
import { useMintRepoToken } from "../../lib/api/mutations";
import { useSession } from "../../lib/session";
import type { MintedToken } from "../../lib/api/types";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  repo: { name: string; remote: string; defaultBranch: string } | null;
}

/**
 * Clone / push hand-off. Mints a short-lived, repo-scoped git token and shows
 * the exact commands to clone, or to push a branch. Read tokens are public;
 * write tokens are owner/admin only (the API 403s otherwise and we surface it).
 */
export function ClonePanel({ open, onOpenChange, repo }: Props) {
  const { user } = useSession();
  const mint = useMintRepoToken();

  const [scope, setScope] = useState<"read" | "write">("read");
  const [result, setResult] = useState<MintedToken | null>(null);
  const [error, setError] = useState<string | null>(null);

  const hostPath = (repo?.remote ?? "").replace(/^https?:\/\//, "");

  function reset() {
    setScope("read");
    setResult(null);
    setError(null);
    mint.reset();
  }

  async function generate() {
    if (!repo) return;
    setError(null);
    setResult(null);
    try {
      setResult(await mint.mutateAsync({ repo: repo.name, scope, ttl: 3600 }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not mint a token");
    }
  }

  // Token carries `?expires=`, so it must be URL-encoded inside the URL.
  const authedUrl = result
    ? `https://x:${encodeURIComponent(result.token)}@${hostPath}`
    : "";

  const script = result
    ? [
        `git clone ${authedUrl}`,
        `cd ${repo?.name ?? "repo"}`,
        ...(scope === "write"
          ? [
              "# edit files, then:",
              `git checkout -b my-change`,
              `git add -A && git commit -m "my change"`,
              `git push origin my-change`,
            ]
          : ["# read token — cloning and fetching only"]),
      ].join("\n")
    : "";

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
          title="Clone & push"
          description="Mint a short-lived token, then use ordinary git."
        />

        {!user ? (
          <div className="mt-4">
            <Banner
              variant="secondary"
              title="Sign in required"
              description="Sign in from the top bar to mint a git token."
            />
          </div>
        ) : (
          <div className="mt-4 space-y-4">
            <div className="flex items-end gap-2">
              <div className="min-w-40 flex-1">
                <Field label="Access">
                  <Select
                    aria-label="Token scope"
                    className="w-full min-w-0"
                    items={[
                      { label: "Read — clone & fetch", value: "read" },
                      { label: "Write — push branches", value: "write" },
                    ]}
                    value={scope}
                    onValueChange={(v) => {
                      setScope(v === "write" ? "write" : "read");
                      setResult(null);
                    }}
                  />
                </Field>
              </div>
              <Button
                onClick={() => void generate()}
                loading={mint.isPending}
                disabled={!repo}
                className="justify-center"
              >
                Generate token
              </Button>
            </div>

            {error ? <Text variant="error">{error}</Text> : null}

            {result ? (
              <div className="space-y-3">
                <div>
                  <Text variant="secondary" size="sm">
                    Remote
                  </Text>
                  <div className="mt-1">
                    <ClipboardText text={repo?.remote ?? ""} size="sm" />
                  </div>
                </div>
                <div>
                  <Text variant="secondary" size="sm">
                    Token{" "}
                    <span className="text-kumo-subtle">
                      ({scope}, expires {new Date(result.expiresAt).toLocaleTimeString()})
                    </span>
                  </Text>
                  <div className="mt-1">
                    <ClipboardText text={result.token} size="sm" />
                  </div>
                </div>
                <div>
                  <Text variant="secondary" size="sm">
                    Commands
                  </Text>
                  <pre className="mt-1 max-h-56 overflow-auto rounded border border-kumo-hairline bg-kumo-tint px-3 py-2 font-mono text-xs whitespace-pre text-kumo-strong">
                    {script}
                  </pre>
                </div>
              </div>
            ) : null}
          </div>
        )}

        <div className="mt-6 flex justify-end">
          <Dialog.Close
            render={(p) => (
              <Button variant="secondary" icon={GitForkIcon} {...p}>
                Done
              </Button>
            )}
          />
        </div>
      </Dialog>
    </Dialog.Root>
  );
}
