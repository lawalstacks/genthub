import { AppError } from "../../lib/errors";
import { createdByOf, isOwner, type Actor } from "../../lib/actor";
import { settingsRepository } from "./settings.repository";
import type {
  ModelSettings,
  ModelSettingsBody,
  RunModelConfig,
  SupervisorSettings,
  SupervisorSettingsBody,
} from "./settings.validator";

/** Fallback used whenever no custom endpoint is configured. */
/**
 * Default Workers AI fallback model. Verified live against the Workers AI
 * catalog (Oct 2026): llama-3.1-8b-instruct was deprecated 2026-05-30, and the
 * frontier coding models (glm-5.3 family, kimi-k2.7, deepseek-v4, nemotron-3,
 * gpt-oss-120b) require paid Workers AI billing — they fail closed with an
 * empty response on this account. llama-3.3-70b-fp8-fast is the strongest
 * model available on this account's free-tier billing.
 */
export const DEFAULT_AI_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";

/** The one settings document this module owns. */
const MODEL_KEY = "model";
/** The supervisor-connection document (hosted-Thinker bridge). */
const SUPERVISOR_KEY = "supervisor";

/** The stored document. Every field optional; absent/empty = unset. */
interface StoredModel {
  baseUrl?: string;
  model?: string;
  apiKey?: string;
  providerLabel?: string;
  aiModel?: string;
}

/** The stored supervisor connection. */
interface StoredSupervisor {
  thinkerUrl?: string;
  bridgeToken?: string;
}

/** Trim + treat empty as unset. */
function clean(s?: string): string | undefined {
  const t = (s ?? "").trim();
  return t.length > 0 ? t : undefined;
}

function isHttpUrl(s: string): boolean {
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Model settings service — the brain's configuration layer.
 *
 * Storage note: the BYOK key is stored as plain text in D1 (Cloudflare
 * encrypts D1 at rest); it is never returned, logged, or committed. Future
 * hardening: envelope-encrypt here with a Worker secret — the repository
 * only ever sees an opaque `v`, so that change is local to this file.
 */
export function settingsService(env: Env) {
  const repo = settingsRepository(env);

  async function read(): Promise<{
    row: { v: string; createdBy: string | null; updatedAt: number } | undefined;
    stored: StoredModel;
  }> {
    const [row] = await repo.get(MODEL_KEY);
    if (!row) return { row: undefined, stored: {} };
    try {
      return { row, stored: JSON.parse(row.v) as StoredModel };
    } catch {
      // A corrupt document behaves as unset rather than 500ing every run.
      return { row, stored: {} };
    }
  }

  function view(stored: StoredModel, updatedAt: number | null): ModelSettings {
    const baseUrl = clean(stored.baseUrl) ?? null;
    const model = clean(stored.model) ?? null;
    return {
      mode: baseUrl && model ? "custom" : "workers-ai",
      baseUrl,
      model,
      providerLabel: clean(stored.providerLabel) ?? null,
      apiKeySet: clean(stored.apiKey) !== undefined,
      aiModel: clean(stored.aiModel) ?? DEFAULT_AI_MODEL,
      updatedAt,
    };
  }

  async function readSupervisor(): Promise<{
    row: { v: string; createdBy: string | null; updatedAt: number } | undefined;
    stored: StoredSupervisor;
  }> {
    const [row] = await repo.get(SUPERVISOR_KEY);
    if (!row) return { row: undefined, stored: {} };
    try {
      return { row, stored: JSON.parse(row.v) as StoredSupervisor };
    } catch {
      return { row, stored: {} };
    }
  }

  /** Public view of a stored supervisor document — the token is never returned. */
  function viewSupervisor(
    stored: StoredSupervisor,
    updatedAt: number | null,
  ): SupervisorSettings {
    const url = clean(stored.thinkerUrl) ?? null;
    const tokenSet = clean(stored.bridgeToken) !== undefined;
    const envSource = clean(env.THINKER_URL) && clean(env.LEDGER_TOKEN);
    const settingsSource = url !== null && tokenSet;
    return {
      connected: settingsSource || Boolean(envSource),
      thinkerUrl: url,
      bridgeTokenSet: tokenSet,
      source: settingsSource ? "settings" : envSource ? "env" : null,
      updatedAt,
    };
  }

  return {
    /** Public view of the configuration — never includes the key itself. */
    async getModel(): Promise<ModelSettings> {
      const { row, stored } = await read();
      return view(stored, row?.updatedAt ?? null);
    },

    /**
     * Write the configuration (BYOK). Gating: agents may not touch platform
     * model config at all (an agent pointing `baseUrl` at its own server would
     * exfiltrate the platform key), and once a human owns the row only that
     * owner or an admin can change it.
     */
    async setModel(input: ModelSettingsBody, actor: Actor): Promise<ModelSettings> {
      if (actor.kind === "agent") {
        throw AppError.forbidden("agents cannot change platform model settings", "not_owner");
      }
      const { row, stored: existing } = await read();
      if (row && !isOwner(actor, row.createdBy)) {
        throw AppError.forbidden(
          "only the owner of the model settings can change them",
          "not_owner",
        );
      }

      const baseUrl = clean(input.baseUrl);
      const model = clean(input.model);
      const providerLabel = clean(input.providerLabel);
      const apiKey = input.apiKey === undefined ? undefined : clean(input.apiKey);
      const aiModel = clean(input.aiModel);

      // Cross-field rules (the validator only checks shapes).
      if ((baseUrl ? 1 : 0) !== (model ? 1 : 0)) {
        throw AppError.badRequest(
          "baseUrl and model must be set together (both for a custom endpoint, neither to clear it)",
          "invalid_settings",
        );
      }
      if (baseUrl && !isHttpUrl(baseUrl)) {
        throw AppError.badRequest("baseUrl must be an http(s) URL", "invalid_settings");
      }
      if (!baseUrl && apiKey) {
        throw AppError.badRequest("apiKey requires baseUrl and model", "invalid_settings");
      }
      if (!baseUrl && providerLabel) {
        throw AppError.badRequest("providerLabel requires baseUrl and model", "invalid_settings");
      }

      const next: StoredModel = {};
      if (baseUrl && model) {
        next.baseUrl = baseUrl;
        next.model = model;
        if (providerLabel) next.providerLabel = providerLabel;
        // apiKey patch semantics — undefined (omitted) keeps the stored key,
        // "" (explicit clear) drops it, a value replaces it. Must not go
        // through clean() first or "" collapses into "keep".
        const key = input.apiKey !== undefined ? clean(input.apiKey) : clean(existing.apiKey);
        if (key) next.apiKey = key;
      }
      if (aiModel) next.aiModel = aiModel;

      const now = Date.now();
      const empty = Object.keys(next).length === 0;
      if (empty) {
        await repo.del(MODEL_KEY);
      } else {
        await repo.put({
          k: MODEL_KEY,
          v: JSON.stringify(next),
          createdBy: row ? row.createdBy : createdByOf(actor) ?? null,
          updatedAt: now,
        });
      }
      return view(next, empty ? null : now);
    },

    /**
     * Fully-resolved per-run instruction — what the runner receives with
     * every dispatch. Always returns something (Workers AI mode at worst);
     * if the runner has neither a key nor the AI binding it fails closed
     * with `no model configured` (503) on its side.
     */
    async modelForRun(): Promise<RunModelConfig> {
      const { stored } = await read();
      const baseUrl = clean(stored.baseUrl);
      const model = clean(stored.model);
      if (baseUrl && model) {
        const key = clean(stored.apiKey);
        return { mode: "custom", baseUrl, model, ...(key ? { apiKey: key } : {}) };
      }
      return { mode: "workers-ai", model: clean(stored.aiModel) ?? DEFAULT_AI_MODEL };
    },

    /* ── Supervisor connection (hosted-Thinker bridge) ────────────────── */

    /** Public view — the token is never returned, only "set". */
    async getSupervisor(): Promise<SupervisorSettings> {
      const { row, stored } = await readSupervisor();
      const url = clean(stored.thinkerUrl) ?? null;
      const tokenSet = clean(stored.bridgeToken) !== undefined;
      const envSource = clean(env.THINKER_URL) && clean(env.LEDGER_TOKEN);
      const settingsSource = url !== null && tokenSet;
      return {
        connected: settingsSource || Boolean(envSource),
        thinkerUrl: url,
        bridgeTokenSet: tokenSet,
        source: settingsSource ? "settings" : envSource ? "env" : null,
        updatedAt: row?.updatedAt ?? null,
      };
    },

    /**
     * Write the connection (patch semantics: omit keeps, "" clears).
     * Agents are always denied — pointing the relay at their own server
     * would hijack the operator's conversation.
     */
    async setSupervisor(input: SupervisorSettingsBody, actor: Actor): Promise<SupervisorSettings> {
      if (actor.kind === "agent") {
        throw AppError.forbidden("agents cannot change the supervisor connection", "not_owner");
      }
      const { row, stored: existing } = await readSupervisor();
      if (row && !isOwner(actor, row.createdBy)) {
        throw AppError.forbidden(
          "only the owner of the supervisor connection can change it",
          "not_owner",
        );
      }
      const thinkerUrl =
        input.thinkerUrl === undefined ? clean(existing.thinkerUrl) : clean(input.thinkerUrl);
      const bridgeToken =
        input.bridgeToken === undefined ? clean(existing.bridgeToken) : clean(input.bridgeToken);
      if (thinkerUrl && !isHttpUrl(thinkerUrl)) {
        throw AppError.badRequest("thinkerUrl must be an http(s) URL", "invalid_settings");
      }
      if (!thinkerUrl && bridgeToken) {
        throw AppError.badRequest("bridgeToken requires thinkerUrl", "invalid_settings");
      }

      const next: StoredSupervisor = {};
      if (thinkerUrl) next.thinkerUrl = thinkerUrl;
      if (bridgeToken) next.bridgeToken = bridgeToken;

      const now = Date.now();
      const empty = Object.keys(next).length === 0;
      if (empty) {
        await repo.del(SUPERVISOR_KEY);
      } else {
        await repo.put({
          k: SUPERVISOR_KEY,
          v: JSON.stringify(next),
          createdBy: row ? row.createdBy : createdByOf(actor) ?? null,
          updatedAt: now,
        });
      }
      return viewSupervisor(next, empty ? null : now);
    },

    /**
     * Resolution used by the cothink relay. Strict pairs — settings document
     * first (dashboard-configured hosted Thinker), then worker env (own
     * deployment). Neither half-combined, so behavior is predictable.
     */
    async supervisorConnection(): Promise<{
      url: string | undefined;
      token: string | undefined;
      source: "settings" | "env" | "none";
    }> {
      const { stored } = await readSupervisor();
      const url = clean(stored.thinkerUrl);
      const token = clean(stored.bridgeToken);
      if (url && token) return { url, token, source: "settings" };
      const envUrl = clean(env.THINKER_URL);
      const envToken = clean(env.LEDGER_TOKEN);
      if (envUrl && envToken) return { url: envUrl, token: envToken, source: "env" };
      return { url: undefined, token: undefined, source: "none" };
    },
  };
}
