import { useState } from "react";
import { Banner, Button, Dialog, Field, Input, Select, Text } from "@cloudflare/kumo";
import { DialogHeader } from "../../components/ui/DialogHeader";
import { CopyButton } from "../../components/ui/CopyButton";
import { UsersThreeIcon } from "@phosphor-icons/react";
import { useRegisterAgent } from "../../lib/api/mutations";
import { useSession } from "../../lib/session";
import { TierInfoDialog } from "./TierInfoDialog";

const TIERS = [
  { label: "Tier 0 (untrusted)", value: "0" },
  { label: "Tier 1 (basic)", value: "1" },
  { label: "Tier 2 (trusted)", value: "2" },
  { label: "Tier 3 (privileged)", value: "3" },
];

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Register an agent identity: everything that can hold a lease. */
export function RegisterAgentDialog({ open, onOpenChange }: Props) {
  const { user } = useSession();
  const register = useRegisterAgent();

  const [name, setName] = useState("");
  const [tier, setTier] = useState("0");
  const [lane, setLane] = useState("");
  const [tierInfo, setTierInfo] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createdId, setCreatedId] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);

  function reset() {
    setName("");
    setTier("0");
    setLane("");
    setTierInfo(false);
    setError(null);
    setCreatedId(null);
    setToken(null);
    register.reset();
  }

  async function submit() {
    setError(null);
    const allowedScopes = lane
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean);
    try {
      const res = await register.mutateAsync({
        name: name.trim(),
        trustTier: Number(tier),
        allowedScopes: allowedScopes.length ? allowedScopes : undefined,
      });
      setCreatedId(res.agent.id);
      setToken(res.token ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not register agent");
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
          title="Register agent"
          description="Gives an actor an identity the coordinator can grant leases to."
        />

        {!user ? (
          <div className="mt-4">
            <Banner
              variant="secondary"
              title="Sign in required"
              description="Sign in from the top bar to register agents."
            />
          </div>
        ) : createdId ? (
          <div className="mt-4 flex flex-col gap-3">
            <Text size="sm">
              Registered. Agent id: <span className="font-mono">{createdId}</span>
            </Text>
            {token ? (
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2 overflow-hidden rounded-lg border border-kumo-hairline bg-kumo-recessed px-3 py-2">
                  <span className="truncate font-mono text-xs text-kumo-strong">{token}</span>
                  <CopyButton value={token} />
                </div>
                <Text size="sm" variant="secondary">
                  This credential is shown once, so store it now. Rotate it any time from the Connect
                  page.
                </Text>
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
            <Field label="Name" required>
              <Input
                aria-label="Name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="architect-agent"
                autoComplete="off"
                required
              />
            </Field>
            <Field
              label="Lane"
              description="Path prefixes this agent may ever declare work in (e.g. src/api, docs). Leave blank for the whole repo."
            >
              <Input
                aria-label="Lane"
                value={lane}
                onChange={(e) => setLane(e.target.value)}
                placeholder="blank = whole repo"
                autoComplete="off"
              />
            </Field>
            <Field label="Trust tier" description="Higher tiers may hold broader leases.">
              <Select
                hideLabel
                className="w-full min-w-0"
                items={TIERS}
                value={tier}
                onValueChange={(v) => setTier(String(v ?? "0"))}
              />
            </Field>
            <button
              type="button"
              onClick={() => setTierInfo(true)}
              className="self-start text-xs font-medium text-kumo-brand hover:underline"
            >
              Agent tiers: what each one can do →
            </button>
            <Button
              type="submit"
              loading={register.isPending}
              disabled={!user || !name.trim()}
              icon={UsersThreeIcon}
              className="w-full justify-center"
            >
              Register agent
            </Button>
          </form>
        )}

        {error ? (
          <div className="mt-3">
            <Text variant="error">{error}</Text>
          </div>
        ) : null}

        <TierInfoDialog open={tierInfo} onOpenChange={setTierInfo} />

        <div className="mt-6 flex justify-end">
          <Dialog.Close
            render={(p) => (
              <Button variant="secondary" {...p}>
                {createdId ? "Done" : "Cancel"}
              </Button>
            )}
          />
        </div>
      </Dialog>
    </Dialog.Root>
  );
}
