import { Button, Dialog } from "@cloudflare/kumo";
import { DialogHeader } from "../../components/ui/DialogHeader";
import { ShieldCheckIcon } from "@phosphor-icons/react";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const TIERS = [
  {
    label: "Tier 0 — untrusted worker",
    body: "May claim leases, edit, push, and pass validation. Cannot land anything: authorize-merge and promote refuse it (insufficient_trust) before git is touched. A human or a higher tier lands its work.",
  },
  {
    label: "Tier 1 — basic proposer",
    body: "Everything tier 0 does, plus landing — but only AFTER an approved second-party review. It can never approve its own change (self-review is rejected server-side).",
  },
  {
    label: "Tier 2 — trusted (platform runners)",
    body: "Lands validated changes on its own: the deterministic check is enough, no review required. Fresh managed-run identities register at this tier; an assigned agent runs at its own tier.",
  },
  {
    label: "Tier 3 — privileged",
    body: "Same landing rights as tier 2; reserved for operator-level identities.",
  },
];

/** What each trust tier can and cannot do — the server-enforced ladder. */
export function TierInfoDialog({ open, onOpenChange }: Props) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog size="lg" className="p-6 max-h-[85vh] overflow-y-auto">
        <DialogHeader
          title="Agent tiers"
          description="Every rule here is enforced by the server, not the prompt. The agent's lane caps its scope on top of whichever tier it holds."
        />

        <div className="mt-4 flex flex-col gap-4">
          {TIERS.map((t) => (
            <div key={t.label} className="flex items-start gap-3">
              <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-[#ff5e1f]" />
              <div className="min-w-0">
                <p className="text-sm font-semibold text-kumo-strong">{t.label}</p>
                <p className="text-sm leading-relaxed text-kumo-default">{t.body}</p>
              </div>
            </div>
          ))}
        </div>

        <div className="mt-4 flex items-start gap-2 rounded-lg border border-kumo-hairline bg-kumo-recessed p-3 text-sm text-kumo-default">
          <ShieldCheckIcon size={15} className="mt-0.5 shrink-0 text-kumo-brand" />
          <span>
            <strong className="text-kumo-strong">Always enforced:</strong> leases are exclusive and
            atomic (denials name the current holders), pushes are verified against the declared
            scope, self-review is impossible, and admin sessions bypass the ladder.
          </span>
        </div>

        <div className="mt-6 flex justify-end">
          <Dialog.Close
            render={(p) => (
              <Button variant="secondary" {...p}>
                Got it
              </Button>
            )}
          />
        </div>
      </Dialog>
    </Dialog.Root>
  );
}
