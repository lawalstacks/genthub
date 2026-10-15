import type { GenthubConfig } from "./client";
import { str, type ParsedArgs } from "./args";

export const DEFAULT_BASE_URL = "https://genthub.miiglu.com";

/**
 * Resolve connection settings. Precedence (highest first):
 *   --url / --token flags  →  GENTHUB_URL / GENTHUB_TOKEN env  →  default.
 *
 * An agent runner typically exports GENTHUB_URL once and GENTHUB_TOKEN to its
 * own `agt_…` credential, so commands need no network flags.
 */
export function resolveConfig(flags: ParsedArgs["flags"]): GenthubConfig {
  const baseUrl = str(flags, "url") ?? process.env.GENTHUB_URL ?? DEFAULT_BASE_URL;
  const token = str(flags, "token") ?? process.env.GENTHUB_TOKEN;
  return { baseUrl, token };
}
