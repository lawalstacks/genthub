import { z } from "@hono/zod-openapi";

/**
 * BYOK model settings (Phase 2.1). The API key is write-only: accepted here,
 * returned never (GET exposes `apiKeySet` only), logged never.
 *
 * PUT semantics — the body describes the desired endpoint state:
 * - `baseUrl` + `model` travel together (both → custom endpoint, neither →
 *   clear it and fall back to Workers AI).
 * - `apiKey` is patch-style: omitted keeps the stored key, `""` clears it
 *   (a keyless endpoint is valid when the runner supplies `MODEL_API_KEY`),
 *   a value replaces it. Cross-field rules (pairing, URL shape) are enforced
 *   in `settings.service`, which throws 400 with a readable reason.
 * - `providerLabel` is display-only.
 * - `aiModel` configures the Workers AI fallback model and stands alone;
 *   `""` restores the default.
 */
export const ModelSettingsBody = z
  .object({
    baseUrl: z
      .string()
      .max(500)
      .optional()
      .describe("OpenAI-compatible endpoint root, e.g. https://openrouter.ai/api/v1"),
    model: z.string().max(200).optional().describe("Model id served by the endpoint"),
    apiKey: z
      .string()
      .max(2000)
      .optional()
      .describe('Provider key. Omit to keep the stored one; "" clears it'),
    providerLabel: z.string().max(60).optional().describe("Display label (e.g. OpenRouter)"),
    aiModel: z
      .string()
      .max(200)
      .optional()
      .describe('Workers AI model id for the fallback path; "" restores the default'),
  })
  .openapi("ModelSettingsInput");

export const ModelSettingsSchema = z
  .object({
    mode: z
      .enum(["custom", "workers-ai"])
      .describe("custom = your endpoint; workers-ai = platform fallback (default)"),
    baseUrl: z.string().nullable(),
    model: z.string().nullable(),
    providerLabel: z.string().nullable(),
    apiKeySet: z.boolean().describe("Whether a provider key is stored (never the key itself)"),
    aiModel: z.string().describe("Resolved Workers AI fallback model"),
    updatedAt: z.number().nullable(),
  })
  .openapi("ModelSettings");

/**
 * Fully-resolved per-run instruction: the API hands this to the runner with
 * every dispatch so config flows platform → API → runner per run, and the
 * runner makes no provider choices of its own.
 */
export const RunModelSchema = z
  .discriminatedUnion("mode", [
    z.object({
      mode: z.literal("custom"),
      baseUrl: z.string(),
      model: z.string(),
      apiKey: z.string().optional(),
    }),
    z.object({
      mode: z.literal("workers-ai"),
      model: z.string(),
    }),
  ])
  .openapi("RunModelConfig");

export type ModelSettingsBody = z.infer<typeof ModelSettingsBody>;
export type ModelSettings = z.infer<typeof ModelSettingsSchema>;
export type RunModelConfig = z.infer<typeof RunModelSchema>;
export type SupervisorSettingsBody = z.infer<typeof SupervisorSettingsBody>;
export type SupervisorSettings = z.infer<typeof SupervisorSettingsSchema>;

/**
 * Hosted-Thinker connection — the self-serve supervisor hookup.
 *
 * Self-hosters cannot deploy the Thinker themselves (it ships with the
 * platform, not the public repo), so the Cothink panel offers a URL +
 * bridge-token connect flow: this stores where the API relays cothink
 * turns to, and the credential it uses. The token is write-only here,
 * exactly like the BYOK model key. Worker env (THINKER_URL +
 * LEDGER_TOKEN) remains the fallback when no settings document exists.
 */
export const SupervisorSettingsBody = z
  .object({
    thinkerUrl: z
      .string()
      .max(500)
      .optional()
      .describe('Thinker Worker base URL, e.g. https://genthub-thinker.example.workers.dev — "" clears'),
    bridgeToken: z
      .string()
      .max(500)
      .optional()
      .describe('The LEDGER_TOKEN shared with that Thinker. Omit keeps the stored one; "" clears it; never returned'),
  })
  .openapi("SupervisorSettingsInput");

export const SupervisorSettingsSchema = z
  .object({
    connected: z.boolean().describe("A Thinker URL + token are configured (settings or worker env)"),
    thinkerUrl: z.string().nullable().describe("Dashboard-configured URL (null = not set here)"),
    bridgeTokenSet: z.boolean().describe("Whether a bridge token is stored (never the token itself)"),
    source: z.enum(["settings", "env"]).nullable().describe("settings = dashboard-configured; env = worker secrets"),
    updatedAt: z.number().nullable(),
  })
  .openapi("SupervisorSettings");

/** One persisted operator↔Thinker turn. */
export const CothinkTurnSchema = z
  .object({
    role: z.enum(["user", "thinker"]),
    text: z.string(),
    at: z.number(),
  })
  .openapi("CothinkTurn");

export const CothinkHistorySchema = z
  .object({ turns: z.array(CothinkTurnSchema) })
  .openapi("CothinkHistory");
