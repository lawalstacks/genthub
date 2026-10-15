import { useState } from "react";
import { Button, Dialog, Field, Input, Text } from "@cloudflare/kumo";
import { DialogHeader } from "../ui/DialogHeader";
import { GithubLogoIcon, PaperPlaneTiltIcon, ShieldCheckIcon } from "@phosphor-icons/react";
import { useSession } from "../../lib/session";

interface SignInDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * Magic-link sign-in dialog. Two steps:
 *   1. Email        → requests a one-time 6-digit code (email or dev-mode inline)
 *   2. Code         → exchanges it for a session cookie + local session state
 *
 * In dev deployments the API returns the code inline; production deliveries
 * arrive by email via the Cloudflare Email Sending API.
 */
export function SignInDialog({ open, onOpenChange }: SignInDialogProps) {
  const { status, providers, requestCode, signIn } = useSession();

  const [step, setStep] = useState<"method" | "code">("method");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [devCode, setDevCode] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reset = () => {
    setStep("method");
    setCode("");
    setDevCode(undefined);
    setError(null);
    setBusy(false);
  };

  async function sendCode() {
    if (!email.trim()) return;
    setBusy(true);
    setError(null);
    const result = await requestCode(email.trim().toLowerCase());
    setBusy(false);
    if (result.ok) {
      setDevCode(result.mode === "dev" ? result.code : undefined);
      setStep("code");
    } else {
      setError(result.error);
    }
  }

  async function confirm() {
    if (!code.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await signIn(email.trim().toLowerCase(), code.trim());
      onOpenChange(false);
    } catch (err) {
      setBusy(false);
      setError(err instanceof Error ? err.message : "Could not verify code");
    }
  }

  async function startGithub() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/v1/auth/github/start");
      const body = (await res.json()) as { url?: string; error?: string };
      if (!res.ok || !body.url) throw new Error(body.error ?? "Could not start GitHub sign-in");
      window.location.assign(body.url);
    } catch (err) {
      setBusy(false);
      setError(err instanceof Error ? err.message : "Could not start GitHub sign-in");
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
          title="Sign in to Genthub"
          description="Sign in to write to the workspace. Everything you create is stamped with your identity."
        />

        {status === "loading" ? (
          <div className="py-10 text-center text-sm text-kumo-subtle">Loading sign-in options…</div>
        ) : step === "method" ? (
          <div className="mt-4 flex flex-col gap-4">
            <form
              className="flex flex-col gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                void sendCode();
              }}
            >
              <Field label="Work email" required>
                <Input
                  aria-label="Work email"
                  type="email"
                  autoComplete="email"
                  placeholder="you@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  disabled={!providers.magicLink}
                  required
                />
              </Field>
              <Button
                type="submit"
                loading={busy}
                disabled={!providers.magicLink}
                icon={PaperPlaneTiltIcon}
                className="w-full justify-center"
              >
                Email me a code
              </Button>
            </form>

            <div className="flex items-center gap-3">
              <div className="h-px flex-1 bg-kumo-hairline" />
              <span className="text-xs text-kumo-subtle">or</span>
              <div className="h-px flex-1 bg-kumo-hairline" />
            </div>

            <Button
              variant="secondary"
              icon={GithubLogoIcon}
              loading={busy}
              disabled={!providers.github}
              onClick={() => void startGithub()}
              title={
                providers.github
                  ? "Continue with GitHub"
                  : "GitHub OAuth isn't configured on this deployment yet"
              }
              className="w-full justify-center"
            >
              Continue with GitHub
            </Button>

            {!providers.github && (
              <p className="text-center text-xs text-kumo-subtle">
                GitHub sign-in isn't enabled on this deployment yet.
              </p>
            )}
          </div>
        ) : (
          <div className="mt-4 flex flex-col gap-4">
            {devCode && (
              <div className="flex flex-col gap-1 rounded-lg border border-kumo-hairline bg-kumo-recessed p-3">
                <span className="text-xs font-medium text-kumo-strong">Development build</span>
                <span className="text-xs text-kumo-subtle">
                  Email delivery isn't configured here, so your code is shown inline:
                </span>
                <span className="mt-1 font-mono text-xl font-semibold tracking-[0.4em] text-kumo-strong">
                  {devCode}
                </span>
              </div>
            )}
            <form
              className="flex flex-col gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                void confirm();
              }}
            >
              <Field label="6-digit code" description={`Sent to ${email}`}>
                <Input
                  aria-label="6-digit code"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  placeholder="000000"
                  maxLength={6}
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                  required
                />
              </Field>
              <Button
                type="submit"
                loading={busy}
                icon={ShieldCheckIcon}
                className="w-full justify-center"
              >
                Sign in
              </Button>
              <button
                type="button"
                onClick={() => setStep("method")}
                className="text-center text-xs font-medium text-kumo-brand hover:underline"
              >
                Use a different email
              </button>
            </form>
          </div>
        )}

        {error && (
          <div className="mt-3">
            <Text variant="error">{error}</Text>
          </div>
        )}

        <div className="mt-6 flex justify-end">
          <Dialog.Close
            render={(p) => <Button variant="secondary" {...p}>Cancel</Button>}
          />
        </div>
      </Dialog>
    </Dialog.Root>
  );
}