import { useEffect, useState } from "react";
import { Banner, Button, Field, Input, Text } from "@cloudflare/kumo";
import { PageHeader } from "../../components/ui/PageHeader";
import { SectionCard } from "../../components/ui/SectionCard";
import { useModelSettings } from "../../lib/api/queries";
import { useSaveModelSettings } from "../../lib/api/mutations";
import { useSession } from "../../lib/session";
import { relativeTime, toMs } from "../../lib/format";

/**
 * Settings — the brain's configuration (Phase 2.1, BYOK).
 *
 * The platform user chooses where completions come from: their own
 * OpenAI-compatible endpoint with their own key, or the Workers AI fallback.
 * The key is write-only from here on — GET never returns it, this form never
 * echoes it, and the resolved config flows platform → API → runner per run.
 */
export function SettingsPage() {
  const { user } = useSession();
  const { data, isLoading } = useModelSettings();
  const save = useSaveModelSettings();

  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("");
  const [providerLabel, setProviderLabel] = useState("");
  /** Never holds the stored key: empty = keep whatever is stored server-side. */
  const [apiKey, setApiKey] = useState("");
  const [aiModel, setAiModel] = useState("");

  // Server state → form whenever a fresh copy loads (key excluded by design).
  useEffect(() => {
    if (!data) return;
    setBaseUrl(data.baseUrl ?? "");
    setModel(data.model ?? "");
    setProviderLabel(data.providerLabel ?? "");
    setAiModel(data.aiModel);
    setApiKey("");
  }, [data]);

  const error = save.error instanceof Error ? save.error.message : null;

  function submit(key?: string): void {
    save.mutate({
      baseUrl,
      model,
      providerLabel,
      aiModel,
      // key === undefined → untouched field → server keeps the stored key;
      // key === "" (the remove button) → explicit clear.
      apiKey: key !== undefined ? key : apiKey !== "" ? apiKey : undefined,
    });
  }

  const busy = save.isPending;
  const keySet = data?.apiKeySet ?? false;

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title="Settings"
        description="Model provider for the brain — your key, your endpoint, or the built-in fallback."
      />

      {isLoading || !data ? (
        <SectionCard title="Model">
          <Text variant="secondary" size="sm">
            Loading configuration…
          </Text>
        </SectionCard>
      ) : (
        <div className="flex flex-col gap-4">
          {data.mode === "custom" ? (
            <Banner
              variant="default"
              title="Custom endpoint active"
              description={`${data.providerLabel ?? data.baseUrl} · ${data.model} · key ${
                keySet ? "stored (platform-held)" : "not set (runner secret)"
              }. Workers AI is the fallback if this endpoint fails.`}
            />
          ) : (
            <Banner
              variant="secondary"
              title="Workers AI fallback active"
              description={`No custom endpoint configured. Completions run on ${data.aiModel}. Add your own OpenAI-compatible endpoint below to bring your own key.`}
            />
          )}

          {!user ? (
            <Banner
              variant="secondary"
              title="Read-only"
              description="Sign in from the top bar to change the model configuration."
            />
          ) : null}

          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <SectionCard
              title="Custom endpoint (BYOK)"
              description="Any OpenAI-compatible API: send POST <baseUrl>/chat/completions with a Bearer key. Set both fields together, or clear both to return to the fallback."
            >
              <div className="flex flex-col gap-3 p-4">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="min-w-0">
                    <Field label="Provider label">
                      <Input
                        className="w-full min-w-0"
                        placeholder="e.g. OpenRouter"
                        value={providerLabel}
                        onChange={(e) => setProviderLabel(e.currentTarget.value)}
                        disabled={!user}
                      />
                    </Field>
                  </div>
                  <div className="min-w-0">
                    <Field label="Model">
                      <Input
                        className="w-full min-w-0"
                        placeholder="e.g. openai/gpt-4o-mini"
                        value={model}
                        onChange={(e) => setModel(e.currentTarget.value)}
                        disabled={!user}
                      />
                    </Field>
                  </div>
                </div>
                <Field label="Base URL">
                  <Input
                    className="w-full min-w-0"
                    placeholder="https://openrouter.ai/api/v1"
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.currentTarget.value)}
                    disabled={!user}
                  />
                </Field>
                <Field label="API key">
                  <Input
                    type="password"
                    autoComplete="off"
                    className="w-full min-w-0"
                    placeholder={
                      keySet
                        ? "••••••••  stored — leave blank to keep it"
                        : "sk-…  never returned or logged"
                    }
                    value={apiKey}
                    onChange={(e) => setApiKey(e.currentTarget.value)}
                    disabled={!user}
                  />
                </Field>
                <Text variant="secondary" size="sm">
                  The key is stored server-side (D1, encrypted at rest) and is never returned to
                  this browser. It is sent only to the endpoint above, once per model call.
                </Text>
              </div>
            </SectionCard>

            <SectionCard
              title="Fallback"
              description="Workers AI runs whenever no custom endpoint is set, or when the custom call fails. If neither path can produce a completion, runs fail closed with `no model configured` instead of guessing."
            >
              <div className="flex flex-col gap-3 p-4">
                <Field label="Workers AI model">
                  <Input
                    className="w-full min-w-0"
                    placeholder="@cf/meta/llama-3.1-8b-instruct"
                    value={aiModel}
                    onChange={(e) => setAiModel(e.currentTarget.value)}
                    disabled={!user}
                  />
                </Field>
              </div>
            </SectionCard>

            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" variant="primary" disabled={!user || busy}>
                {busy ? "Saving…" : "Save settings"}
              </Button>
              {user && keySet ? (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => submit("")}
                >
                  Remove stored key
                </Button>
              ) : null}
              {save.isSuccess ? (
                <Text variant="success" size="sm">
                  Saved. New runs pick this up on their next dispatch.
                </Text>
              ) : null}
              {error ? <Text variant="error" size="sm">{error}</Text> : null}
            </div>
          </form>

          {data.updatedAt ? (
            <Text variant="secondary" size="sm">
              Last updated {relativeTime(toMs(data.updatedAt))}
            </Text>
          ) : null}
        </div>
      )}
    </div>
  );
}
