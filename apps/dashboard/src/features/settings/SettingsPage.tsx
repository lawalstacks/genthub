import { useEffect, useState } from "react";
import { Banner, Button, Field, Input, Select, Text } from "@cloudflare/kumo";
import { PageHeader } from "../../components/ui/PageHeader";
import { SectionCard } from "../../components/ui/SectionCard";
import { useModelSettings } from "../../lib/api/queries";
import { useSaveModelSettings } from "../../lib/api/mutations";
import { useSession } from "../../lib/session";
import { relativeTime, toMs } from "../../lib/format";

/**
 * Curated Workers AI options for the fallback picker. Presentation only — the
 * runner never hard-codes a choice; anything not listed can be typed in via
 * "Custom model id…" and any value flows through to the runner per run.
 */
const CUSTOM_MODEL = "__custom__";
const AI_MODEL_CHOICES: { label: string; value: string }[] = [
  { label: "@cf/meta/llama-3.3-70b-instruct-fp8-fast — Llama 3.3 70B (default)", value: "@cf/meta/llama-3.3-70b-instruct-fp8-fast" },
  { label: "@cf/qwen/qwen3-30b-a3b-fp8 — Qwen3 30B MoE (newest on free tier)", value: "@cf/qwen/qwen3-30b-a3b-fp8" },
  { label: "@cf/qwen/qwen3.8-27b — Qwen 3.8 27B (vision, 262k ctx)", value: "@cf/qwen/qwen3.8-27b" },
  { label: "@cf/meta/llama-4-scout-17b-16e-instruct — Llama 4 Scout", value: "@cf/meta/llama-4-scout-17b-16e-instruct" },
  { label: "@cf/qwen/qwen2.5-coder-32b-instruct — Qwen 2.5 Coder 32B", value: "@cf/qwen/qwen2.5-coder-32b-instruct" },
  { label: "@cf/meta/llama-3.1-70b-instruct — Llama 3.1 70B", value: "@cf/meta/llama-3.1-70b-instruct" },
  // Frontier models — ids verified against the live Workers AI catalog (Oct
  // 2026). "(paid)" ones fail closed on Workers Free billing (glm-5.3 +
  // gpt-oss/nemotron confirmed by live check): needs Workers Paid or prepaid
  // AI Gateway credits. Anything else stays typeable via "Custom model id…".
  { label: "@cf/zai-org/glm-5.3 — GLM-5.3 flagship coding, 1M ctx (paid)", value: "@cf/zai-org/glm-5.3" },
  { label: "@cf/moonshotai/kimi-k2.7-code — Kimi K2.7 Code, 262k ctx (paid)", value: "@cf/moonshotai/kimi-k2.7-code" },
  { label: "@cf/deepseek-ai/deepseek-v4-pro-0813 — DeepSeek V4 Pro reasoning, 1M ctx (paid)", value: "@cf/deepseek-ai/deepseek-v4-pro-0813" },
  { label: "@cf/openai/gpt-oss-120b — GPT-OSS 120B high reasoning (paid)", value: "@cf/openai/gpt-oss-120b" },
  { label: "@cf/nvidia/nemotron-3-120b-a12b — Nemotron 3 Super for multi-agent (paid)", value: "@cf/nvidia/nemotron-3-120b-a12b" },
  { label: "Custom model id…", value: CUSTOM_MODEL },
];
const AI_MODEL_VALUES = AI_MODEL_CHOICES.map((c) => c.value);

/**
 * BYOK endpoint presets — OpenAI-compatible roots the runner can POST to
 * (`<baseUrl>/chat/completions`). Presentation only: any URL still pastes
 * free-form, and saving never depends on matching a preset.
 */
const CUSTOM_ENDPOINT = "__custom__";
const BYOK_PRESETS: { label: string; value: string }[] = [
  { label: "Custom URL…", value: CUSTOM_ENDPOINT },
  { label: "OpenRouter", value: "https://openrouter.ai/api/v1" },
  { label: "OpenAI", value: "https://api.openai.com/v1" },
  { label: "Groq", value: "https://api.groq.com/openai/v1" },
  { label: "Together AI", value: "https://api.together.xyz/v1" },
  { label: "DeepSeek", value: "https://api.deepseek.com/v1" },
  { label: "Mistral", value: "https://api.mistral.ai/v1" },
  { label: "xAI", value: "https://api.x.ai/v1" },
  { label: "Google Gemini (OpenAI-compatible)", value: "https://generativelanguage.googleapis.com/v1beta/openai" },
  { label: "Anthropic (OpenAI-compatible)", value: "https://api.anthropic.com/v1" },
];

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
  /** Dropdown selection — `CUSTOM_MODEL` reveals the free-text input. */
  const [aiChoice, setAiChoice] = useState<string>(AI_MODEL_VALUES[0]!);

  // Server state → form whenever a fresh copy loads (key excluded by design).
  useEffect(() => {
    if (!data) return;
    setBaseUrl(data.baseUrl ?? "");
    setModel(data.model ?? "");
    setProviderLabel(data.providerLabel ?? "");
    setAiModel(data.aiModel);
    // Unknown stored id (typed previously) → open the dropdown on Custom.
    setAiChoice(AI_MODEL_VALUES.includes(data.aiModel) ? data.aiModel : CUSTOM_MODEL);
    setApiKey("");
  }, [data]);

  const error = save.error instanceof Error ? save.error.message : null;

  function submit(key?: string): void {
    save.mutate({
      baseUrl,
      model,
      providerLabel,
      // Dropdown wins unless "Custom model id…" is selected.
      aiModel: aiChoice === CUSTOM_MODEL ? aiModel : aiChoice,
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
              description="Any OpenAI-compatible API: pick a provider preset below or paste your own URL — the runner sends POST <baseUrl>/chat/completions with a Bearer key. Set both fields together, or clear both to return to the fallback."
            >
              <div className="flex flex-col gap-3 p-4">
                <Field label="Provider preset">
                  <Select
                    className="w-full min-w-0"
                    items={BYOK_PRESETS}
                    value={
                      BYOK_PRESETS.some((p) => p.value === baseUrl) ? baseUrl : CUSTOM_ENDPOINT
                    }
                    onValueChange={(v) => {
                      const picked = BYOK_PRESETS.find((p) => p.value === String(v ?? ""));
                      // "Custom URL…" leaves the fields as-is for free-form pasting.
                      if (picked && picked.value !== CUSTOM_ENDPOINT) {
                        setBaseUrl(picked.value);
                        setProviderLabel(picked.label);
                      }
                    }}
                    disabled={!user}
                  />
                </Field>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="min-w-0">
                    <Field label="Provider label">
                      <Input
                        aria-label="Provider label"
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
                        aria-label="Model"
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
                    aria-label="Base URL"
                    className="w-full min-w-0"
                    placeholder="https://openrouter.ai/api/v1"
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.currentTarget.value)}
                    disabled={!user}
                  />
                </Field>
                <Field label="API key">
                  <Input
                    aria-label="API key"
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
                  <Select
                    hideLabel
                    className="w-full min-w-0"
                    items={AI_MODEL_CHOICES}
                    value={aiChoice}
                    onValueChange={(v) => setAiChoice(String(v ?? AI_MODEL_VALUES[0]))}
                    disabled={!user}
                  />
                </Field>
                {aiChoice === CUSTOM_MODEL ? (
                  <Field label="Custom model id">
                    <Input
                      aria-label="Custom model id"
                      className="w-full min-w-0"
                      placeholder="@cf/your-org/your-model"
                      value={aiModel}
                      onChange={(e) => setAiModel(e.currentTarget.value)}
                      disabled={!user}
                    />
                  </Field>
                ) : null}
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
